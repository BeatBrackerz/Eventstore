import type {AuditEntry, AuditQuery, IAuditSink} from "../../ports/index.js";

/**
 * Keeps audit entries in memory (tests, development)
 */
export class MemoryAuditSink implements IAuditSink {
    readonly entries: AuditEntry[] = [];

    record(entry: AuditEntry): void {
        this.entries.push(structuredClone(entry));
    }

    async query(filter: AuditQuery): Promise<AuditEntry[]> {
        let start = 0;
        if (filter.after !== undefined) start = this.entries.findIndex((e, i) => e.hash === filter.after || String(i + 1) === filter.after) + 1;
        return this.entries.slice(start).filter(e =>
            (filter.tenant === undefined || e.tenant === filter.tenant)
            && (filter.action === undefined || e.action === filter.action)
            && (filter.from === undefined || e.at >= filter.from)
            && (filter.to === undefined || e.at < filter.to)
            && (!filter.aggregate || !!e.aggregates?.some(a => a.type === filter.aggregate!.type && a.id === filter.aggregate!.id)))
            .slice(0, filter.limit ?? 1000).map(e => structuredClone(e));
    }

    async lastHash(): Promise<string | undefined> {
        return [...this.entries].reverse().find(e => e.hash)?.hash;
    }
}
