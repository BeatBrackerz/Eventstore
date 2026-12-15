import {tlsOption} from "../shared/transport.js";
import type {ILogger, TransportInfo} from "../../ports/index.js";
import type {EventRecord} from "../../domain/index.js";

/**
 * Minimal subset of the Redis client API used by the event store.
 *
 * `ioredis` clients (`Redis` and `Cluster`) satisfy it structurally, so `ioredis`
 * does not have to be installed unless you actually use Redis.
 */
export interface RedisClientLike {
    options?: RedisConnectionOptions;
    get(key: string): Promise<string | null>;
    set(key: string, value: string, secondsToken: 'EX', seconds: number): Promise<unknown>;
    unlink(...keys: string[]): Promise<number>;
    scan(cursor: string, matchToken: 'MATCH', pattern: string, countToken: 'COUNT', count: number): Promise<[cursor: string, keys: string[]]>;
    info?(section: string): Promise<string>;
    /** Present on cluster clients; pattern operations run against every master node. */
    nodes?(role: 'master'): RedisClientLike[];
}

/**
 * Options of the Redis cache: entry lifetimes and key prefix (same fields as `CacheConfig`)
 */
export interface RedisCacheOptions {
    ttl?: {
        events?: number;
        snapshots?: number;
        sequences?: number;
        aggregateEvents?: number;
    };
    keyPrefix?: string;
    logger?: ILogger; // Where failed cache operations are reported (default: console); they never fail the caller
    redact?: boolean; // Log error names and codes only (set by the compliance mode)
}

/**
 * Minimal Redis client used by the Redis event store adapters: `ioredis` clients (`Redis`,
 * `Cluster`) satisfy it with their generic `call` method.
 */
export interface RedisCommandClientLike {
    options?: RedisConnectionOptions;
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
export const APPEND = `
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

export const SCAN = 1000;


export function toRecord(base: Omit<EventRecord, 'sequence_number'>, sequence: number, position: number): EventRecord {
    return { ...base, sequence_number: sequence, transaction_id: String(position), global_position: position };
}

/** XRANGE reply: [[id, [field, value, ...]], ...] */
export function parseEntries(reply: unknown): EventRecord[] {
    return (reply as Array<[string, string[]]>).map(([, fields]) => {
        const values: Record<string, string> = {};
        for (let i = 0; i < fields.length; i += 2) values[fields[i]] = fields[i + 1];
        return toRecord(JSON.parse(values.e), Number(values.s), Number(values.p));
    });
}

/** Connection settings of an ioredis client (`Redis.options`, `Cluster.options.redisOptions`) */
export interface RedisConnectionOptions {
    host?: string;
    tls?: unknown;
    redisOptions?: { tls?: unknown };
}

/** Transport of a Redis client (C5 CRY-04): rediss:// URLs and the `tls` option encrypt */
export function redisTransport(client: { options?: RedisConnectionOptions }): TransportInfo {
    const options = client.options;
    if (!options) return { encrypted: 'unknown', description: 'Redis' };
    return { encrypted: tlsOption(options.tls ?? options.redisOptions?.tls), host: options.host, description: 'Redis (ioredis)' };
}
