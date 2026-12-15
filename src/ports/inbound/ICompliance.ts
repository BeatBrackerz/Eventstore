import type {EventRecord} from "../../domain/index.js";

/** Result of {@link ICompliance.verifyAggregate} */
export interface VerificationResult {
    events: number;
    shredded: number; // Events whose key was destroyed
    snapshots: number;
    failures: Array<{ kind: 'event' | 'snapshot'; id: string; detail: string }>;
}

/** What `shred` destroys: an aggregate's key scope, or any scope the configured keyScope returns */
export type ShredTarget = { aggregateType: string; aggregateId: string; metadata?: Record<string, any> } | { scope: string };

/** What `erase` did, as evidence of erasure (PI-03); also written to the audit trail as `data.erasure` */
export interface ErasureProof {
    at: string;
    scope: string; // Hashed key scope
    keysDestroyed: number;
    snapshotsDeleted: number;
    /** Per projection: how its read models were cleaned ('handler': onShred, 'default': rows keyed by the aggregate id, 'none': nothing to do) */
    readModels: Array<{ projection: string; handled: 'handler' | 'default' | 'none'; changes: number }>;
    cachesCleared: boolean;
}

/**
 * Inbound port: Compliance operations (`eventStore.compliance`, BSI C5 mode)
 */
export interface ICompliance {
    /** Erase data by destroying its keys (crypto-shredding); resolves to the number of keys destroyed */
    shred(target: ShredTarget): Promise<number>;
    /** Like `shred`, and returns the evidence of erasure across keys, snapshots, caches and read models */
    erase(target: ShredTarget): Promise<ErasureProof>;
    /**
     * Start a new data key for a scope immediately (suspected compromise of a data key, CRY-13): new
     * records use it, existing ones stay readable with their key. To also make the old records'
     * key worthless, `erase` the scope and write the data again.
     */
    rotateDataKey(target: ShredTarget, reason: string): Promise<string>;
    /** Re-wrap data keys with the key provider's current KEK */
    rotateKeyEncryptionKeys(options?: { all?: boolean }): Promise<number>;
    /** Decrypt and verify every event and snapshot of an aggregate */
    verifyAggregate(aggregateId: string, aggregateType: string): Promise<VerificationResult>;
    /** All events of an aggregate, decrypted, in a portable JSON structure */
    exportAggregate(aggregateId: string, aggregateType: string): Promise<{ aggregateType: string; aggregateId: string; exportedAt: string; events: EventRecord[] }>;
    /** Hashed form of a scope, as stored in the key store and the audit trail */
    hashScope(scope: string): string;
}
