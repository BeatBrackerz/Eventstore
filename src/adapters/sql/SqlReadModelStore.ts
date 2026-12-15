import {
    comparePositions,
    DEFAULT_QUERY_LIMIT,
    EventStoreError,
    filterConditions,
    keyColumns,
    type ReadModelChange,
    type ReadModelCollection,
    type ReadModelPage,
    type ReadModelQuery,
    type ReadModelRow,
    START_POSITION,
} from "../../domain/index.js";
import type {IReadModelStore, ProjectionCheckpoint, ProjectionCommit, TransportInfo} from "../../ports/index.js";
import {limitClause, lockClause, quoteIdentifier, type SqlExecutor} from "./SqlClient.js";

/**
 * Read models in tables of PostgreSQL, MySQL/MariaDB, SQLite or SQL Server.
 *
 * Create the tables yourself (a primary key or unique index on the collection's key columns);
 * the checkpoints live in es_projections (see sqlSchema). A batch of changes is written in one
 * transaction together with the checkpoint, so every event is applied exactly once.
 * Search (`query.search`) matches every word against `collection.search.fields` (LIKE, case-insensitive).
 */
export class SqlReadModelStore implements IReadModelStore {
    constructor(private readonly db: SqlExecutor) {}

    async getCheckpoint(projection: string): Promise<ProjectionCheckpoint | null> {
        const rows = await this.db.query<CheckpointRow>('SELECT version, transaction_id, position FROM es_projections WHERE name = ?', [projection]);
        return rows[0] && Number(rows[0].version) >= 0 ? toCheckpoint(rows[0]) : null;
    }

    transport(): TransportInfo {
        return this.db.transport ?? { encrypted: 'unknown', description: `SQL (${this.db.dialect})` };
    }

    async commit(commit: ProjectionCommit): Promise<boolean> {
        return this.db.transaction(async tx => {
            const current = await this.lockCheckpoint(tx, commit.projection);
            if (!current || current.version !== commit.version || comparePositions(current.position, commit.expected) !== 0) return false;

            for (const change of commit.changes) await this.apply(tx, change);

            await tx.query('UPDATE es_projections SET transaction_id = ?, position = ?, updated_at = ? WHERE name = ?',
                [commit.next.transactionId, commit.next.globalPosition, new Date(), commit.projection]);
            return true;
        });
    }

    async reset(projection: string, version: number, collections: readonly ReadModelCollection[], force = false): Promise<boolean> {
        // A placeholder (version -1) tells a checkpoint created just now apart from one stored before
        await this.insertIfMissing(projection);

        return this.db.transaction(async tx => {
            const current = await this.lockCheckpoint(tx, projection);
            if (current && current.version > version) return false;
            if (current && current.version === version && !force) return true;

            for (const collection of collections) await tx.query(`DELETE FROM ${this.table(collection.name)}`);
            await tx.query('UPDATE es_projections SET version = ?, transaction_id = ?, position = ?, updated_at = ? WHERE name = ?',
                [version, START_POSITION.transactionId, START_POSITION.globalPosition, new Date(), projection]);
            return true;
        });
    }

    async get<T = ReadModelRow>(collection: ReadModelCollection, key: ReadModelRow): Promise<T | null> {
        const { sql, params } = this.keyCondition(key);
        const rows = await this.db.query(`SELECT * FROM ${this.table(collection.name)} WHERE ${sql}`, params);
        return (rows[0] ?? null) as T | null;
    }

    async find<T = ReadModelRow>(collection: ReadModelCollection, query: ReadModelQuery): Promise<ReadModelPage<T>> {
        const where: string[] = [], params: unknown[] = [];

        for (const [field, filter] of Object.entries(query.filter ?? {})) {
            const column = this.column(field);
            for (const [operator, value] of filterConditions(field, filter)) {
                if (operator === 'in') {
                    const values = value as unknown[];
                    const nonNull = values.filter(v => v !== null);
                    const parts = nonNull.length ? [`${column} IN (${nonNull.map(() => '?').join(', ')})`] : [];
                    if (nonNull.length !== values.length) parts.push(`${column} IS NULL`);
                    where.push(parts.length ? `(${parts.join(' OR ')})` : '1 = 0');
                    params.push(...nonNull);
                } else if (value === null) {
                    where.push(`${column} IS ${operator === 'neq' ? 'NOT ' : ''}NULL`);
                } else {
                    where.push(`${column} ${OPERATORS[operator]} ?`);
                    params.push(value);
                }
            }
        }

        if (query.search) {
            const fields = collection.search?.fields;
            if (!fields?.length) throw new EventStoreError(`Collection ${collection.name} has no search fields (search.fields)`);
            for (const term of query.search.toLowerCase().split(/\s+/).filter(Boolean)) {
                where.push(`(${fields.map(f => `LOWER(${this.column(f)}) LIKE ? ESCAPE '!'`).join(' OR ')})`);
                const pattern = `%${term.replace(/[!%_[]/g, c => `!${c}`)}%`;
                params.push(...fields.map(() => pattern));
            }
        }

        const table = this.table(collection.name);
        const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
        const sort = query.sort?.length
            ? query.sort.map(({ field, order }) => `${this.column(field)} ${order === 'desc' ? 'DESC' : 'ASC'}`).join(', ')
            : keyColumns(collection).map(c => this.column(c)).join(', ');
        const items = await this.db.query(
            `SELECT * FROM ${table}${whereSql} ORDER BY ${sort}${limitClause(this.db.dialect, query.limit ?? DEFAULT_QUERY_LIMIT, query.offset ?? 0)}`, params) as T[];

        if (!query.count) return { items };
        const [{ n }] = await this.db.query<{ n: unknown }>(`SELECT COUNT(*) AS n FROM ${table}${whereSql}`, params);
        return { items, total: Number(n) };
    }

