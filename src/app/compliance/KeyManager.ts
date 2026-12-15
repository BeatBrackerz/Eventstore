import {EventStoreError} from "../../domain/index.js";
import {randomBytes, randomId, sha256Hex} from "./crypto.js";
import type {AuditEntry, IKeyProvider, IKeyStore, StoredDataKey} from "../../ports/index.js";

/** Encrypted value as stored in place of a payload or snapshot state */
export interface Envelope {
    es_enc: 1; // Format version
    kid: string; // Data key id
    iv: string; // Base64
    ct: string; // Base64: ciphertext followed by the GCM tag
    tnt?: string; // SHA-256 of the tenant (tenant separation); bound to the ciphertext via the associated data
}

export function isEnvelope(value: unknown): value is Envelope {
    return typeof value === 'object' && value !== null && (value as Envelope).es_enc === 1 && typeof (value as Envelope).kid === 'string';
}

/** SHA-256 of a key scope: stored instead of the scope, which may identify a person */
export function hashScope(scope: string): string {
    return sha256Hex(`es-scope:${scope}`);
}

export interface KeyManagerOptions {
    keyProvider: IKeyProvider;
    keyStore: IKeyStore;
    audit: (entry: Omit<AuditEntry, 'at'>) => Promise<void>;
    /** Days after which a scope gets a new data key for new records (default: 90) */
    dataKeyRotationDays?: number;
    /** How long unwrapped data keys stay in memory (default: 5 minutes; 0: not at all) */
    dataKeyCacheMs?: number;
    dataKeyCacheSize?: number; // default: 10000
}

/**
 * Data encryption keys: one per scope and rotation period, created on first use, wrapped by the
 * key provider's KEK and stored in the key store. Unwrapped keys are kept in memory for a short time.
 */
export class KeyManager {
    private readonly cache = new Map<string, { key: Uint8Array; scope: string; expires: number }>();
    private readonly pending = new Map<string, Promise<{ keyId: string; key: Uint8Array }>>();
    private readonly rotationMs: number;
    private readonly cacheMs: number;
    private readonly cacheSize: number;

    constructor(private readonly options: KeyManagerOptions) {
        this.rotationMs = (options.dataKeyRotationDays ?? 90) * 86_400_000;
        this.cacheMs = options.dataKeyCacheMs ?? 5 * 60_000;
        this.cacheSize = options.dataKeyCacheSize ?? 10_000;
    }

    /** The key new records of a scope are encrypted with */
    async keyForWriting(scope: string): Promise<{ keyId: string; key: Uint8Array }> {
        const hashed = hashScope(scope);
        let pending = this.pending.get(hashed);
        if (!pending) {
            pending = this.currentKey(hashed).finally(() => this.pending.delete(hashed));
            this.pending.set(hashed, pending);
        }
        return pending;
    }

    /** The key of a record, or null if it was destroyed (crypto-shredding) */
    async keyForReading(keyId: string): Promise<Uint8Array | null> {
        const cached = this.cache.get(keyId);
        if (cached && cached.expires > Date.now()) return cached.key;
        const stored = await this.options.keyStore.get(keyId);
        if (!stored) return null;
        const key = await this.options.keyProvider.unwrap(stored.wrappedKey, stored.kekId, context(stored));
        this.remember(keyId, stored.scope, key);
        return key;
    }

    /** Destroy every key of a scope: its records become unreadable, in all copies and backups */
    async shred(scope: string): Promise<number> {
        const hashed = hashScope(scope);
        for (const [keyId, entry] of this.cache) if (entry.scope === hashed) this.cache.delete(keyId);
        const deleted = await this.options.keyStore.deleteScope(hashed);
        await this.options.audit({ action: 'key.shred', outcome: 'success', scope: hashed, count: deleted });
        return deleted;
    }

    /** Wrap every data key with the provider's current KEK (after a KEK rotation or a change of KMS key) */
    async rewrapAll(options: { onlyOutdated?: boolean } = {}): Promise<number> {
        let count = 0;
        for (let after: string | undefined; ;) {
            const page = await this.options.keyStore.list(after, 100);
            for (const stored of page) {
                if (options.onlyOutdated !== false && stored.kekId === this.options.keyProvider.keyId) continue;
                const key = await this.options.keyProvider.unwrap(stored.wrappedKey, stored.kekId, context(stored));
                const wrapped = await this.options.keyProvider.wrap(key, context(stored));
                await this.options.keyStore.update({ ...stored, wrappedKey: wrapped.wrappedKey, kekId: wrapped.keyId });
                await this.options.audit({ action: 'key.rewrap', outcome: 'success', keyId: stored.keyId, scope: stored.scope, detail: `kek ${stored.kekId} -> ${wrapped.keyId}` });
                count++;
            }
            if (page.length < 100) return count;
            after = page.at(-1)!.keyId;
        }
    }

    forget(): void {
        this.cache.clear();
    }

    /** Start a new data key for a scope now (e.g. after a suspected compromise); older keys stay for reading */
    async rotate(scope: string, reason: string): Promise<string> {
        const hashed = hashScope(scope);
        await this.pending.get(hashed)?.catch(() => undefined);
        const created = this.currentKey(hashed, reason);
        this.pending.set(hashed, created.finally(() => this.pending.delete(hashed)));
        return (await created).keyId;
    }

    private async currentKey(scope: string, forceReason?: string): Promise<{ keyId: string; key: Uint8Array }> {
        const latest = await this.options.keyStore.findLatest(scope);
        if (!forceReason && latest && Date.now() - Date.parse(latest.createdAt) < this.rotationMs) {
            const key = await this.keyForReading(latest.keyId);
            if (key) return { keyId: latest.keyId, key };
        }

        // Strictly newer than the latest key, so findLatest picks it even within the same millisecond
        const key = randomBytes(32);
        const stored: StoredDataKey = { keyId: randomId(), scope, wrappedKey: '', kekId: '', createdAt: new Date(Math.max(Date.now(), latest ? Date.parse(latest.createdAt) + 1 : 0)).toISOString() };
        const wrapped = await this.options.keyProvider.wrap(key, context(stored));
        stored.wrappedKey = wrapped.wrappedKey;
        stored.kekId = wrapped.keyId;
        await this.options.keyStore.create(stored);
        await this.options.audit({ action: 'key.create', outcome: 'success', keyId: stored.keyId, scope, detail: `kek ${stored.kekId}${forceReason ? `; rotated: ${forceReason}` : ''}` });
        this.remember(stored.keyId, scope, key);
        return { keyId: stored.keyId, key };
    }

    private remember(keyId: string, scope: string, key: Uint8Array): void {
        if (this.cacheMs <= 0) return;
        this.cache.delete(keyId);
        this.cache.set(keyId, { key, scope, expires: Date.now() + this.cacheMs });
        while (this.cache.size > this.cacheSize) this.cache.delete(this.cache.keys().next().value!);
    }
}

/** Binds a wrapped key to its id and scope */
function context(key: Pick<StoredDataKey, 'keyId' | 'scope'>): string {
    return `es-dek:${key.keyId}:${key.scope}`;
}

export function requireConfig<T>(value: T | undefined, name: string): T {
    if (value === undefined || value === null) throw new EventStoreError(`C5 mode requires compliance.${name}`);
    return value;
}
