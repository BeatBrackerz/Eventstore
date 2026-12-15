import type {IKeyStore, StoredDataKey, TransportInfo} from "../../ports/index.js";
import {type RedisCommandClientLike, type RedisEventStoreOptions, redisTransport} from "./RedisClient.js";

// Keys: <p>key:<keyId> (string, JSON)   <p>keyscope:<scope> (sorted set of key ids by creation time)
//       <p>keys (sorted set of all key ids, score 0: ordered by id)
/**
 * Wrapped data keys in Redis (same hash tag as the event store). Make Redis durable (AOF): losing
 * a key loses every record it encrypted.
 */
export class RedisKeyStore implements IKeyStore {
    private readonly prefix: string;

    constructor(private readonly redis: RedisCommandClientLike, options: RedisEventStoreOptions = {}) {
        this.prefix = options.keyPrefix ?? '{es}:';
    }

    transport(): TransportInfo {
        return redisTransport(this.redis);
    }

    async get(keyId: string): Promise<StoredDataKey | null> {
        const json = await this.redis.call('GET', `${this.prefix}key:${keyId}`) as string | null;
        return json ? JSON.parse(json) : null;
    }

    async findLatest(scope: string): Promise<StoredDataKey | null> {
        const [keyId] = await this.redis.call('ZREVRANGE', `${this.prefix}keyscope:${scope}`, 0, 0) as string[];
        return keyId ? this.get(keyId) : null;
    }

    async create(key: StoredDataKey): Promise<void> {
        await this.redis.call('EVAL', `
redis.call('SET', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3])
redis.call('ZADD', KEYS[3], 0, ARGV[3])`, 3,
            `${this.prefix}key:${key.keyId}`, `${this.prefix}keyscope:${key.scope}`, `${this.prefix}keys`,
            JSON.stringify(key), Date.parse(key.createdAt), key.keyId);
    }

    async update(key: StoredDataKey): Promise<void> {
        await this.redis.call('SET', `${this.prefix}key:${key.keyId}`, JSON.stringify(key), 'XX');
    }

    async deleteScope(scope: string): Promise<number> {
        return Number(await this.redis.call('EVAL', `
local ids = redis.call('ZRANGE', KEYS[1], 0, -1)
for _, id in ipairs(ids) do
  redis.call('DEL', ARGV[1] .. 'key:' .. id)
  redis.call('ZREM', ARGV[1] .. 'keys', id)
end
redis.call('DEL', KEYS[1])
return #ids`, 1, `${this.prefix}keyscope:${scope}`, this.prefix));
    }

    async list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]> {
        const ids = await this.redis.call('ZRANGEBYLEX', `${this.prefix}keys`, afterKeyId ? `(${afterKeyId}` : '-', '+', 'LIMIT', 0, limit) as string[];
        const keys = await Promise.all(ids.map(id => this.get(id)));
        return keys.filter((k): k is StoredDataKey => k !== null);
    }
}
