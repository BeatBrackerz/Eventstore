import type {TransportInfo} from "../../ports/index.js";
import {tlsOption, urlTransport} from "../shared/transport.js";
import {EventStoreError} from "../../domain/index.js";

/**
 * Port of the SQL adapters to a database driver: statements use `?` placeholders, the
 * executor translates them for its driver. Create one with {@link pgExecutor},
 * {@link mysqlExecutor}, {@link sqliteExecutor} or {@link mssqlExecutor}, or implement it
 * for any other driver (Knex, Drizzle, ...).
 */
export interface SqlExecutor {
    readonly dialect: SqlDialectName;
    /** How the executor reaches the database (set by the executor factories; checked by the compliance mode) */
    readonly transport?: TransportInfo;
    query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
    /** Run `work` in one transaction (READ COMMITTED or stricter); commit on success, roll back on error. */
    transaction<T>(work: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

export type SqlDialectName = 'postgres' | 'mysql' | 'sqlite' | 'mssql';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** Quote a table or column name. Only plain identifiers are accepted, so names from requests can never inject SQL. */
export function quoteIdentifier(dialect: SqlDialectName, name: string): string {
    if (!IDENTIFIER.test(name)) throw new EventStoreError(`Invalid SQL identifier: ${JSON.stringify(name)}`);
    return dialect === 'mysql' ? `\`${name}\`` : dialect === 'mssql' ? `[${name}]` : `"${name}"`;
}

/** `LIMIT`/`OFFSET` clause; SQL Server needs an ORDER BY, which the callers always add */
export function limitClause(dialect: SqlDialectName, limit: number, offset = 0): string {
    const l = Math.max(0, Math.trunc(limit)), o = Math.max(0, Math.trunc(offset));
    return dialect === 'mssql' ? ` OFFSET ${o} ROWS FETCH NEXT ${l} ROWS ONLY` : ` LIMIT ${l} OFFSET ${o}`;
}

/** Suffix/hint that locks the selected rows until commit (SQLite locks the whole database instead) */
export function lockClause(dialect: SqlDialectName): { table: string; suffix: string } {
    switch (dialect) {
        case 'mssql': return { table: ' WITH (UPDLOCK, ROWLOCK)', suffix: '' };
        case 'sqlite': return { table: '', suffix: '' };
        default: return { table: '', suffix: ' FOR UPDATE' };
    }
}

/** Values every driver accepts: dates as ISO text for SQLite, booleans as 0/1, objects as JSON */
function bindable(dialect: SqlDialectName, value: unknown): unknown {
    if (value === undefined) return null;
    if (value instanceof Date) return dialect === 'sqlite' ? value.toISOString() : value;
    if (typeof value === 'boolean') return dialect === 'sqlite' ? (value ? 1 : 0) : value;
    if (value !== null && typeof value === 'object' && !(value instanceof Uint8Array)) return JSON.stringify(value);
    return value;
}

// --- PostgreSQL (pg) -------------------------------------------------------------------------

export interface PgQueryable {
    query(text: string, values?: unknown[]): Promise<{ rows: any[] }>;
}

/** `pg.Pool` (or anything with `connect()` returning a client with `release()`) */
export interface PgPoolLike extends PgQueryable {
    options?: { host?: string; ssl?: unknown; connectionString?: string };
    connect(): Promise<PgQueryable & { release(): void }>;
}

export function pgExecutor(pool: PgPoolLike): SqlExecutor {
    const numbered = (sql: string) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
    const run = (client: PgQueryable): SqlExecutor => ({
        dialect: 'postgres',
        async query(sql, params = []) {
            return (await client.query(numbered(sql), params.map(v => bindable('postgres', v)))).rows;
        },
        transaction: work => work(run(client)),
    });
    const options = pool.options ?? {};
    const fromUrl = urlTransport(options.connectionString, 'PostgreSQL (pg)');
    const transport: TransportInfo = options.ssl !== undefined
        ? { encrypted: tlsOption(options.ssl), host: options.host ?? fromUrl.host ?? 'localhost', description: 'PostgreSQL (pg)' }
        : options.connectionString ? fromUrl : { encrypted: false, host: options.host ?? 'localhost', description: 'PostgreSQL (pg)' };
    return {
        ...run(pool),
        transport,
        async transaction(work) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const result = await work(run(client));
                await client.query('COMMIT');
                return result;
            } catch (err) {
                await client.query('ROLLBACK').catch(() => undefined);
                throw err;
            } finally {
                client.release();
            }
        },
    };
}

// --- MySQL / MariaDB (mysql2/promise) --------------------------------------------------------

export interface MysqlQueryable {
    query(sql: string, values?: unknown[]): Promise<[any, unknown]>;
}

/** `mysql2/promise` pool */
export interface MysqlPoolLike extends MysqlQueryable {
    /** mysql2's internal pool, read for its connection settings (host, ssl) */
    pool?: unknown;
    getConnection(): Promise<MysqlQueryable & {
        beginTransaction(): Promise<void>;
        commit(): Promise<void>;
        rollback(): Promise<void>;
        release(): void;
    }>;
}

