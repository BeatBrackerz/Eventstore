import {createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID} from "node:crypto";
import {EventStoreError} from "../../domain/index.js";
import type {AuditEntry, IAuditSink, IKeyProvider, IKeyStore, StoredDataKey} from "../../ports/index.js";

/**
 * Cryptography of the compliance layer (BSI TR-02102-1): AES-256 in GCM mode with 96-bit random
 * IVs and 128-bit tags; keys and IVs from the operating system's CSPRNG (node:crypto).
 */
export const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Encrypted value as stored in place of a payload or snapshot state */
export interface Envelope {
    es_enc: 1; // Format version
    kid: string; // Data key id
    iv: string; // Base64
    ct: string; // Base64: ciphertext followed by the GCM tag
}

export function isEnvelope(value: unknown): value is Envelope {
    return typeof value === 'object' && value !== null && (value as Envelope).es_enc === 1 && typeof (value as Envelope).kid === 'string';
}

export function seal(key: Uint8Array, plaintext: Uint8Array, aad: string): { iv: string; ct: string } {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    return { iv: iv.toString('base64'), ct: ct.toString('base64') };
}

/** Throws if the ciphertext, the IV or the associated data were changed */
export function open(key: Uint8Array, iv: string, ct: string, aad: string): Buffer {
    const data = Buffer.from(ct, 'base64');
    if (data.length < TAG_BYTES) throw new IntegrityError('ciphertext too short');
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64'), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
    try {
        return Buffer.concat([decipher.update(data.subarray(0, data.length - TAG_BYTES)), decipher.final()]);
    } catch {
        throw new IntegrityError('authentication failed');
    }
}

/** Stored data failed its integrity check: it was changed or does not belong where it is */
export class IntegrityError extends EventStoreError {
    constructor(detail: string) {
        super(`Integrity check failed: ${detail}`);
        this.name = 'IntegrityError';
    }
}

/** SHA-256 of a key scope: stored instead of the scope, which may identify a person */
export function hashScope(scope: string): string {
    return createHash('sha256').update(`es-scope:${scope}`, 'utf8').digest('hex');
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

    private async currentKey(scope: string): Promise<{ keyId: string; key: Uint8Array }> {
        const latest = await this.options.keyStore.findLatest(scope);
        if (latest && Date.now() - Date.parse(latest.createdAt) < this.rotationMs) {
            const key = await this.keyForReading(latest.keyId);
            if (key) return { keyId: latest.keyId, key };
        }

        const key = randomBytes(32);
        const stored: StoredDataKey = { keyId: randomUUID(), scope, wrappedKey: '', kekId: '', createdAt: new Date().toISOString() };
        const wrapped = await this.options.keyProvider.wrap(key, context(stored));
        stored.wrappedKey = wrapped.wrappedKey;
        stored.kekId = wrapped.keyId;
        await this.options.keyStore.create(stored);
        await this.options.audit({ action: 'key.create', outcome: 'success', keyId: stored.keyId, scope, detail: `kek ${stored.kekId}` });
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
