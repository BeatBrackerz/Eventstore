import type {TransportInfo} from "../../ports/index.js";
import {EventStoreError} from "../../domain/index.js";

/**
 * Minimal subset of the MongoDB driver (`mongodb` 6 or newer) used by the MongoDB adapters.
 * A `MongoClient` satisfies it structurally, so the driver is only needed if you use MongoDB.
 */
export interface MongoClientLike {
    options?: { tls?: boolean; srvHost?: string; hosts?: unknown[] };
    db(name?: string): { collection(name: string): MongoCollectionLike };
    startSession(): MongoSessionLike;
}

export interface MongoSessionLike {
    withTransaction<T>(fn: () => Promise<T>, options?: Record<string, unknown>): Promise<T | unknown>;
    endSession(): Promise<void>;
}

export interface MongoCollectionLike {
    findOne(filter: any, options?: any): Promise<any>;
    find(filter: any, options?: any): { toArray(): Promise<any[]> };
    findOneAndUpdate(filter: any, update: any, options?: any): Promise<any>;
    insertMany(docs: any[], options?: any): Promise<unknown>;
    updateOne(filter: any, update: any, options?: any): Promise<{ matchedCount: number }>;
    deleteOne(filter: any, options?: any): Promise<unknown>;
    deleteMany(filter: any, options?: any): Promise<{ deletedCount?: number }>;
    countDocuments(filter: any, options?: any): Promise<number>;
    createIndex(spec: any, options?: any): Promise<unknown>;
}

/**
 * Options shared by the MongoDB adapters
 */
export interface MongoAdapterOptions {
    database?: string; // Database name (default: the client's default database)
    collectionPrefix?: string; // Prefix of the event store's collections (default: 'es_')
}

/**
 * Collections of the event store. Appends and projection commits use multi-document
 * transactions, which need a replica set or sharded cluster (MongoDB Atlas always is one;
 * a single local server can run as a one-node replica set).
 */
export class MongoCollections {
    readonly events: MongoCollectionLike;
    readonly streams: MongoCollectionLike;
    readonly log: MongoCollectionLike;
    readonly snapshots: MongoCollectionLike;
    readonly projections: MongoCollectionLike;
    readonly transport: TransportInfo;
    private readonly db: { collection(name: string): MongoCollectionLike };

    constructor(readonly client: MongoClientLike, options: MongoAdapterOptions = {}) {
        const prefix = options.collectionPrefix ?? 'es_';
        this.db = client.db(options.database);
        this.transport = mongoTransport(client);
        this.events = this.db.collection(`${prefix}events`);
        this.streams = this.db.collection(`${prefix}streams`);
        this.log = this.db.collection(`${prefix}log`);
        this.snapshots = this.db.collection(`${prefix}snapshots`);
        this.projections = this.db.collection(`${prefix}projections`);
    }

    collection(name: string): MongoCollectionLike {
        return this.db.collection(name);
    }

    /** Run `work` in a transaction; the driver retries it on transient errors (write conflicts) */
    async transaction<T>(work: (session: MongoSessionLike) => Promise<T>): Promise<T> {
        const session = this.client.startSession();
        try {
            let result: T | undefined;
            await session.withTransaction(async () => { result = await work(session); }, TRANSACTION_OPTIONS);
            return result as T;
        } finally {
            await session.endSession();
        }
    }
}

const TRANSACTION_OPTIONS = { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } };

/** Create the indexes of the event store's collections (idempotent) */
export async function ensureMongoIndexes(client: MongoClientLike, options: MongoAdapterOptions = {}): Promise<void> {
    const c = new MongoCollections(client, options);
    await c.events.createIndex({ aggregate_type: 1, aggregate_id: 1, sequence_number: 1 }, { unique: true, name: 'stream' });
    await c.events.createIndex({ global_position: 1 }, { unique: true, name: 'position' });
    await c.events.createIndex({ type: 1, global_position: 1 }, { name: 'type' });
    await c.snapshots.createIndex({ aggregate_type: 1, aggregate_id: 1, sequence_number: -1, created_at: -1 }, { name: 'stream' });
    await c.collection(`${options.collectionPrefix ?? 'es_'}keys`).createIndex({ scope: 1, createdAt: -1 }, { name: 'scope' });
}

const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Field and collection names from queries: plain names only, so no `$` operator or dotted path can be injected */
export function mongoName(name: string): string {
    if (!FIELD.test(name)) throw new EventStoreError(`Invalid field or collection name: ${JSON.stringify(name)}`);
    return name;
}

/** A document without MongoDB's `_id` */
export function withoutId<T>(doc: Record<string, unknown> | null): T | null {
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return rest as T;
}

/** The document of a findOneAndUpdate result (driver 6+: the document, older drivers: `{ value }`) */
export function updatedDocument(result: any): any {
    return result && typeof result === 'object' && 'ok' in result && 'value' in result ? result.value : result;
}

/** Transport of a MongoDB client (C5 CRY-04): TLS is on for mongodb+srv URLs (Atlas) or with tls=true */
export function mongoTransport(client: MongoClientLike): TransportInfo {
    const options = client.options;
    if (!options) return { encrypted: 'unknown', description: 'MongoDB' };
    const host = options.srvHost ?? String(options.hosts?.[0] ?? '').replace(/:\d+$/, '');
    return { encrypted: options.tls === true, host: host || undefined, description: 'MongoDB (mongodb)' };
}
