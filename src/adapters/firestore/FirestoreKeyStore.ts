import type {IKeyStore, StoredDataKey} from "../../ports/index.js";
import type {FirestoreAdapterOptions, FirestoreLike, FirestoreQueryLike} from "./FirestoreEventRepository.js";

/**
 * Wrapped data keys in the collection es_keys (document id: key id). Composite index:
 * scope ascending, createdAt descending.
 */
export class FirestoreKeyStore implements IKeyStore {
    private readonly keys;

    constructor(db: FirestoreLike, options: FirestoreAdapterOptions = {}) {
        this.keys = db.collection(`${options.collectionPrefix ?? 'es_'}keys`);
    }

    async get(keyId: string): Promise<StoredDataKey | null> {
        const doc = await this.keys.doc(keyId).get();
        return doc.exists ? doc.data() : null;
    }

    async findLatest(scope: string): Promise<StoredDataKey | null> {
        const docs = (await this.keys.where('scope', '==', scope).orderBy('createdAt', 'desc').limit(1).get()).docs;
        return docs[0]?.data() ?? null;
    }

    async create(key: StoredDataKey): Promise<void> {
        await this.keys.doc(key.keyId).create({ ...key });
    }

    async update(key: StoredDataKey): Promise<void> {
        await this.keys.doc(key.keyId).update({ wrappedKey: key.wrappedKey, kekId: key.kekId });
    }

    async deleteScope(scope: string): Promise<number> {
        const docs = (await this.keys.where('scope', '==', scope).get()).docs;
        for (const doc of docs) await doc.ref.delete();
        return docs.length;
    }

    async list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]> {
        let query: FirestoreQueryLike = this.keys.orderBy('keyId');
        if (afterKeyId) query = query.where('keyId', '>', afterKeyId);
        return (await query.limit(limit).get()).docs.map(d => d.data());
    }
}
