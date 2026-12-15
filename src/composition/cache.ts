import type {ICacheService, ILogger} from "../ports/index.js";
import {MemoryCacheService, type MemoryCacheOptions, NoOpCacheService} from "../adapters/memory/index.js";
import {RedisCacheService, type RedisClientLike} from "../adapters/redis/index.js";
import type {AggregateCacheConfig} from "../app/AggregateCache.js";

/**
 * Cache configuration options: how aggregate reads are cached, and which cache adapter to use
 */
export interface CacheConfig extends AggregateCacheConfig {
    /** @deprecated Pass the client as `redis` to `createEventStore` instead. Still honoured. */
    redis?: RedisClientLike;
    memory?: MemoryCacheOptions; // Options for the in-memory cache used when no Redis client is configured
}

/**
 * Cache of aggregate reads: none if disabled, Redis if a client is given, otherwise in memory
 */
export function createCacheService(config: { redis?: RedisClientLike; cache?: CacheConfig; logger?: ILogger; compliance?: unknown }): ICacheService {
    const redis = config.redis ?? config.cache?.redis;
    return config.cache?.enabled === false
        ? new NoOpCacheService()
        : redis
            ? new RedisCacheService(redis, { ...config.cache, logger: config.logger, redact: config.compliance !== undefined })
            : new MemoryCacheService(config.cache?.memory);
}
