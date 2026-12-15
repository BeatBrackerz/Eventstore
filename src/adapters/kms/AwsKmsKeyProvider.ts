import {EventStoreError} from "../../domain/index.js";
import type {IKeyProvider} from "../../ports/index.js";
import {fromBase64, toBase64} from "../shared/encoding.js";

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
        return { wrappedKey: toBase64(result.CiphertextBlob), keyId: this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string, context: string): Promise<Uint8Array> {
        const result = await this.kms.decrypt({ KeyId: keyId, CiphertextBlob: fromBase64(wrappedKey), EncryptionContext: { 'es-context': context } });
        if (!result.Plaintext) throw new EventStoreError('AWS KMS returned no plaintext');
        return result.Plaintext;
    }
}
