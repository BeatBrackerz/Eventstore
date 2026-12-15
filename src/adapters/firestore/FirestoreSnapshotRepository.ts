import type {CreateSnapshotInput, SnapshotRecord} from "../../domain/index.js";
import type {ISnapshotRepository} from "../../ports/index.js";
import {newSnapshotRecord, snapshotsNewestFirst} from "../shared/records.js";
import {Collections, type FirestoreAdapterOptions, type FirestoreLike, type FirestoreQueryLike} from "./FirestoreClient.js";

/**
 * Snapshots of the Firestore adapters (collection es_snapshots)
 */
export class FirestoreSnapshotRepository implements ISnapshotRepository {
    private readonly c: Collections;

    constructor(db: FirestoreLike, options: FirestoreAdapterOptions = {}) {
        this.c = new Collections(db, options);
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        const record = newSnapshotRecord(snapshot, new Date().toISOString());
        await this.c.db.runTransaction(async tx => { tx.create(this.c.snapshots.doc(record.id), { ...record }); });
        return record;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId);
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, ['<=', sequenceNumber]);
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, ['>', afterSequence]);
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const docs = (await this.query(aggregateType, aggregateId).get()).docs;
        const ordered = snapshotsNewestFirst(docs.map(d => d.data()));
        const doomed = new Set(ordered.slice(Math.max(0, keepCount)).map(s => s.id));
        const refs = docs.filter(d => doomed.has(d.data().id)).map(d => d.ref);
        for (const ref of refs) await ref.delete();
        return refs.length;
    }

    private async newest(aggregateType: string, aggregateId: string, condition?: [string, number]): Promise<SnapshotRecord | null> {
        let query = this.query(aggregateType, aggregateId);
        if (condition) query = query.where('sequence_number', condition[0], condition[1]);
        // A few candidates with the highest sequence number, ordered by time here (no extra index needed)
        const docs = (await query.orderBy('sequence_number', 'desc').limit(20).get()).docs.map(d => d.data() as SnapshotRecord);
        return snapshotsNewestFirst(docs)[0] ?? null;
    }

    private query(aggregateType: string, aggregateId: string): FirestoreQueryLike {
        return this.c.snapshots.where('aggregate_type', '==', aggregateType).where('aggregate_id', '==', aggregateId);
    }
}
