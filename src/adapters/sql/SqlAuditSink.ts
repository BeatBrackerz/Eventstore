import type {AuditEntry, AuditQuery, IAuditSink, TransportInfo} from "../../ports/index.js";
import {parseJson} from "../shared/records.js";
import {limitClause, type SqlExecutor} from "./SqlClient.js";

/**
 * Audit trail in the table es_audit (PostgreSQL, MySQL/MariaDB, SQLite, SQL Server; see sqlSchema).
 * Append-only: grant only INSERT and SELECT (sqlRoles does). Wrap it in HashChainedAuditSink for a
 * tamper-evident chain; the chain continues across restarts from the newest stored entry.
 */
export class SqlAuditSink implements IAuditSink {
    constructor(private readonly db: SqlExecutor) {}

    transport(): TransportInfo {
        return this.db.transport ?? { encrypted: 'unknown', description: `SQL (${this.db.dialect})` };
    }

    async record(entry: AuditEntry): Promise<void> {
        await this.db.query('INSERT INTO es_audit (at, action, outcome, tenant, aggregates, hash, entry) VALUES (?, ?, ?, ?, ?, ?, ?)', [
            new Date(entry.at), entry.action, entry.outcome, entry.tenant ?? null, aggregateMarkers(entry), entry.hash ?? null, JSON.stringify(entry),
        ]);
    }

    async query(filter: AuditQuery): Promise<AuditEntry[]> {
        const where: string[] = [], params: unknown[] = [];
        if (filter.tenant !== undefined) { where.push('tenant = ?'); params.push(filter.tenant); }
        if (filter.action !== undefined) { where.push('action = ?'); params.push(filter.action); }
        if (filter.from !== undefined) { where.push('at >= ?'); params.push(new Date(filter.from)); }
        if (filter.to !== undefined) { where.push('at < ?'); params.push(new Date(filter.to)); }
        if (filter.aggregate) {
            where.push("aggregates LIKE ? ESCAPE '!'");
            // Delimited by |, so that `a1` does not match `a1x`
            params.push(`%|${marker(filter.aggregate).replace(/[!%_[]/g, c => `!${c}`)}|%`);
        }
        if (filter.after !== undefined) {
            where.push('seq > (SELECT MAX(seq) FROM es_audit WHERE hash = ? OR CAST(seq AS CHAR(20)) = ?)');
            params.push(filter.after, filter.after);
        }
        const rows = await this.db.query<{ entry: unknown }>(
            `SELECT entry FROM es_audit${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY seq${limitClause(this.db.dialect, filter.limit ?? 1000)}`, params);
        // The stored entry as written: its hash covers exactly these fields
        return rows.map(row => parseJson<AuditEntry>(row.entry));
    }

    async lastHash(): Promise<string | undefined> {
        const rows = await this.db.query<{ hash: unknown }>(`SELECT hash FROM es_audit WHERE hash IS NOT NULL ORDER BY seq DESC${limitClause(this.db.dialect, 1)}`);
        return rows[0]?.hash ? String(rows[0].hash) : undefined;
    }
}

/** `|type:id|` per aggregate (URI-encoded), so one LIKE finds entries naming an aggregate */
function aggregateMarkers(entry: AuditEntry): string | null {
    return entry.aggregates?.length ? `|${entry.aggregates.map(marker).join('|')}|` : null;
}

function marker(aggregate: { type: string; id: string }): string {
    return `${encodeURIComponent(aggregate.type)}:${encodeURIComponent(aggregate.id)}`;
}
