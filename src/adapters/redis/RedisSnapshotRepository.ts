import type {CreateSnapshotInput, SnapshotRecord} from "../../domain/index.js";
import type {ISnapshotRepository, TransportInfo} from "../../ports/index.js";
import {newSnapshotRecord} from "../shared/records.js";
import {type RedisCommandClientLike, type RedisEventStoreOptions, redisTransport} from "./RedisClient.js";

/**
 * Snapshots of the Redis adapters: a sorted set per aggregate, scored by sequence number
 */
export class RedisSnapshotRepository implements ISnapshotRepository {
    private readonly prefix: string;

    constructor(private readonly redis: RedisCommandClientLike, options: RedisEventStoreOptions = {}) {
        this.prefix = options.keyPrefix ?? '{es}:';
    }

    transport(): TransportInfo {
        return redisTransport(this.redis);
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        const record = newSnapshotRecord(snapshot, new Date().toISOString());
        // Members sort by time within a sequence number: equal scores are ordered by member
        await this.redis.call('ZADD', this.key(record.aggregate_type, record.aggregate_id), record.sequence_number, `${record.created_at}|${record.id}|${JSON.stringify(record)}`);
        return record;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, '+inf', '-inf');
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, String(sequenceNumber), '-inf');
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, '+inf', `(${afterSequence}`);
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        return Number(await this.redis.call('ZREMRANGEBYRANK', this.key(aggregateType, aggregateId), 0, -(Math.max(0, keepCount) + 1)));
    }

    private async newest(aggregateType: string, aggregateId: string, max: string, min: string): Promise<SnapshotRecord | null> {
        const [member] = await this.redis.call('ZREVRANGEBYSCORE', this.key(aggregateType, aggregateId), max, min, 'LIMIT', 0, 1) as string[];
        return member ? JSON.parse(member.slice(member.indexOf('|', member.indexOf('|') + 1) + 1)) : null;
    }

    private key(aggregateType: string, aggregateId: string): string {
        return `${this.prefix}snap:${encodeURIComponent(aggregateType)}:${encodeURIComponent(aggregateId)}`;
    }
}
