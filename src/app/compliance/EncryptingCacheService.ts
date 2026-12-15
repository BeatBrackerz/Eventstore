import type {ICacheService} from "../../ports/index.js";
import {fromUtf8, open, seal, utf8} from "./crypto.js";
import {type Envelope, isEnvelope} from "./KeyManager.js";
import type {ComplianceRuntime} from "./ComplianceRuntime.js";

/**
 * Decorator: stores cache entries encrypted (AES-256-GCM, bound to their cache key), so a shared
 * cache such as Redis never holds plaintext. Entries that cannot be decrypted count as misses.
 */
export class EncryptingCacheService implements ICacheService {
    readonly scope: 'local' | 'shared' | undefined;
    deleteMany?: ICacheService['deleteMany'];
    stats?: ICacheService['stats'];

    constructor(private readonly inner: ICacheService, private readonly c: ComplianceRuntime) {
        this.scope = inner.scope;
        if (inner.deleteMany) this.deleteMany = keys => inner.deleteMany!(keys);
        if (inner.stats) this.stats = pattern => inner.stats!(pattern);
    }

    async get<T>(key: string): Promise<T | null> {
        return this.decrypt<T>(key, await this.inner.get<Envelope>(key));
    }

    async set<T>(key: string, value: T, ttl: number): Promise<void> {
        await this.inner.set(key, await this.encrypt(key, value), ttl);
    }

    delete(key: string): Promise<void> {
        return this.inner.delete(key);
    }

    deletePattern(pattern: string): Promise<void> {
        return this.inner.deletePattern(pattern);
    }

    async getMultiple<T>(keys: string[]): Promise<Map<string, T>> {
        const stored = await this.inner.getMultiple<Envelope>(keys);
        const result = new Map<string, T>();
        for (const [key, value] of stored) {
            const decrypted = await this.decrypt<T>(key, value);
            if (decrypted !== null) result.set(key, decrypted);
        }
        return result;
    }

    async setMultiple<T>(entries: Array<{ key: string; value: T; ttl: number }>): Promise<void> {
        await this.inner.setMultiple(await Promise.all(entries.map(async e => ({ ...e, value: await this.encrypt(e.key, e.value) }))));
    }

    private async encrypt(cacheKey: string, value: unknown): Promise<Envelope> {
        const { keyId, key } = await this.c.cacheKey();
        return { es_enc: 1, kid: keyId, ...await seal(key, utf8(JSON.stringify(value)), `es:1|cache|${keyId}|${cacheKey}|${this.c.tenantHash() ?? ''}`) };
    }

    private async decrypt<T>(cacheKey: string, value: Envelope | null): Promise<T | null> {
        if (!isEnvelope(value)) return null; // Plaintext entries from before C5 mode are ignored
        const key = await this.c.keys.keyForReading(value.kid);
        if (!key) return null;
        try {
            return JSON.parse(fromUtf8(await open(key, value.iv, value.ct, `es:1|cache|${value.kid}|${cacheKey}|${this.c.tenantHash() ?? ''}`)));
        } catch {
            return null; // Tampered or moved entries are misses; the database stays the source of truth
        }
    }
}

/** Associated data: binds the ciphertext to its event, so it cannot be moved to another one */
