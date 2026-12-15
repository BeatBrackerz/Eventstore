import {createCipheriv, createDecipheriv, randomBytes} from "node:crypto";
import {EventStoreError} from "../../domain/index.js";
import type {IKeyProvider} from "../../ports/index.js";

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'));

/**
 * Key encryption keys held by this process (AES-256-GCM key wrapping): for development, tests
 * and keys loaded from an HSM or secret manager at startup. Production on C5 level: use a KMS
 * provider, so the master key never leaves the KMS.
 */
export class LocalKeyProvider implements IKeyProvider {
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

/** `KMS` from `@aws-sdk/client-kms` (the aggregated client with method calls) */
export interface AwsKmsLike {
    encrypt(input: { KeyId: string; Plaintext: Uint8Array; EncryptionContext?: Record<string, string> }): Promise<{ CiphertextBlob?: Uint8Array; KeyId?: string }>;
    decrypt(input: { KeyId?: string; CiphertextBlob: Uint8Array; EncryptionContext?: Record<string, string> }): Promise<{ Plaintext?: Uint8Array }>;
}

/**
 * AWS KMS: data keys are encrypted by a KMS key (symmetric, optionally in CloudHSM/XKS for BYOK)
 * with the context as EncryptionContext, which CloudTrail records with every use.
 */
export class AwsKmsKeyProvider implements IKeyProvider {
    readonly keyId: string;

    constructor(private readonly kms: AwsKmsLike, options: { keyId: string }) {
        this.keyId = options.keyId;
    }

    async wrap(dataKey: Uint8Array, context: string): Promise<{ wrappedKey: string; keyId: string }> {
        const result = await this.kms.encrypt({ KeyId: this.keyId, Plaintext: dataKey, EncryptionContext: { 'es-context': context } });
        if (!result.CiphertextBlob) throw new EventStoreError('AWS KMS returned no ciphertext');
        return { wrappedKey: b64(result.CiphertextBlob), keyId: this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string, context: string): Promise<Uint8Array> {
        const result = await this.kms.decrypt({ KeyId: keyId, CiphertextBlob: bytes(wrappedKey), EncryptionContext: { 'es-context': context } });
        if (!result.Plaintext) throw new EventStoreError('AWS KMS returned no plaintext');
        return result.Plaintext;
    }
}

/** `CryptographyClient` from `@azure/keyvault-keys` */
export interface AzureCryptographyClientLike {
    wrapKey(algorithm: string, key: Uint8Array): Promise<{ result: Uint8Array; keyID?: string }>;
    unwrapKey(algorithm: string, encryptedKey: Uint8Array): Promise<{ result: Uint8Array }>;
}

/**
 * Azure Key Vault / Managed HSM: data keys are wrapped with `RSA-OAEP-256` (RSA keys) or
 * `A256KW` (Managed HSM, symmetric keys). Key wrapping has no associated data: the context is
 * enforced by the stored data's own authenticated encryption.
 */
export class AzureKeyVaultKeyProvider implements IKeyProvider {
    readonly keyId: string;
    private readonly algorithm: string;

    /**
     * `client`: CryptographyClient of the current key version; `keyId`: that version's id;
     * `clientFor`: client of an older version (for keys wrapped before a rotation)
     */
    constructor(private readonly client: AzureCryptographyClientLike, private readonly options: {
        keyId: string;
        algorithm?: 'RSA-OAEP-256' | 'A256KW';
        clientFor?: (keyId: string) => AzureCryptographyClientLike;
    }) {
        this.keyId = options.keyId;
        this.algorithm = options.algorithm ?? 'RSA-OAEP-256';
    }

