import {EventStoreError} from "../../domain/index.js";
import type {IKeyProvider} from "../../ports/index.js";
import {fromBase64, toBase64} from "../shared/encoding.js";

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
        return { wrappedKey: toBase64(result.result), keyId: result.keyID ?? this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string): Promise<Uint8Array> {
        const client = keyId === this.keyId ? this.client : this.options.clientFor?.(keyId);
        if (!client) throw new EventStoreError(`No Key Vault client for key ${keyId}: pass clientFor`);
        return (await client.unwrapKey(this.algorithm, fromBase64(wrappedKey))).result;
    }
}
