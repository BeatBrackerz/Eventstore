import type {AuditEntry, IAuditSink} from "../../ports/index.js";

/**
 * Writes each audit entry as one JSON line (stdout by default), the format log shippers and SIEMs
 * (Splunk, Elastic, Sentinel, Loki, ...) ingest directly
 */
export class JsonLinesAuditSink implements IAuditSink {
    constructor(private readonly write: (line: string) => void = line => { process.stdout.write(line); }) {}

    record(entry: AuditEntry): void {
        this.write(`${JSON.stringify({ type: 'eventstore.audit', ...entry })}\n`);
    }
}
