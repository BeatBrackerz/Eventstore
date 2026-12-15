import {EventStoreError} from "../../domain/index.js";
import type {IKeyProvider} from "../../ports/index.js";
import {fromBase64, toBase64} from "../shared/encoding.js";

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
        return { wrappedKey: typeof result.ciphertext === 'string' ? result.ciphertext : toBase64(result.ciphertext), keyId: this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string, context: string): Promise<Uint8Array> {
        const [result] = await this.kms.decrypt({ name: keyId, ciphertext: fromBase64(wrappedKey), additionalAuthenticatedData: Buffer.from(context, 'utf8') });
        if (!result.plaintext) throw new EventStoreError('Cloud KMS returned no plaintext');
        return typeof result.plaintext === 'string' ? fromBase64(result.plaintext) : result.plaintext;
    }
}
