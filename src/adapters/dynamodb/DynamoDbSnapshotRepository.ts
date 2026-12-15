import type {CreateSnapshotInput, SnapshotRecord} from "../../domain/index.js";
import type {ISnapshotRepository} from "../../ports/index.js";
import {newSnapshotRecord, pad} from "../shared/records.js";
import {type DynamoDbAdapterOptions, type DynamoDbDocumentLike, queryAll, snapshotKey, streamKey, toRecord} from "./DynamoDbClient.js";

/**
 * Snapshots of the DynamoDB adapters (items in the aggregate's partition)
 */
export class DynamoDbSnapshotRepository implements ISnapshotRepository {
    private readonly table: string;

    constructor(private readonly db: DynamoDbDocumentLike, options: DynamoDbAdapterOptions) {
        this.table = options.tableName;
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        const record = newSnapshotRecord(snapshot, new Date().toISOString());
        await this.db.put({ TableName: this.table, Item: { ...record, pk: streamKey(record.aggregate_type, record.aggregate_id), sk: snapshotKey(record) } });
        return record;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, 'n#￿');
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return sequenceNumber < 0 ? null : this.newest(aggregateType, aggregateId, `n#${pad(sequenceNumber)}#￿`);
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        const latest = await this.findLatestSnapshot(aggregateId, aggregateType);
        return latest && latest.sequence_number > afterSequence ? latest : null;
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const items = await queryAll(this.db, this.table, {
            KeyConditionExpression: 'pk = :pk AND begins_with(sk, :n)',
            ExpressionAttributeValues: { ':pk': streamKey(aggregateType, aggregateId), ':n': 'n#' },
            ScanIndexForward: false,
        });
        const doomed = items.slice(Math.max(0, keepCount));
        for (const item of doomed) await this.db.delete({ TableName: this.table, Key: { pk: item.pk, sk: item.sk } });
        return doomed.length;
    }

    private async newest(aggregateType: string, aggregateId: string, below: string): Promise<SnapshotRecord | null> {
        const [item] = await queryAll(this.db, this.table, {
            KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
            ExpressionAttributeValues: { ':pk': streamKey(aggregateType, aggregateId), ':from': 'n#', ':to': below },
            ScanIndexForward: false,
        }, 1);
        return item ? toRecord<SnapshotRecord>(item) : null;
    }
}
