import {EventStoreError} from "../../domain/index.js";
import type {IKeyStore, StoredDataKey, TransportInfo} from "../../ports/index.js";
import {type CouchDbLike, couchDbTransport} from "./CouchDbClient.js";

/**
 * Wrapped data keys as documents `k:<keyId>`. Deleting uses CouchDB deletion stubs; run
 * compaction (and purge, `_purge`) so destroyed keys also leave the database files.
 */
export class CouchDbKeyStore implements IKeyStore {
    constructor(private readonly db: CouchDbLike) {}

    transport(): TransportInfo {
        return couchDbTransport(this.db);
    }

    async get(keyId: string): Promise<StoredDataKey | null> {
        const { rows } = await this.db.list({ startkey: `k:${keyId}`, endkey: `k:${keyId}`, include_docs: true });
        return rows[0]?.doc ? toKey(rows[0].doc) : null;
    }

    async findLatest(scope: string): Promise<StoredDataKey | null> {
        const docs = await this.byScope(scope);
        return docs.map(toKey).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.keyId.localeCompare(a.keyId))[0] ?? null;
    }

    async create(key: StoredDataKey): Promise<void> {
        const [result] = await this.db.bulk({ docs: [{ _id: `k:${key.keyId}`, kind: 'key', ...key }] });
        if (result?.error) throw new EventStoreError(`Failed to store data key: ${result.error}`);
    }

    async update(key: StoredDataKey): Promise<void> {
        const doc = (await this.db.list({ startkey: `k:${key.keyId}`, endkey: `k:${key.keyId}`, include_docs: true })).rows[0]?.doc;
        if (!doc) return;
        const [result] = await this.db.bulk({ docs: [{ ...doc, wrappedKey: key.wrappedKey, kekId: key.kekId }] });
        if (result?.error) throw new EventStoreError(`Failed to update data key: ${result.error}`);
    }

    async deleteScope(scope: string): Promise<number> {
        const docs = await this.byScope(scope);
        if (docs.length) await this.db.bulk({ docs: docs.map(d => ({ _id: d._id, _rev: d._rev, _deleted: true })) });
        return docs.length;
    }

    async list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]> {
        const { rows } = await this.db.list({ startkey: afterKeyId ? `k:${afterKeyId}\u0000` : 'k:', endkey: 'k:\ufff0', include_docs: true, limit });
        return rows.map(r => toKey(r.doc));
    }

    private async byScope(scope: string): Promise<any[]> {
        return (await this.db.find({ selector: { kind: 'key', scope }, limit: 10_000 })).docs;
    }
}

function toKey(doc: any): StoredDataKey {
    return { keyId: doc.keyId, scope: doc.scope, wrappedKey: doc.wrappedKey, kekId: doc.kekId, createdAt: doc.createdAt };
}
