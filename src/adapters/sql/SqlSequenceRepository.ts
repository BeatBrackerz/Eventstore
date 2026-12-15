import type {ISequenceRepository, TransportInfo} from "../../ports/index.js";
import {lockClause, type SqlExecutor} from "./SqlClient.js";

/**
 * Sequence numbers of the SQL adapters. Only used by the EventStore when appends cannot allocate
 * them themselves; SqlEventRepository.appendEvents does.
 */
export class SqlSequenceRepository implements ISequenceRepository {
    constructor(private readonly db: SqlExecutor) {}

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        const rows = await this.db.query<{ last_sequence: unknown }>(
            'SELECT last_sequence FROM es_streams WHERE aggregate_type = ? AND aggregate_id = ?', [aggregateType, aggregateId]);
        return rows[0] ? Number(rows[0].last_sequence) : 0;
    }

    transport(): TransportInfo {
        return this.db.transport ?? { encrypted: 'unknown', description: `SQL (${this.db.dialect})` };
    }

    /** Reserve `count` numbers (under the log lock, like appends) and return the first */
    async getNextSequence(aggregateId: string, aggregateType: string, count = 1): Promise<number> {
        return this.db.transaction(async tx => {
            const lock = lockClause(tx.dialect);
            await tx.query(`SELECT head FROM es_log${lock.table} WHERE id = 1${lock.suffix}`);
            const rows = await tx.query<{ last_sequence: unknown }>(
                'SELECT last_sequence FROM es_streams WHERE aggregate_type = ? AND aggregate_id = ?', [aggregateType, aggregateId]);
            const current = rows[0] ? Number(rows[0].last_sequence) : 0;
            await tx.query(rows[0]
                ? 'UPDATE es_streams SET last_sequence = ? WHERE aggregate_type = ? AND aggregate_id = ?'
                : 'INSERT INTO es_streams (last_sequence, aggregate_type, aggregate_id) VALUES (?, ?, ?)', [current + count, aggregateType, aggregateId]);
            return current + 1;
        });
    }
}
