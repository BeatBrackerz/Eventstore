import {
    type CreateEventInput,
    type EventRecord,
    EventStoreError,
    type QueryEventsOptions,
    type SnapshotRecord,
} from "../../domain/index.js";
import type {
    AggregateStatsData,
    IEventRepository,
    LoadedStream,
    ReadAllQuery,
    ReadAllResult,
    StreamQuery,
    TransportInfo,
} from "../../ports/index.js";
import {buildAppend, isoTimestamp, logPosition, newEventRecord, parseJson} from "../shared/records.js";
import {limitClause, lockClause, type SqlExecutor} from "./SqlClient.js";

const COLUMNS = 'id, type, aggregate_id, aggregate_type, sequence_number, version, payload, metadata, created_at, created_by, global_position';
// 11 parameters per row: SQL Server allows 2100 per statement
const INSERT_CHUNK = 150;

/**
 * Event repository for PostgreSQL, MySQL/MariaDB, SQLite and SQL Server (tables: see sqlSchema).
 *
 * Every append locks the single row of es_log, so appends commit one after another and global
 * positions follow commit order: readAll never skips an event of a transaction that commits later.
 * The price is one append at a time per database – plenty for most applications; for very high
 * write rates on PostgreSQL use the Supabase/PostgreSQL schema (sql/eventstore.sql) instead.
 */
export class SqlEventRepository implements IEventRepository {
    constructor(private readonly db: SqlExecutor) {}

    async saveEvent(event: CreateEventInput, sequenceNumber: number): Promise<EventRecord> {
        return (await this.saveEvents([{ event, sequenceNumber }]))[0];
    }

    transport(): TransportInfo {
        return this.db.transport ?? { encrypted: 'unknown', description: `SQL (${this.db.dialect})` };
    }

    async saveEvents(events: Array<{ event: CreateEventInput; sequenceNumber: number }>): Promise<EventRecord[]> {
        const createdAt = new Date().toISOString();
        return this.write(async head => events.map(({ event, sequenceNumber }, i) => newEventRecord(event, sequenceNumber, createdAt, head + i + 1)));
    }

    async appendEvents(events: CreateEventInput[]): Promise<EventRecord[]> {
        return this.write((head, last) => Promise.resolve(buildAppend(events, group => last.get(streamKey(group.aggregateType, group.aggregateId)) ?? 0, head)), events);
    }

    async findEvents(options: QueryEventsOptions): Promise<EventRecord[]> {
        const where: string[] = [], params: unknown[] = [];
        const add = (sql: string, value: unknown) => { if (value !== undefined) { where.push(sql); params.push(value); } };
        add('aggregate_id = ?', options.aggregate_id);
        add('aggregate_type = ?', options.aggregate_type);
        add('type = ?', options.type);
        add('sequence_number >= ?', options.from_sequence);
        add('sequence_number <= ?', options.to_sequence);
        const direction = options.order === 'desc' ? 'DESC' : 'ASC';
        const order = options.aggregate_id !== undefined ? `sequence_number ${direction}` : `global_position ${direction}`;
        return this.select(`${whereClause(where)} ORDER BY ${order}${options.limit ? limitClause(this.db.dialect, options.limit) : ''}`, params);
    }

