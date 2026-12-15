import {createCipheriv, createDecipheriv, randomBytes} from "node:crypto";
import {EventStoreError} from "../../domain/index.js";
import type {IKeyProvider} from "../../ports/index.js";

/**
 * Key encryption keys held by this process (AES-256-GCM key wrapping): for development, tests
 * and keys loaded from an HSM or secret manager at startup. Production on C5 level: use a KMS
 * provider, so the master key never leaves the KMS.
 */
export class LocalKeyProvider implements IKeyProvider {
    readonly kind = 'local' as const;
    readonly keyId: string;
    private readonly keys: Map<string, Buffer>;

    /** `keys`: id → 32-byte key (base64); `currentKeyId` wraps new keys (default: the last one) */
    constructor(options: { keys: Readonly<Record<string, string>>; currentKeyId?: string }) {
        this.keys = new Map(Object.entries(options.keys).map(([id, key]) => [id, Buffer.from(key, 'base64')]));
        for (const [id, key] of this.keys) if (key.length !== 32) throw new EventStoreError(`Key ${id} must be 32 bytes (base64)`);
        this.keyId = options.currentKeyId ?? [...this.keys.keys()].at(-1)!;
        if (!this.keys.has(this.keyId)) throw new EventStoreError('LocalKeyProvider needs at least one key');
    }

    /** A new random 32-byte key, base64 */
    static generateKey(): string {
        return randomBytes(32).toString('base64');
    }

    async wrap(dataKey: Uint8Array, context: string): Promise<{ wrappedKey: string; keyId: string }> {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.keys.get(this.keyId)!, iv);
        cipher.setAAD(Buffer.from(context, 'utf8'));
        return { wrappedKey: Buffer.concat([iv, cipher.update(dataKey), cipher.final(), cipher.getAuthTag()]).toString('base64'), keyId: this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string, context: string): Promise<Uint8Array> {
        const kek = this.keys.get(keyId);
        if (!kek) throw new EventStoreError(`Unknown key encryption key ${keyId}`);
        const data = Buffer.from(wrappedKey, 'base64');
        const decipher = createDecipheriv('aes-256-gcm', kek, data.subarray(0, 12));
        decipher.setAAD(Buffer.from(context, 'utf8'));
        decipher.setAuthTag(data.subarray(data.length - 16));
        return Buffer.concat([decipher.update(data.subarray(12, data.length - 16)), decipher.final()]);
    }
}
