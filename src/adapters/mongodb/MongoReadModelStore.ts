import {
    DEFAULT_QUERY_LIMIT,
    EventStoreError,
    filterConditions,
    keyColumns,
    type ReadModelChange,
    type ReadModelCollection,
    type ReadModelPage,
    type ReadModelQuery,
    type ReadModelRow,
    START_POSITION,
} from "../../domain/index.js";
import type {IReadModelStore, ProjectionCheckpoint, ProjectionCommit, TransportInfo} from "../../ports/index.js";
import {type MongoAdapterOptions, type MongoClientLike, MongoCollections, mongoName, type MongoSessionLike, withoutId} from "./MongoClient.js";

/**
 * Read models in MongoDB collections: one document per row, matched by the collection's key fields
 * (the store creates a unique index on them). A batch of changes is written in one transaction
 * together with the projection's checkpoint (collection es_projections).
 * Search (`query.search`) matches every word against `collection.search.fields` (case-insensitive).
 */
export class MongoReadModelStore implements IReadModelStore {
    private readonly c: MongoCollections;
    private readonly prefix: string;

    constructor(client: MongoClientLike, options: MongoAdapterOptions = {}) {
        this.c = new MongoCollections(client, options);
        this.prefix = options.collectionPrefix ?? 'es_';
    }

    transport(): TransportInfo {
        return this.c.transport;
    }

    async getCheckpoint(projection: string): Promise<ProjectionCheckpoint | null> {
        return toCheckpoint(await this.c.projections.findOne({ _id: projection }));
    }

    async commit(commit: ProjectionCommit): Promise<boolean> {
        return this.c.transaction(async session => {
            // Moving the checkpoint first makes concurrent commits of the same batch conflict
            const moved = await this.c.projections.updateOne(
                { _id: commit.projection, version: commit.version, transaction_id: commit.expected.transactionId, position: commit.expected.globalPosition },
                { $set: { transaction_id: commit.next.transactionId, position: commit.next.globalPosition, updated_at: new Date() } },
                { session });
            if (moved.matchedCount === 0) return false;
            for (const change of commit.changes) await this.apply(session, change);
            return true;
        });
    }

    async reset(projection: string, version: number, collections: readonly ReadModelCollection[], force = false): Promise<boolean> {
        for (const collection of collections) {
            await this.collection(collection.name).createIndex(Object.fromEntries(keyColumns(collection).map(k => [mongoName(k), 1])), { unique: true });
        }
        // A placeholder (version -1) tells a checkpoint created just now apart from one stored before
        await this.c.projections.updateOne({ _id: projection },
            { $setOnInsert: { version: -1, transaction_id: START_POSITION.transactionId, position: START_POSITION.globalPosition } }, { upsert: true });

        return this.c.transaction(async session => {
            const current = toCheckpoint(await this.c.projections.findOne({ _id: projection }, { session }));
            if (current && current.version > version) return false;
            if (current && current.version === version && !force) return true;
            for (const collection of collections) await this.collection(collection.name).deleteMany({}, { session });
            await this.c.projections.updateOne({ _id: projection },
                { $set: { version, transaction_id: START_POSITION.transactionId, position: START_POSITION.globalPosition, updated_at: new Date() } }, { session });
            return true;
        });
    }

    async get<T = ReadModelRow>(collection: ReadModelCollection, key: ReadModelRow): Promise<T | null> {
        return withoutId<T>(await this.collection(collection.name).findOne(keyFilter(key)));
    }

    async find<T = ReadModelRow>(collection: ReadModelCollection, query: ReadModelQuery): Promise<ReadModelPage<T>> {
        const and: object[] = [];
        for (const [field, filter] of Object.entries(query.filter ?? {})) {
            const name = mongoName(field);
            for (const [operator, value] of filterConditions(field, filter)) {
                if (operator === 'eq') and.push({ [name]: value === null ? null : { $eq: value } });
                else if (operator === 'neq') and.push({ [name]: { $ne: value } });
                else and.push({ [name]: { [`$${operator}`]: value } });
            }
        }
        if (query.search) {
            const fields = collection.search?.fields;
            if (!fields?.length) throw new EventStoreError(`Collection ${collection.name} has no search fields (search.fields)`);
            for (const term of query.search.split(/\s+/).filter(Boolean)) {
                const pattern = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                and.push({ $or: fields.map(f => ({ [mongoName(f)]: { $regex: pattern, $options: 'i' } })) });
            }
        }

        const filter = and.length ? { $and: and } : {};
        const sort = query.sort?.length
            ? Object.fromEntries(query.sort.map(({ field, order }) => [mongoName(field), order === 'desc' ? -1 : 1]))
            : Object.fromEntries(keyColumns(collection).map(k => [k, 1]));
        const target = this.collection(collection.name);
        const items = await target.find(filter, {
            projection: { _id: 0 }, sort, skip: Math.max(0, query.offset ?? 0), limit: Math.max(0, query.limit ?? DEFAULT_QUERY_LIMIT),
        }).toArray() as T[];
        return query.count ? { items, total: await target.countDocuments(filter) } : { items };
    }

    private async apply(session: MongoSessionLike, change: ReadModelChange): Promise<void> {
        const target = this.collection(change.collection);
        // Plain equality, so that upserts copy the key into new documents; keys are primitive values
        const filter = Object.fromEntries(Object.entries(keyFilter(change.key)).map(([name, condition]) => [name, primitive((condition as { $eq: unknown }).$eq)]));
        if (change.op === 'delete') await target.deleteOne(filter, { session });
        else if (change.op === 'upsert') await target.updateOne(filter, { $set: fields(change.row) }, { upsert: true, session });
        else await target.updateOne(filter, { $inc: fields(change.values) }, { upsert: true, session });
    }

    private collection(name: string) {
        if (['events', 'streams', 'log', 'snapshots', 'projections', 'keys'].some(c => name === `${this.prefix}${c}`)) throw new EventStoreError(`${name} is not a read model collection`);
        return this.c.collection(mongoName(name));
    }
}

function keyFilter(key: ReadModelRow): Record<string, unknown> {
    const filter: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(key)) filter[mongoName(name)] = { $eq: value };
    if (Object.keys(filter).length === 0) throw new EventStoreError('A read model key needs at least one field');
    return filter;
}

function primitive(value: unknown): unknown {
    if (value === null || typeof value === 'object') throw new EventStoreError('Read model key values must be strings, numbers or booleans');
    return value;
}

function fields(row: ReadModelRow): ReadModelRow {
    for (const name of Object.keys(row)) mongoName(name);
    return row;
}

function toCheckpoint(doc: any): ProjectionCheckpoint | null {
    if (!doc || Number(doc.version) < 0) return null;
    return { version: Number(doc.version), position: { transactionId: String(doc.transaction_id), globalPosition: Number(doc.position) } };
}