    private async apply(tx: SqlExecutor, change: ReadModelChange): Promise<void> {
        const table = this.table(change.collection);
        const key = this.keyCondition(change.key);

        if (change.op === 'delete') {
            await tx.query(`DELETE FROM ${table} WHERE ${key.sql}`, key.params);
            return;
        }

        const exists = (await tx.query(`SELECT 1 AS found FROM ${table} WHERE ${key.sql}`, key.params)).length > 0;
        const values: ReadModelRow = change.op === 'upsert' ? change.row : change.values;
        const columns = Object.keys(values).filter(c => !(c in change.key));

        if (exists) {
            if (columns.length === 0) return;
            const assignments = columns.map(c => change.op === 'increment'
                ? `${this.column(c)} = COALESCE(${this.column(c)}, 0) + ?`
                : `${this.column(c)} = ?`);
            await tx.query(`UPDATE ${table} SET ${assignments.join(', ')} WHERE ${key.sql}`, [...columns.map(c => values[c]), ...key.params]);
        } else {
            const row: ReadModelRow = { ...values, ...change.key };
            const names = Object.keys(row);
            await tx.query(`INSERT INTO ${table} (${names.map(c => this.column(c)).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
                names.map(c => row[c]));
        }
    }

    private async lockCheckpoint(tx: SqlExecutor, projection: string): Promise<ProjectionCheckpoint | null> {
        const lock = lockClause(tx.dialect);
        const rows = await tx.query<CheckpointRow>(
            `SELECT version, transaction_id, position FROM es_projections${lock.table} WHERE name = ?${lock.suffix}`, [projection]);
        return rows[0] && Number(rows[0].version) >= 0 ? toCheckpoint(rows[0]) : null;
    }

    private async insertIfMissing(projection: string): Promise<void> {
        const values = '(?, -1, ?, ?, ?)', columns = '(name, version, transaction_id, position, updated_at)';
        const params = [projection, START_POSITION.transactionId, START_POSITION.globalPosition, new Date()];
        try {
            switch (this.db.dialect) {
                case 'mysql': await this.db.query(`INSERT IGNORE INTO es_projections ${columns} VALUES ${values}`, params); break;
                case 'mssql': await this.db.query(`IF NOT EXISTS (SELECT 1 FROM es_projections WHERE name = ?) INSERT INTO es_projections ${columns} VALUES ${values}`, [projection, ...params]); break;
                default: await this.db.query(`INSERT INTO es_projections ${columns} VALUES ${values} ON CONFLICT (name) DO NOTHING`, params);
            }
        } catch (err) {
            // SQL Server: another process inserted it between the check and the insert
            if (this.db.dialect !== 'mssql' || !/duplicate|PRIMARY KEY/i.test(String((err as Error)?.message))) throw err;
        }
    }

    private keyCondition(key: ReadModelRow): { sql: string; params: unknown[] } {
        const columns = Object.keys(key);
        if (columns.length === 0) throw new EventStoreError('A read model key needs at least one column');
        return { sql: columns.map(c => `${this.column(c)} = ?`).join(' AND '), params: columns.map(c => key[c]) };
    }

    private table(name: string): string {
        if (SYSTEM_TABLES.has(name.toLowerCase())) throw new EventStoreError(`${name} is not a read model table`);
        return quoteIdentifier(this.db.dialect, name);
    }

    private column(name: string): string {
        return quoteIdentifier(this.db.dialect, name);
    }
}

interface CheckpointRow {
    version: unknown;
    transaction_id: unknown;
    position: unknown;
}

const SYSTEM_TABLES = new Set(['es_events', 'es_streams', 'es_log', 'es_snapshots', 'es_projections', 'es_keys', 'es_audit']);
const OPERATORS: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

function toCheckpoint(row: CheckpointRow): ProjectionCheckpoint {
    return { version: Number(row.version), position: { transactionId: String(row.transaction_id), globalPosition: Number(row.position) } };
}
