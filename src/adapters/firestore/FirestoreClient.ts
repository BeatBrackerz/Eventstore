/**
 * Minimal subset of the Firestore server SDK used by the Firestore adapters: a `Firestore`
 * instance from `@google-cloud/firestore` (or `firebase-admin`'s `getFirestore()`) satisfies it.
 */
export interface FirestoreLike {
    collection(path: string): FirestoreQueryLike & { doc(id: string): FirestoreDocRefLike };
    runTransaction<T>(work: (tx: FirestoreTransactionLike) => Promise<T>, options?: { maxAttempts?: number }): Promise<T>;
}

export interface FirestoreDocRefLike {
    get(): Promise<{ exists: boolean; data(): any }>;
    create(data: any): Promise<unknown>;
    update(data: any): Promise<unknown>;
    delete(): Promise<unknown>;
}

export interface FirestoreQueryLike {
    where(field: string, op: string, value: unknown): FirestoreQueryLike;
    orderBy(field: string, direction?: 'asc' | 'desc'): FirestoreQueryLike;
    limit(n: number): FirestoreQueryLike;
    get(): Promise<{ docs: Array<{ data(): any; ref: FirestoreDocRefLike }> }>;
}

export interface FirestoreTransactionLike {
    get(ref: FirestoreDocRefLike): Promise<{ exists: boolean; data(): any }>;
    set(ref: FirestoreDocRefLike, data: object): unknown;
    create(ref: FirestoreDocRefLike, data: object): unknown;
}

/**
 * Options of the Firestore adapters
 */
export interface FirestoreAdapterOptions {
    collectionPrefix?: string; // Prefix of the collections (default: 'es_')
}

/**
 * Composite indexes the adapters' queries need (firestore.indexes.json). The emulator does not
 * require them; production does.
 */
export const firestoreIndexes = (prefix = 'es_') => ({
    indexes: [
        { collectionGroup: `${prefix}events`, queryScope: 'COLLECTION', fields: [
            { fieldPath: 'aggregate_type', order: 'ASCENDING' }, { fieldPath: 'aggregate_id', order: 'ASCENDING' }, { fieldPath: 'sequence_number', order: 'ASCENDING' }] },
        { collectionGroup: `${prefix}events`, queryScope: 'COLLECTION', fields: [
            { fieldPath: 'type', order: 'ASCENDING' }, { fieldPath: 'global_position', order: 'DESCENDING' }] },
        { collectionGroup: `${prefix}snapshots`, queryScope: 'COLLECTION', fields: [
            { fieldPath: 'aggregate_type', order: 'ASCENDING' }, { fieldPath: 'aggregate_id', order: 'ASCENDING' }, { fieldPath: 'sequence_number', order: 'DESCENDING' }] },
    ],
});

export const SCAN = 1000;
// Every append contends for the log head: allow more attempts than the SDK's default of 5
export const MAX_ATTEMPTS = 30;

export class Collections {
    readonly events; readonly streams; readonly log; readonly snapshots;

    constructor(readonly db: FirestoreLike, options: FirestoreAdapterOptions) {
        const prefix = options.collectionPrefix ?? 'es_';
        this.events = db.collection(`${prefix}events`);
        this.streams = db.collection(`${prefix}streams`);
        this.log = db.collection(`${prefix}log`).doc('head');
        this.snapshots = db.collection(`${prefix}snapshots`);
    }

    stream(aggregateType: string, aggregateId: string): FirestoreDocRefLike {
        return this.streams.doc(`${encodeURIComponent(aggregateType)}~${encodeURIComponent(aggregateId)}`);
    }

    streamEvents(aggregateType: string, aggregateId: string): FirestoreQueryLike {
        return this.events.where('aggregate_type', '==', aggregateType).where('aggregate_id', '==', aggregateId);
    }
}
