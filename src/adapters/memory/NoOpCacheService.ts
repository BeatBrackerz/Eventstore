import type {ICacheService} from "../../ports/index.js";

/**
 * Adapter: No-Op Cache Service (for when caching is disabled)
 */
export class NoOpCacheService implements ICacheService {
    readonly enabled = false;
    async get<_T>(): Promise<_T | null> { return null; }
    async set<_T>(): Promise<void> {}
    async delete(): Promise<void> {}
    async deletePattern(): Promise<void> {}
    async getMultiple<_T>(): Promise<Map<string, _T>> { return new Map(); }
    async setMultiple<_T>(): Promise<void> {}
    cacheKey(...parts: string[]): string { return parts.join(':'); }
    getTTL(): number { return 0; }
}
