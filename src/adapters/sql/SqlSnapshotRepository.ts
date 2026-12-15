import type {CreateSnapshotInput, SnapshotRecord} from "../../domain/index.js";
import type {ISnapshotRepository, TransportInfo} from "../../ports/index.js";
import {newSnapshotRecord} from "../shared/records.js";
import {limitClause, type SqlExecutor} from "./SqlClient.js";
import {toSnapshot} from "./SqlEventRepository.js";

const COLUMNS = 'id, aggregate_id, aggregate_type, sequence_number, state, version, created_at';

/**
 * Snapshots of the SQL adapters (table es_snapshots)
 */
export class SqlSnapshotRepository implements ISnapshotRepository {
    constructor(private readonly db: SqlExecutor) {}

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        return (await this.saveSnapshots([snapshot]))[0];
    }

    transport(): TransportInfo {
        return this.db.transport ?? { encrypted: 'unknown', description: `SQL (${this.db.dialect})` };
    }

    async saveSnapshots(snapshots: CreateSnapshotInput[]): Promise<SnapshotRecord[]> {
        const createdAt = new Date().toISOString();
        const records = snapshots.map(s => newSnapshotRecord(s, createdAt));
        if (records.length === 0) return records;
        await this.db.query(
            `INSERT INTO es_snapshots (${COLUMNS}) VALUES ${records.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
            records.flatMap(r => [r.id, r.aggregate_id, r.aggregate_type, r.sequence_number, JSON.stringify(r.state), r.version, new Date(r.created_at)]));
        return records;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.findOne('', [aggregateType, aggregateId]);
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return this.findOne(' AND sequence_number <= ?', [aggregateType, aggregateId, sequenceNumber]);
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        return this.findOne(' AND sequence_number > ?', [aggregateType, aggregateId, afterSequence]);
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const rows = await this.db.query<{ id: string }>(
            `SELECT id FROM es_snapshots WHERE aggregate_type = ? AND aggregate_id = ?
             ORDER BY sequence_number DESC, created_at DESC, id DESC${limitClause(this.db.dialect, 1_000_000_000, Math.max(0, keepCount))}`,
            [aggregateType, aggregateId]);
        for (let i = 0; i < rows.length; i += 500) {
            const ids = rows.slice(i, i + 500).map(r => r.id);
            await this.db.query(`DELETE FROM es_snapshots WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
        }
        return rows.length;
    }

    private async findOne(condition: string, params: unknown[]): Promise<SnapshotRecord | null> {
        const rows = await this.db.query(
            `SELECT ${COLUMNS} FROM es_snapshots WHERE aggregate_type = ? AND aggregate_id = ?${condition}
             ORDER BY sequence_number DESC, created_at DESC, id DESC${limitClause(this.db.dialect, 1)}`, params);
        return rows[0] ? toSnapshot(rows[0]) : null;
    }
}
