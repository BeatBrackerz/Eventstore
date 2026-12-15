import {type CreateEventInput, type EventRecord, EventStoreError, type QueryEventsOptions} from "../../domain/index.js";
import type {IEventRepository, ReadAllQuery, ReadAllResult, TransportInfo} from "../../ports/index.js";
import {readAllResult, selectEvents, uuidv7} from "../shared/records.js";
import {APPEND, parseEntries, type RedisCommandClientLike, type RedisEventStoreOptions, SCAN, toRecord, redisTransport} from "./RedisClient.js";

/**
 * Event repository on Redis Streams. An append is one Lua script, so it is atomic and appends
 * are applied one after another: global positions follow commit order. Make Redis durable
 * (AOF with `appendfsync everysec` or `always`) if it is your system of record.
 */
export class RedisEventRepository implements IEventRepository {
    private readonly prefix: string;

    constructor(private readonly redis: RedisCommandClientLike, options: RedisEventStoreOptions = {}) {
        this.prefix = options.keyPrefix ?? '{es}:';
    }

    transport(): TransportInfo {
        return redisTransport(this.redis);
    }

    async saveEvent(event: CreateEventInput, sequenceNumber: number): Promise<EventRecord> {
        return (await this.saveEvents([{ event, sequenceNumber }]))[0];
    }

    async saveEvents(events: Array<{ event: CreateEventInput; sequenceNumber: number }>): Promise<EventRecord[]> {
        return this.run('save', events.map(e => e.event), events.map(e => e.sequenceNumber));
    }

    async appendEvents(events: CreateEventInput[]): Promise<EventRecord[]> {
        return this.run('append', events);
    }

    async findEvents(options: QueryEventsOptions): Promise<EventRecord[]> {
        if (options.aggregate_id !== undefined && options.aggregate_type !== undefined) {
            const key = this.streamKey(options.aggregate_type, options.aggregate_id);
            const from = options.from_sequence !== undefined ? `${Math.max(1, options.from_sequence)}-0` : '-';
            const to = options.to_sequence !== undefined ? `${options.to_sequence}-0` : '+';
            const desc = options.order === 'desc';
            const count = options.limit ? ['COUNT', options.limit] : [];
            const entries = await this.redis.call(desc ? 'XREVRANGE' : 'XRANGE', key, desc ? to : from, desc ? from : to, ...count);
            return parseEntries(entries);
        }
        // Without an aggregate: read the whole log (expensive on large stores)
        return selectEvents(await this.scanLog(0, Infinity), options);
    }

    async findEventsByAggregate(aggregateId: string, aggregateType: string, fromSequence?: number): Promise<EventRecord[]> {
        return this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, from_sequence: fromSequence });
    }

    async findEventsByType(type: string, limit?: number): Promise<EventRecord[]> {
        return this.findEvents({ type, limit, order: 'desc' });
    }

    async findLatestEvent(aggregateId: string, aggregateType: string): Promise<EventRecord | null> {
        return (await this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, order: 'desc', limit: 1 }))[0] ?? null;
    }

    async readAll(query: ReadAllQuery): Promise<ReadAllResult> {
        const head = Number(await this.redis.call('GET', `${this.prefix}head`) ?? 0);
        const scanned = await this.scanLog(query.after.globalPosition, SCAN, head);
        return readAllResult(query, scanned, head, scanned.length < SCAN);
    }

    streamKey(aggregateType: string, aggregateId: string): string {
        return `${this.prefix}agg:${encodeURIComponent(aggregateType)}:${encodeURIComponent(aggregateId)}`;
    }

    private async run(mode: 'append' | 'save', events: CreateEventInput[], sequences?: number[]): Promise<EventRecord[]> {
        if (events.length === 0) return [];
        const createdAt = new Date().toISOString();
        const bases = events.map(event => ({
            id: uuidv7(),
            type: event.type,
            aggregate_id: event.aggregate_id,
            aggregate_type: event.aggregate_type,
            version: event.version ?? 1,
            payload: event.payload ?? {},
            metadata: event.metadata ?? {},
            created_at: createdAt,
            created_by: event.created_by,
        }));
        const args = bases.flatMap((base, i) => [
            JSON.stringify([base.aggregate_type, base.aggregate_id]),
            this.streamKey(base.aggregate_type, base.aggregate_id),
            sequences ? String(sequences[i]) : '0',
            JSON.stringify(base),
        ]);
        let result: unknown;
        try {
            result = await this.redis.call('EVAL', APPEND, 0, this.prefix, mode, events.length, ...args);
        } catch (err) {
            throw new EventStoreError(`Failed to append events to Redis: ${(err as Error)?.message ?? err}`, err);
        }
        const numbers = (result as Array<string | number>).map(Number);
        return bases.map((base, i) => toRecord(base, numbers[2 * i], numbers[2 * i + 1]));
    }

    /** Log entries after a position (up to `head`), at most `max` */
    private async scanLog(after: number, max: number, head?: number): Promise<EventRecord[]> {
        const events: EventRecord[] = [];
        let start = `${after + 1}-0`;
        const end = head !== undefined ? `${head}-0` : '+';
        while (events.length < max) {
            const count = Math.min(SCAN, max - events.length);
            const page = parseEntries(await this.redis.call('XRANGE', `${this.prefix}log`, start, end, 'COUNT', count));
            events.push(...page);
            if (page.length < count) break;
            start = `${page.at(-1)!.global_position! + 1}-0`;
        }
        return events;
    }
}
