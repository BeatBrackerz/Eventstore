import {type CreateSnapshotInput, EventStoreError, type SnapshotRecord} from "../../domain/index.js";
import type {ISnapshotRepository, TransportInfo} from "../../ports/index.js";
import {newSnapshotRecord, pad, snapshotsNewestFirst} from "../shared/records.js";
import {type CouchDbLike, snapshotPrefix, couchDbTransport} from "./CouchDbClient.js";

/**
 * Snapshots of the CouchDB adapters: one document per snapshot, keyed by aggregate and sequence number
 */
export class CouchDbSnapshotRepository implements ISnapshotRepository {
    constructor(private readonly db: CouchDbLike) {}

    transport(): TransportInfo {
        return couchDbTransport(this.db);
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        return (await this.saveSnapshots([snapshot]))[0];
    }

    async saveSnapshots(snapshots: CreateSnapshotInput[]): Promise<SnapshotRecord[]> {
        const createdAt = new Date().toISOString();
        const records = snapshots.map(s => newSnapshotRecord(s, createdAt));
        if (records.length === 0) return records;
        const results = await this.db.bulk({
            docs: records.map(r => ({ _id: `${snapshotPrefix(r.aggregate_type, r.aggregate_id)}${pad(r.sequence_number)}:${r.created_at}:${r.id}`, kind: 'snapshot', snapshot: r })),
        });
        const failed = results.find(r => r.error);
        if (failed) throw new EventStoreError(`Failed to save snapshot: ${failed.error}`, failed);
        return records;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return (await this.list(aggregateType, aggregateId, `${snapshotPrefix(aggregateType, aggregateId)}￰`, 1))[0]?.snapshot ?? null;
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        if (sequenceNumber < 0) return null;
        return (await this.list(aggregateType, aggregateId, `${snapshotPrefix(aggregateType, aggregateId)}${pad(sequenceNumber)}:￰`, 1))[0]?.snapshot ?? null;
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        const latest = await this.findLatestSnapshot(aggregateId, aggregateType);
        return latest && latest.sequence_number > afterSequence ? latest : null;
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const all = await this.list(aggregateType, aggregateId, `${snapshotPrefix(aggregateType, aggregateId)}￰`);
        const ordered = snapshotsNewestFirst(all.map(d => d.snapshot));
        const doomed = new Set(ordered.slice(Math.max(0, keepCount)).map(s => s.id));
        const docs = all.filter(d => doomed.has(d.snapshot.id)).map(d => ({ _id: d._id, _rev: d._rev, _deleted: true }));
        if (docs.length) await this.db.bulk({ docs });
        return docs.length;
    }

    private async list(aggregateType: string, aggregateId: string, startkey: string, limit?: number): Promise<Array<{ _id: string; _rev: string; snapshot: SnapshotRecord }>> {
        const { rows } = await this.db.list({ startkey, endkey: snapshotPrefix(aggregateType, aggregateId), descending: true, include_docs: true, ...(limit ? { limit } : {}) });
        return rows.map(r => r.doc);
    }
}
