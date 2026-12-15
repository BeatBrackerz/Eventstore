import type {ITransportAware} from "./ITransportAware.js";
/**
 * Port: Key Provider (key encryption keys, KEK)
 *
 * Wraps and unwraps data encryption keys with a master key that never leaves the key management
 * system (KMS/HSM). `context` binds a wrapped key to its use (additional authenticated data /
 * encryption context where the KMS supports it): unwrapping with another context fails.
 */
export interface IKeyProvider extends ITransportAware {
    /**
     * Where the key encryption key lives: 'kms' (default) – a KMS/HSM it never leaves; 'local' – this
     * process' memory (development and tests only; the C5 mode refuses it unless explicitly allowed)
     */
    readonly kind?: 'kms' | 'local';
    /** Id of the key encryption key new data keys are wrapped with */
    readonly keyId: string;
    wrap(dataKey: Uint8Array, context: string): Promise<{ wrappedKey: string; keyId: string }>;
    unwrap(wrappedKey: string, keyId: string, context: string): Promise<Uint8Array>;
}
