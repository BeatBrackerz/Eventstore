import type {ITransportAware} from "./ITransportAware.js";
/**
 * Port: Cache Service
 * Defines contract for caching
 */
export interface ICacheService extends ITransportAware {
    get<T>(key: string): Promise<T | null>;
    set<T>(key: string, value: T, ttl: number): Promise<void>;
    delete(key: string): Promise<void>;
    deletePattern(pattern: string): Promise<void>;
    getMultiple<T>(keys: string[]): Promise<Map<string, T>>;
    setMultiple<T>(entries: Array<{ key: string; value: T; ttl: number }>): Promise<void>;
    /** Optional: delete several keys at once. */
    deleteMany?(keys: string[]): Promise<void>;
    /**
     * Optional: `'local'` if entries live in this process only, `'shared'` (default) if several
     * processes share them. Local caches are updated in place after writes, shared ones are invalidated.
     */
    readonly scope?: 'local' | 'shared';
    /** Optional: number of entries matching a key pattern and memory in use (for getCacheStats) */
    stats?(pattern: string): Promise<{ keys: number; memory: string }>;
    /** Optional: false for a cache that stores nothing (e.g. NoOpCacheService), so callers skip it */
    readonly enabled?: boolean;
}
