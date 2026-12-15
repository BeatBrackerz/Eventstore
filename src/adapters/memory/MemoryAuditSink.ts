import type {AuditEntry, IAuditSink} from "../../ports/index.js";

/**
 * Keeps audit entries in memory (tests, development)
 */
export class MemoryAuditSink implements IAuditSink {
    readonly entries: AuditEntry[] = [];

    record(entry: AuditEntry): void {
        this.entries.push(structuredClone(entry));
    }
}