    async findEventsByAggregate(aggregateId: string, aggregateType: string, fromSequence?: number): Promise<EventRecord[]> {
        return this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, from_sequence: fromSequence });
    }

    async findEventsByType(type: string, limit?: number): Promise<EventRecord[]> {
        return this.select(` WHERE type = ? ORDER BY global_position DESC${limit ? limitClause(this.db.dialect, limit) : ''}`, [type]);
    }

    async findLatestEvent(aggregateId: string, aggregateType: string): Promise<EventRecord | null> {
        return (await this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, order: 'desc', limit: 1 }))[0] ?? null;
    }

    async loadStream(query: StreamQuery): Promise<LoadedStream> {
        let snapshot: SnapshotRecord | null = null;
        if (query.withSnapshot) {
            const params: unknown[] = [query.aggregateType, query.aggregateId];
            if (query.toSequence !== undefined) params.push(query.toSequence);
            const rows = await this.db.query(
                `SELECT id, aggregate_id, aggregate_type, sequence_number, state, version, created_at FROM es_snapshots
                 WHERE aggregate_type = ? AND aggregate_id = ?${query.toSequence !== undefined ? ' AND sequence_number <= ?' : ''}
                 ORDER BY sequence_number DESC, created_at DESC${limitClause(this.db.dialect, 1)}`, params);
            snapshot = rows[0] ? toSnapshot(rows[0]) : null;
        }
        const from = snapshot ? snapshot.sequence_number + 1 : query.fromSequence;
        const events = await this.findEvents({ aggregate_id: query.aggregateId, aggregate_type: query.aggregateType, from_sequence: from, to_sequence: query.toSequence });
        return { snapshot, events };
    }

    async getAggregateStats(aggregateId: string, aggregateType: string): Promise<AggregateStatsData> {
        const params = [aggregateType, aggregateId];
        const types = await this.db.query<{ type: string; n: unknown }>(
            'SELECT type, COUNT(*) AS n FROM es_events WHERE aggregate_type = ? AND aggregate_id = ? GROUP BY type ORDER BY type', params);
        const first = await this.select(` WHERE aggregate_type = ? AND aggregate_id = ? ORDER BY sequence_number ASC${limitClause(this.db.dialect, 1)}`, params);
        const last = await this.select(` WHERE aggregate_type = ? AND aggregate_id = ? ORDER BY sequence_number DESC${limitClause(this.db.dialect, 1)}`, params);
        const eventTypes = types.map(row => [row.type, Number(row.n)] as [string, number]);
        return { totalEvents: eventTypes.reduce((sum, [, n]) => sum + n, 0), firstEvent: first[0] ?? null, lastEvent: last[0] ?? null, eventTypes };
    }

    async findEventsPage(options: Omit<QueryEventsOptions, 'limit' | 'order'>, offset: number, limit: number): Promise<EventRecord[]> {
        const where: string[] = [], params: unknown[] = [];
        for (const [column, value] of [['aggregate_id', options.aggregate_id], ['aggregate_type', options.aggregate_type], ['type', options.type]] as const) {
            if (value !== undefined) { where.push(`${column} = ?`); params.push(value); }
        }
        if (options.from_sequence !== undefined) { where.push('sequence_number >= ?'); params.push(options.from_sequence); }
        if (options.to_sequence !== undefined) { where.push('sequence_number <= ?'); params.push(options.to_sequence); }
        return this.select(`${whereClause(where)} ORDER BY created_at, sequence_number, id${limitClause(this.db.dialect, limit, offset)}`, params);
    }

    async readAll(query: ReadAllQuery): Promise<ReadAllResult> {
        // Everything up to the head is committed: it was raised by the transaction that wrote it
        const head = Number((await this.db.query<{ head: unknown }>('SELECT head FROM es_log WHERE id = 1'))[0]?.head ?? 0);
        const where = ['global_position > ?', 'global_position <= ?'], params: unknown[] = [query.after.globalPosition, head];
        for (const [column, values] of [['type', query.eventTypes], ['aggregate_type', query.aggregateTypes]] as const) {
            if (!values) continue;
            if (values.length === 0) return { events: [], next: logPosition(Math.max(head, query.after.globalPosition)), done: true };
            where.push(`${column} IN (${values.map(() => '?').join(', ')})`);
            params.push(...values);
        }
        const events = await this.select(`${whereClause(where)} ORDER BY global_position${limitClause(this.db.dialect, query.limit)}`, params);
        return events.length === query.limit
            ? { events, next: logPosition(events.at(-1)!.global_position!), done: false }
            : { events, next: logPosition(Math.max(head, query.after.globalPosition)), done: true };
    }

    private async select(rest: string, params: unknown[]): Promise<EventRecord[]> {
        return (await this.db.query(`SELECT ${COLUMNS} FROM es_events${rest}`, params)).map(toEvent);
    }

    /** Lock the log, build the records from its head and the streams' last sequences, insert them and move both */
    private write(build: (head: number, last: Map<string, number>) => Promise<EventRecord[]>, appended?: CreateEventInput[]): Promise<EventRecord[]> {
        return this.db.transaction(async tx => {
            const lock = lockClause(tx.dialect);
            const rows = await tx.query<{ head: unknown }>(`SELECT head FROM es_log${lock.table} WHERE id = 1${lock.suffix}`);
            if (!rows[0]) throw new EventStoreError('The event store tables are missing: run ensureSqlSchema() once');
            const head = Number(rows[0].head);

            const last = new Map<string, number | undefined>();
            const streams = appended ?? [];
            for (const event of streams) {
                const key = streamKey(event.aggregate_type, event.aggregate_id);
                if (last.has(key)) continue;
                const row = await tx.query<{ last_sequence: unknown }>(
                    'SELECT last_sequence FROM es_streams WHERE aggregate_type = ? AND aggregate_id = ?', [event.aggregate_type, event.aggregate_id]);
                last.set(key, row[0] ? Number(row[0].last_sequence) : undefined);
            }

            const records = await build(head, new Map([...last].map(([k, v]) => [k, v ?? 0])));
            if (records.length === 0) return records;

            for (let i = 0; i < records.length; i += INSERT_CHUNK) {
                const chunk = records.slice(i, i + INSERT_CHUNK);
                await tx.query(
                    `INSERT INTO es_events (${COLUMNS}) VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
                    chunk.flatMap(e => [e.id, e.type, e.aggregate_id, e.aggregate_type, e.sequence_number, e.version,
                        JSON.stringify(e.payload), JSON.stringify(e.metadata), new Date(e.created_at), e.created_by, e.global_position]));
            }

            const highest = new Map<string, { type: string; id: string; sequence: number }>();
            for (const e of records) {
                const key = streamKey(e.aggregate_type, e.aggregate_id);
                if ((highest.get(key)?.sequence ?? 0) < e.sequence_number) highest.set(key, { type: e.aggregate_type, id: e.aggregate_id, sequence: e.sequence_number });
            }
            for (const [key, stream] of highest) {
                if (!appended && !last.has(key)) {
                    const row = await tx.query('SELECT 1 AS found FROM es_streams WHERE aggregate_type = ? AND aggregate_id = ?', [stream.type, stream.id]);
                    last.set(key, row[0] ? 1 : undefined);
                }
                if (last.get(key) === undefined) {
                    await tx.query('INSERT INTO es_streams (aggregate_type, aggregate_id, last_sequence) VALUES (?, ?, ?)', [stream.type, stream.id, stream.sequence]);
                } else {
                    await tx.query('UPDATE es_streams SET last_sequence = CASE WHEN last_sequence > ? THEN last_sequence ELSE ? END WHERE aggregate_type = ? AND aggregate_id = ?',
                        [stream.sequence, stream.sequence, stream.type, stream.id]);
                }
            }

            await tx.query('UPDATE es_log SET head = ? WHERE id = 1', [head + records.length]);
            return records;
        });
    }
}

export function streamKey(aggregateType: string, aggregateId: string): string {
    return JSON.stringify([aggregateType, aggregateId]);
}

function whereClause(conditions: string[]): string {
    return conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
}

export function toEvent(row: Record<string, unknown>): EventRecord {
    const position = Number(row.global_position);
    return {
        id: String(row.id).toLowerCase(),
        type: String(row.type),
        aggregate_id: String(row.aggregate_id),
        aggregate_type: String(row.aggregate_type),
        sequence_number: Number(row.sequence_number),
        version: Number(row.version),
        payload: parseJson(row.payload),
        metadata: parseJson(row.metadata),
        created_at: isoTimestamp(row.created_at),
        created_by: String(row.created_by),
        transaction_id: String(position),
        global_position: position,
    };
}

export function toSnapshot(row: Record<string, unknown>): SnapshotRecord {
    return {
        id: String(row.id).toLowerCase(),
        aggregate_id: String(row.aggregate_id),
        aggregate_type: String(row.aggregate_type),
        sequence_number: Number(row.sequence_number),
        state: parseJson(row.state),
        version: Number(row.version),
        created_at: isoTimestamp(row.created_at),
    };
}