    async wrap(dataKey: Uint8Array): Promise<{ wrappedKey: string; keyId: string }> {
        const result = await this.client.wrapKey(this.algorithm, dataKey);
        return { wrappedKey: b64(result.result), keyId: result.keyID ?? this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string): Promise<Uint8Array> {
        const client = keyId === this.keyId ? this.client : this.options.clientFor?.(keyId);
        if (!client) throw new EventStoreError(`No Key Vault client for key ${keyId}: pass clientFor`);
        return (await client.unwrapKey(this.algorithm, bytes(wrappedKey))).result;
    }
}

/** `KeyManagementServiceClient` from `@google-cloud/kms` */
export interface GcpKmsLike {
    encrypt(request: { name: string; plaintext: Uint8Array; additionalAuthenticatedData?: Uint8Array }): Promise<[{ ciphertext?: Uint8Array | string | null; name?: string | null }, ...unknown[]]>;
    decrypt(request: { name: string; ciphertext: Uint8Array; additionalAuthenticatedData?: Uint8Array }): Promise<[{ plaintext?: Uint8Array | string | null }, ...unknown[]]>;
}

/**
 * Google Cloud KMS (software, HSM or External Key Manager): data keys are encrypted by a crypto
 * key with the context as additional authenticated data. `keyName` is the crypto key's resource
 * name; Cloud KMS picks the version itself, so rotation needs no re-wrapping.
 */
export class GcpKmsKeyProvider implements IKeyProvider {
    readonly keyId: string;

    constructor(private readonly kms: GcpKmsLike, options: { keyName: string }) {
        this.keyId = options.keyName;
    }

    async wrap(dataKey: Uint8Array, context: string): Promise<{ wrappedKey: string; keyId: string }> {
        const [result] = await this.kms.encrypt({ name: this.keyId, plaintext: dataKey, additionalAuthenticatedData: Buffer.from(context, 'utf8') });
        if (!result.ciphertext) throw new EventStoreError('Cloud KMS returned no ciphertext');
        return { wrappedKey: typeof result.ciphertext === 'string' ? result.ciphertext : b64(result.ciphertext), keyId: this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string, context: string): Promise<Uint8Array> {
        const [result] = await this.kms.decrypt({ name: keyId, ciphertext: bytes(wrappedKey), additionalAuthenticatedData: Buffer.from(context, 'utf8') });
        if (!result.plaintext) throw new EventStoreError('Cloud KMS returned no plaintext');
        return typeof result.plaintext === 'string' ? bytes(result.plaintext) : result.plaintext;
    }
}

/**
 * HashiCorp Vault / OpenBao Transit engine (self-hosted, e.g. in your own data centres): data keys
 * are encrypted by a transit key (type aes256-gcm96) with the context as associated data.
 * Vault rotates transit keys itself; `rotateKeyEncryptionKeys({ all: true })` re-wraps with the newest version.
 */
export class VaultTransitKeyProvider implements IKeyProvider {
    readonly keyId: string;
    private readonly fetch: typeof globalThis.fetch;

    constructor(private readonly options: {
        address: string; // e.g. https://vault.example.com:8200
        token: string | (() => string | Promise<string>); // Use short-lived tokens (AppRole, Kubernetes auth)
        keyName: string;
        mount?: string; // default: 'transit'
        namespace?: string; // Vault Enterprise / HCP namespace
        fetch?: typeof globalThis.fetch;
    }) {
        if (!/^https:\/\//.test(options.address) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(options.address)) {
            throw new EventStoreError('Vault must be reached over HTTPS');
        }
        this.keyId = options.keyName;
        this.fetch = options.fetch ?? globalThis.fetch;
    }

    async wrap(dataKey: Uint8Array, context: string): Promise<{ wrappedKey: string; keyId: string }> {
        const data = await this.call('encrypt', { plaintext: b64(dataKey), associated_data: Buffer.from(context).toString('base64') });
        return { wrappedKey: data.ciphertext, keyId: this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string, context: string): Promise<Uint8Array> {
        const data = await this.call('decrypt', { ciphertext: wrappedKey, associated_data: Buffer.from(context).toString('base64') }, keyId);
        return bytes(data.plaintext);
    }

    private async call(operation: 'encrypt' | 'decrypt', body: object, keyName = this.keyId): Promise<any> {
        const token = typeof this.options.token === 'function' ? await this.options.token() : this.options.token;
        const url = `${this.options.address.replace(/\/$/, '')}/v1/${encodeURIComponent(this.options.mount ?? 'transit')}/${operation}/${encodeURIComponent(keyName)}`;
        const response = await this.fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vault-token': token, ...(this.options.namespace ? { 'x-vault-namespace': this.options.namespace } : {}) },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw new EventStoreError(`Vault transit ${operation} failed with HTTP ${response.status}`);
        return ((await response.json()) as { data: any }).data;
    }
}
