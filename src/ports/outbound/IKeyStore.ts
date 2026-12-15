import type {ITransportAware} from "./ITransportAware.js";
/**
 * A data encryption key, wrapped by a key encryption key
 */
export interface StoredDataKey {
    keyId: string; // Random id, referenced by the encrypted records
    scope: string; // SHA-256 of the key scope (e.g. an aggregate or a data subject): no personal data
    wrappedKey: string; // Base64, opaque to the store
    kekId: string; // Key encryption key it is wrapped with
    createdAt: string; // ISO timestamp
}

/**
 * Port: Key Store (wrapped data encryption keys)
 *
 * Deleting a scope's keys makes every record encrypted with them unreadable for good,
 * in the database and in all of its backups (crypto-shredding).
 */
export interface IKeyStore extends ITransportAware {
    get(keyId: string): Promise<StoredDataKey | null>;
    /** Newest key of a scope */
    findLatest(scope: string): Promise<StoredDataKey | null>;
    create(key: StoredDataKey): Promise<void>;
    /** Store a key wrapped anew (key rotation); keyId and scope stay */
    update(key: StoredDataKey): Promise<void>;
    /** Delete every key of a scope; resolves to the number deleted */
    deleteScope(scope: string): Promise<number>;
    /** Keys ordered by keyId, after `afterKeyId` (for re-wrapping all keys) */
    list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]>;
}