export function mysqlExecutor(pool: MysqlPoolLike): SqlExecutor {
    const run = (client: MysqlQueryable): SqlExecutor => ({
        dialect: 'mysql',
        async query(sql, params = []) {
            const [rows] = await client.query(sql, params.map(v => bindable('mysql', v)));
            return Array.isArray(rows) ? rows : [];
        },
        transaction: work => work(run(client)),
    });
    const connection = (pool.pool as { config?: { connectionConfig?: { host?: string; ssl?: unknown } } } | undefined)?.config?.connectionConfig;
    const transport: TransportInfo = { encrypted: tlsOption(connection?.ssl), host: connection?.host ?? 'localhost', description: 'MySQL (mysql2)' };
    return {
        ...run(pool),
        transport,
        async transaction(work) {
            const connection = await pool.getConnection();
            try {
                await connection.beginTransaction();
                const result = await work(run(connection));
                await connection.commit();
                return result;
            } catch (err) {
                await connection.rollback().catch(() => undefined);
                throw err;
            } finally {
                connection.release();
            }
        },
    };
}

// --- SQLite (node:sqlite or better-sqlite3) ---------------------------------------------------

/** `DatabaseSync` from `node:sqlite` or a `better-sqlite3` database */
export interface SqliteDatabaseLike {
    prepare(sql: string): {
        all(...params: any[]): unknown[];
        run(...params: any[]): unknown;
        reader?: boolean; // better-sqlite3
        columns?(): unknown[]; // node:sqlite
    };
    exec(sql: string): unknown;
}

/**
 * SQLite works on one connection: statements and transactions of this executor are serialized,
 * so an `await` inside a transaction never lets another operation slip into it.
 */
export function sqliteExecutor(db: SqliteDatabaseLike): SqlExecutor {
    let queue: Promise<unknown> = Promise.resolve();
    const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
        const result = queue.then(task);
        queue = result.catch(() => undefined);
        return result;
    };
    const run = (sql: string, params: readonly unknown[]): any[] => {
        const statement = db.prepare(sql);
        const values = params.map(v => bindable('sqlite', v));
        const returnsRows = statement.reader ?? (statement.columns ? statement.columns().length > 0 : /^\s*(select|with|pragma)|\breturning\b/i.test(sql));
        if (returnsRows) return statement.all(...values) as any[];
        statement.run(...values);
        return [];
    };
    const inTransaction: SqlExecutor = {
        dialect: 'sqlite',
        query: async (sql, params = []) => run(sql, params),
        transaction: work => work(inTransaction),
    };
    return {
        dialect: 'sqlite',
        transport: { encrypted: true, host: 'localhost', description: 'SQLite (local file, no network)' },
        query: (sql, params = []) => exclusive(async () => run(sql, params)),
        transaction: work => exclusive(async () => {
            db.exec('BEGIN IMMEDIATE');
            try {
                const result = await work(inTransaction);
                db.exec('COMMIT');
                return result;
            } catch (err) {
                try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
                throw err;
            }
        }),
    };
}

// --- Microsoft SQL Server (mssql) -------------------------------------------------------------

export interface MssqlRequestLike {
    input(name: string, value: unknown): MssqlRequestLike;
    query(sql: string): Promise<{ recordset?: any[] }>;
}

/** `mssql` `ConnectionPool` (connected) */
export interface MssqlPoolLike {
    config?: { server?: string; options?: { encrypt?: boolean; trustServerCertificate?: boolean } };
    request(): MssqlRequestLike;
    transaction(): {
        begin(isolationLevel?: number): Promise<unknown>;
        commit(): Promise<void>;
        rollback(): Promise<void>;
        request(): MssqlRequestLike;
    };
}

export function mssqlExecutor(pool: MssqlPoolLike): SqlExecutor {
    const run = (newRequest: () => MssqlRequestLike): SqlExecutor => ({
        dialect: 'mssql',
        async query(sql, params = []) {
            let request = newRequest();
            params.forEach((value, i) => { request = request.input(`p${i + 1}`, bindable('mssql', value)); });
            let i = 0;
            return (await request.query(sql.replace(/\?/g, () => `@p${++i}`))).recordset ?? [];
        },
        transaction: work => work(run(newRequest)),
    });
    const options = pool.config?.options ?? {};
    const transport: TransportInfo = {
        encrypted: options.encrypt !== false && options.trustServerCertificate !== true,
        host: pool.config?.server, description: 'SQL Server (mssql)',
    };
    return {
        ...run(() => pool.request()),
        transport,
        async transaction(work) {
            const transaction = pool.transaction();
            await transaction.begin();
            try {
                const result = await work(run(() => transaction.request()));
                await transaction.commit();
                return result;
            } catch (err) {
                await transaction.rollback().catch(() => undefined);
                throw err;
            }
        },
    };
}
