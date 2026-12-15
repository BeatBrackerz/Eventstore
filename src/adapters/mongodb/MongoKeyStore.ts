import type {IKeyStore, StoredDataKey, TransportInfo} from "../../ports/index.js";
import {type MongoAdapterOptions, type MongoClientLike, MongoCollections, mongoTransport} from "./MongoClient.js";

/**
 * Wrapped data keys in the collection es_keys (index: see ensureMongoIndexes)
 */
export class MongoKeyStore implements IKeyStore {
    private readonly keys;
    private readonly client: MongoClientLike;

    constructor(client: MongoClientLike, options: MongoAdapterOptions = {}) {
        this.client = client;
        this.keys = new MongoCollections(client, options).collection(`${options.collectionPrefix ?? 'es_'}keys`);
    }

    transport(): TransportInfo {
        return mongoTransport(this.client);
    }

    async get(keyId: string): Promise<StoredDataKey | null> {
        return toKey(await this.keys.findOne({ _id: keyId }));
    }

    async findLatest(scope: string): Promise<StoredDataKey | null> {
        return toKey(await this.keys.findOne({ scope }, { sort: { createdAt: -1, _id: -1 } }));
    }

    async create(key: StoredDataKey): Promise<void> {
        const { keyId, ...rest } = key;
        await this.keys.insertMany([{ _id: keyId, ...rest }]);
    }

    async update(key: StoredDataKey): Promise<void> {
        await this.keys.updateOne({ _id: key.keyId }, { $set: { wrappedKey: key.wrappedKey, kekId: key.kekId } });
    }

    async deleteScope(scope: string): Promise<number> {
        return (await this.keys.deleteMany({ scope })).deletedCount ?? 0;
    }

    async list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]> {
        const docs = await this.keys.find(afterKeyId ? { _id: { $gt: afterKeyId } } : {}, { sort: { _id: 1 }, limit }).toArray();
        return docs.map(d => toKey(d)!);
    }
}

function toKey(doc: any): StoredDataKey | null {
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return { keyId: _id, ...rest };
}
