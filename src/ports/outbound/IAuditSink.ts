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
export interface IAuditSink extends ITransportAware {
    record(entry: AuditEntry): void | Promise<void>;
}
