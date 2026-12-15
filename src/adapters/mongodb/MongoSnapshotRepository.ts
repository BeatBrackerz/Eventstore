import type {CreateSnapshotInput, SnapshotRecord} from "../../domain/index.js";
import type {ISnapshotRepository, TransportInfo} from "../../ports/index.js";
import {newSnapshotRecord} from "../shared/records.js";
import {type MongoAdapterOptions, type MongoClientLike, MongoCollections, withoutId} from "./MongoClient.js";

const NEWEST_FIRST = { sequence_number: -1, created_at: -1, id: -1 };

/**
 * Snapshots of the MongoDB adapters (collection es_snapshots)
 */
export class MongoSnapshotRepository implements ISnapshotRepository {
    private readonly c: MongoCollections;

    constructor(client: MongoClientLike, options: MongoAdapterOptions = {}) {
        this.c = new MongoCollections(client, options);
    }

    transport(): TransportInfo {
        return this.c.transport;
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        return (await this.saveSnapshots([snapshot]))[0];
    }

    async saveSnapshots(snapshots: CreateSnapshotInput[]): Promise<SnapshotRecord[]> {
        const createdAt = new Date().toISOString();
        const records = snapshots.map(s => newSnapshotRecord(s, createdAt));
        if (records.length) await this.c.snapshots.insertMany(records.map(r => ({ ...r })));
        return records;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.findOne(aggregateId, aggregateType, undefined);
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return this.findOne(aggregateId, aggregateType, { $lte: sequenceNumber });
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        return this.findOne(aggregateId, aggregateType, { $gt: afterSequence });
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const doomed = await this.c.snapshots.find({ aggregate_type: aggregateType, aggregate_id: aggregateId },
            { projection: { _id: 1 }, sort: NEWEST_FIRST, skip: Math.max(0, keepCount) }).toArray();
        if (doomed.length === 0) return 0;
        const result = await this.c.snapshots.deleteMany({ _id: { $in: doomed.map(d => d._id) } });
        return result.deletedCount ?? doomed.length;
    }

    private async findOne(aggregateId: string, aggregateType: string, sequence: object | undefined): Promise<SnapshotRecord | null> {
        return withoutId(await this.c.snapshots.findOne(
            { aggregate_type: aggregateType, aggregate_id: aggregateId, ...(sequence ? { sequence_number: sequence } : {}) },
            { sort: NEWEST_FIRST }));
    }
}
