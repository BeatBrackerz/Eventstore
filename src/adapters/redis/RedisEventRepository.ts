import {type CreateEventInput, type CreateSnapshotInput, type EventRecord, EventStoreError, type QueryEventsOptions, type SnapshotRecord} from "../../domain/index.js";
import type {IEventRepository, ISequenceRepository, ISnapshotRepository, ReadAllQuery, ReadAllResult} from "../../ports/index.js";
import {newSnapshotRecord, readAllResult, selectEvents, uuidv7} from "../shared/records.js";

/**
 * Minimal Redis client used by the Redis event store adapters: `ioredis` clients (`Redis`,
 * `Cluster`) satisfy it with their generic `call` method.
 */
export interface RedisCommandClientLike {
    call(command: string, ...args: Array<string | number>): Promise<unknown>;
}

/**
 * Options of the Redis event store adapters
 */
export interface RedisEventStoreOptions {
    /**
     * Prefix of all keys (default: '{es}:'). The braces are a cluster hash tag: every key of the
     * event store lives in one slot, which the atomic append script needs.
     */
    keyPrefix?: string;
}

// Keys:  <p>head (string)  last global position
//        <p>streams (hash) last sequence number per aggregate
//        <p>log (stream)   all events, entry id <position>-0
//        <p>agg:<type>:<id> (stream)  events of one aggregate, entry id <sequence>-0
//        <p>snap:<type>:<id> (sorted set)  snapshots scored by sequence number
// Entries hold the event as JSON (field e) without sequence number and position (fields s, p).

/**
 * Appends events atomically. ARGV: prefix, mode ('append' or 'save'), count, then per event:
 * stream field, stream key, sequence (save mode) and the event JSON. Returns sequence/position pairs.
 */
const APPEND = `
local p, mode, n = ARGV[1], ARGV[2], tonumber(ARGV[3])
-- Scripts are not rolled back: check given sequence numbers before writing anything
if mode == 'save' then
  local last = {}
  for i = 0, n - 1 do
    local field, seq = ARGV[4 + i * 4], tonumber(ARGV[6 + i * 4])
    local current = last[field] or tonumber(redis.call('HGET', p .. 'streams', field) or '0')
    if seq <= current then return redis.error_reply('sequence number ' .. seq .. ' is already taken') end
    last[field] = seq
  end
end
local head = redis.call('INCRBY', p .. 'head', n) - n
local out = {}
for i = 0, n - 1 do
  local field, key, given, json = ARGV[4 + i * 4], ARGV[5 + i * 4], ARGV[6 + i * 4], ARGV[7 + i * 4]
  local seq
  if mode == 'append' then
    seq = redis.call('HINCRBY', p .. 'streams', field, 1)
  else
    seq = tonumber(given)
    local current = tonumber(redis.call('HGET', p .. 'streams', field) or '0')
    if seq > current then redis.call('HSET', p .. 'streams', field, seq) end
  end
  local pos = head + i + 1
  redis.call('XADD', key, seq .. '-0', 'e', json, 's', seq, 'p', pos)
  redis.call('XADD', p .. 'log', pos .. '-0', 'e', json, 's', seq, 'p', pos)
  out[#out + 1] = seq
  out[#out + 1] = pos
end
return out
`;

const SCAN = 1000;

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

/**
 * Sequence numbers of the Redis adapters (hash <prefix>streams)
 */
export class RedisSequenceRepository implements ISequenceRepository {
    private readonly prefix: string;

    constructor(private readonly redis: RedisCommandClientLike, options: RedisEventStoreOptions = {}) {
        this.prefix = options.keyPrefix ?? '{es}:';
    }

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return Number(await this.redis.call('HGET', `${this.prefix}streams`, JSON.stringify([aggregateType, aggregateId])) ?? 0);
    }

    async getNextSequence(aggregateId: string, aggregateType: string, count = 1): Promise<number> {
        return Number(await this.redis.call('HINCRBY', `${this.prefix}streams`, JSON.stringify([aggregateType, aggregateId]), count)) - count + 1;
    }
}

/**
 * Snapshots of the Redis adapters: a sorted set per aggregate, scored by sequence number
 */
export class RedisSnapshotRepository implements ISnapshotRepository {
    private readonly prefix: string;

    constructor(private readonly redis: RedisCommandClientLike, options: RedisEventStoreOptions = {}) {
        this.prefix = options.keyPrefix ?? '{es}:';
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        const record = newSnapshotRecord(snapshot, new Date().toISOString());
        // Members sort by time within a sequence number: equal scores are ordered by member
        await this.redis.call('ZADD', this.key(record.aggregate_type, record.aggregate_id), record.sequence_number, `${record.created_at}|${record.id}|${JSON.stringify(record)}`);
        return record;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, '+inf', '-inf');
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, String(sequenceNumber), '-inf');
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, '+inf', `(${afterSequence}`);
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        return Number(await this.redis.call('ZREMRANGEBYRANK', this.key(aggregateType, aggregateId), 0, -(Math.max(0, keepCount) + 1)));
    }

    private async newest(aggregateType: string, aggregateId: string, max: string, min: string): Promise<SnapshotRecord | null> {
        const [member] = await this.redis.call('ZREVRANGEBYSCORE', this.key(aggregateType, aggregateId), max, min, 'LIMIT', 0, 1) as string[];
        return member ? JSON.parse(member.slice(member.indexOf('|', member.indexOf('|') + 1) + 1)) : null;
    }

    private key(aggregateType: string, aggregateId: string): string {
        return `${this.prefix}snap:${encodeURIComponent(aggregateType)}:${encodeURIComponent(aggregateId)}`;
    }
}

function toRecord(base: Omit<EventRecord, 'sequence_number'>, sequence: number, position: number): EventRecord {
    return { ...base, sequence_number: sequence, transaction_id: String(position), global_position: position };
}

/** XRANGE reply: [[id, [field, value, ...]], ...] */
function parseEntries(reply: unknown): EventRecord[] {
    return (reply as Array<[string, string[]]>).map(([, fields]) => {
        const values: Record<string, string> = {};
        for (let i = 0; i < fields.length; i += 2) values[fields[i]] = fields[i + 1];
        return toRecord(JSON.parse(values.e), Number(values.s), Number(values.p));
    });
}
