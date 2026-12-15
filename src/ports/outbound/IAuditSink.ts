import type {ITransportAware} from "./ITransportAware.js";
/**
 * Entry of the audit trail. Never contains payloads, metadata or snapshot state – only who did
 * what to which aggregate, when, and with which outcome.
 */
export interface AuditEntry {
    at: string; // ISO timestamp
    action:
        | 'event.append' | 'event.read' | 'snapshot.write' | 'snapshot.read' | 'snapshot.delete'
        | 'key.create' | 'key.rewrap' | 'key.shred' | 'integrity.failure' | 'data.export'
        | 'data.erasure' | 'access.denied' | 'config.warning';
    outcome: 'success' | 'failure';
    actor?: string;
    tenant?: string; // Tenant of the call (compliance.tenant)
    aggregates?: Array<{ type: string; id: string }>;
    eventIds?: string[];
    count?: number;
    scope?: string; // Hashed key scope
    keyId?: string;
    detail?: string;
    /** Set by HashChainedAuditSink: hash of the previous entry and of this one */
    prevHash?: string;
    hash?: string;
}

/**
 * Port: Audit Sink (e.g. a SIEM, a log pipeline or an append-only table)
 */
/** Selection of audit entries (`IAuditSink.query`), oldest first */
export interface AuditQuery {
    tenant?: string;
    aggregate?: { type: string; id: string };
    action?: AuditEntry['action'];
    from?: string; // ISO timestamp, inclusive
    to?: string; // ISO timestamp, exclusive
    limit?: number;
    /** Continue after this entry (its `hash`, or its position for sinks without a chain) */
    after?: string;
}

export interface IAuditSink extends ITransportAware {
    record(entry: AuditEntry): void | Promise<void>;
    /** Optional: read entries back (customer access to their audit trail, PSS-04; chain verification) */
    query?(filter: AuditQuery): Promise<AuditEntry[]>;
    /** Optional: hash of the newest stored entry, so a hash chain continues across restarts (OPS-14) */
    lastHash?(): Promise<string | undefined>;
}
