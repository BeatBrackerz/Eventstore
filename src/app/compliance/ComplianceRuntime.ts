import {
    type CreateEventInput,
    type CreateSnapshotInput,
    type DataClassification,
    type EventRecord,
    EventStoreError,
    IntegrityError,
    type KeyScopeSource,
    type SnapshotRecord,
} from "../../domain/index.js";
import type {
    AuditEntry,
    IAuditSink,
    ICacheService,
    IEventPublisher,
    IEventRepository,
    IKeyProvider,
    IKeyStore,
    ISnapshotRepository,
    ITransportAware,
} from "../../ports/index.js";
import {fromUtf8, open, seal, sha256Hex, utf8} from "./crypto.js";
import {consoleLogger, type Logging, logError} from "../logging.js";
import {type Envelope, isEnvelope, KeyManager, requireConfig} from "./KeyManager.js";
import {EncryptedEventRepository} from "./EncryptedEventRepository.js";
import {EncryptedSnapshotRepository} from "./EncryptedSnapshotRepository.js";
import {EncryptingCacheService} from "./EncryptingCacheService.js";
import {eventAad, isLocalHost, ref, snapshotAad} from "./support.js";

/**
 * Compliance settings (`compliance` of the EventStore configuration and all factories).
 *
 * `mode: 'c5'` turns on the technical controls a cloud service needs for BSI C5 – fail-closed:
 * the store does not start without a key provider, key store and audit sink. See docs/C5.md.
 */
export interface ComplianceConfig {
    mode: 'c5';
    /** Key encryption keys in a KMS/HSM (AWS KMS, Azure Key Vault, Google Cloud KMS, Vault Transit) */
    keyProvider: IKeyProvider;
    /** Wrapped data keys (in the event store's database) */
    keyStore: IKeyStore;
    /** Audit trail (SIEM); wrap it in HashChainedAuditSink for a tamper-evident chain */
    audit: IAuditSink;
    /** Who acts, e.g. from AsyncLocalStorage of the request (default: the events' created_by) */
    actor?: () => string | undefined;
    /**
     * Scope of data keys: everything encrypted with the keys of one scope is destroyed together
     * (crypto-shredding). Default: the aggregate. Return e.g. `subject:${metadata.subject_id}` to
     * erase a person's data across aggregates. Snapshots get no metadata: map their aggregate.
     */
    keyScope?: (source: KeyScopeSource) => string;
    /** Classification of event types (AM-09); everything but 'public' is encrypted (default: 'confidential') */
    classification?: { default?: DataClassification; eventTypes?: Readonly<Record<string, DataClassification>> };
    /** Record reads in the audit trail: 'all' (default), 'aggregates' (not projection/log reads) or 'none' */
    auditReads?: 'all' | 'aggregates' | 'none';
    dataKeyRotationDays?: number; // New data key per scope after this many days (default: 90)
    dataKeyCacheMs?: number; // How long unwrapped data keys stay in memory (default: 5 minutes)
    /**
     * Tenant of the current call (e.g. from AsyncLocalStorage of the request) – turns on tenant separation
     * (OPS-30/31): data keys per tenant, every encrypted record bound to its tenant, reads of another
     * tenant's data denied and audited as `access.denied`, caches partitioned by tenant. Appends and
     * aggregate reads need a tenant; reads of the log without one (projection workers) see all tenants.
     */
    tenant?: () => string | undefined;
    /**
     * Allow unencrypted connections to other hosts (development only; audited as `config.warning`).
     * By default the C5 mode refuses to start when an adapter reports plaintext or unverified TLS (CRY-04, COS-08).
     */
    allowInsecureTransport?: boolean;
    /** Called when writing the audit trail fails (the operation fails too): alert on it (OPS-17) */
    onAuditFailure?: (error: unknown, entry: AuditEntry) => void;
    /** Allow LocalKeyProvider (key encryption key in process memory) – development and tests only; audited as `config.warning` */
    allowLocalKeys?: boolean;
}


const CACHE_SCOPE = 'es:cache';

/**
 * The parts of the EventStore configuration with the compliance decorators applied
 */
export interface CompliantAdapters {
    eventRepository: IEventRepository;
    snapshotRepository: ISnapshotRepository;
    cacheService: ICacheService;
    eventPublisher?: IEventPublisher;
}

/**
 * Applies the compliance configuration: encrypts payloads, metadata, snapshots and shared cache
 * entries, verifies their integrity on every read and writes the audit trail.
 */
export class ComplianceRuntime {
    readonly keys: KeyManager;
    private readonly scopeOf: (source: KeyScopeSource) => string;
    /** Configuration warnings, written to the audit trail before its first entry */
    private readonly warnings: string[] = [];

    constructor(readonly config: ComplianceConfig, private readonly logging: Logging = { logger: consoleLogger, redact: true }) {
        if (config.mode !== 'c5') throw new EventStoreError(`Unknown compliance mode: ${String(config.mode)}`);
        requireConfig(config.keyProvider, 'keyProvider');
        requireConfig(config.keyStore, 'keyStore');
        requireConfig(config.audit, 'audit');
        if (config.keyProvider.kind === 'local') {
            if (!config.allowLocalKeys) {
                throw new EventStoreError('C5 mode refuses LocalKeyProvider: its key encryption key lives in process memory (CRY-10). Use a KMS provider, or set compliance.allowLocalKeys for development and tests.');
            }
            this.warnings.push('LocalKeyProvider in use: key encryption key in process memory (allowLocalKeys)');
        }
        this.scopeOf = config.keyScope ?? (s => `aggregate:${s.aggregate_type}:${s.aggregate_id}`);
        this.keys = new KeyManager({
            keyProvider: config.keyProvider,
            keyStore: config.keyStore,
            audit: entry => this.audit(entry),
            dataKeyRotationDays: config.dataKeyRotationDays,
            dataKeyCacheMs: config.dataKeyCacheMs,
        });
    }

    apply(adapters: CompliantAdapters): CompliantAdapters {
        return {
            eventRepository: new EncryptedEventRepository(adapters.eventRepository, this),
            snapshotRepository: new EncryptedSnapshotRepository(adapters.snapshotRepository, this),
            // Process-local caches hold data in use; shared ones (Redis) store it encrypted
            // With tenant separation every cache is wrapped too: entries are bound to their tenant
            cacheService: adapters.cacheService.enabled === false || (adapters.cacheService.scope === 'local' && !this.config.tenant)
                ? adapters.cacheService : new EncryptingCacheService(adapters.cacheService, this),
            eventPublisher: adapters.eventPublisher && {
                subscribe: (callback, filter) => adapters.eventPublisher!.subscribe(event => {
                    this.decryptEvent(event, 'log').then(callback, err => logError(this.logging, 'dropped a realtime event that failed decryption', err, { eventId: event.id }));
                }, filter),
            },
        };
    }

    /**
     * Refuse unencrypted connections to other hosts (adapters reporting `transport().encrypted === false`);
     * connections to this machine (localhost, sockets) are fine
     */
    checkTransport(parts: ReadonlyArray<ITransportAware | undefined>): void {
        const insecure = parts.flatMap(part => {
            const info = part?.transport?.();
            return info && info.encrypted === false && !isLocalHost(info.host) ? [`${info.description} at ${info.host ?? 'unknown host'}`] : [];
        });
        if (insecure.length === 0) return;
        const list = [...new Set(insecure)].join(', ');
        if (!this.config.allowInsecureTransport) {
            throw new EventStoreError(`C5 mode refuses unencrypted connections (CRY-04): ${list}. Enable TLS with certificate verification, or set compliance.allowInsecureTransport for development.`);
        }
        this.warnings.push(`Unencrypted connections allowed (allowInsecureTransport): ${list}`);
    }

    scope(source: KeyScopeSource): string {
        if (!this.config.tenant) return this.scopeOf(source);
        const tenant = this.requireTenant('write');
        return this.config.keyScope ? `tenant:${tenant}|${this.config.keyScope(source)}` : `tenant:${tenant}`;
    }

    /** Hash of the current tenant, or undefined without tenant separation */
    tenantHash(): string | undefined {
        if (!this.config.tenant) return undefined;
        const tenant = this.config.tenant();
        return tenant === undefined ? undefined : sha256Hex(`es-tenant:${tenant}`);
    }

    requireTenant(action: string): string {
        const tenant = this.config.tenant?.();
        if (!tenant) throw new EventStoreError(`Access denied: ${action} needs a tenant (compliance.tenant)`);
        return tenant;
    }

    /**
     * Tenant separation: a record bound to a tenant is readable in that tenant's context, and from
     * the log by callers without a tenant (projection workers). Everything else is denied and audited.
     */
    private async checkTenant(boundTo: string | undefined, kind: 'aggregate' | 'log', record: { aggregate_type: string; aggregate_id: string }): Promise<void> {
        if (!this.config.tenant) return;
        const current = this.tenantHash();
        if (current === undefined ? kind === 'log' && boundTo !== undefined : boundTo === current) return;
        await this.audit({ action: 'access.denied', outcome: 'failure', aggregates: [ref(record)], detail: current === undefined ? 'no tenant' : 'other tenant' });
        throw new EventStoreError(`Access denied: ${record.aggregate_type} ${record.aggregate_id} belongs to another tenant`);
    }

    classify(type: string): DataClassification {
        return this.config.classification?.eventTypes?.[type] ?? this.config.classification?.default ?? 'confidential';
    }

    async audit(entry: Omit<AuditEntry, 'at'>): Promise<void> {
        const actor = entry.actor ?? this.config.actor?.();
        const tenant = this.config.tenant?.();
        while (this.warnings.length > 0) {
            await this.write({ at: new Date().toISOString(), action: 'config.warning', outcome: 'success', detail: this.warnings[0] });
            this.warnings.shift();
        }
        await this.write({ at: new Date().toISOString(), ...entry, ...(actor ? { actor } : {}), ...(tenant ? { tenant } : {}) });
    }

    /** Fail closed: an action that cannot be recorded is reported as failed */
    private async write(entry: AuditEntry): Promise<void> {
        try {
            await this.config.audit.record(entry);
        } catch (err) {
            logError(this.logging, 'writing the audit trail failed', err, { action: entry.action });
            this.config.onAuditFailure?.(err, entry);
            throw new EventStoreError(`Audit trail unavailable: ${entry.action} not recorded`, err);
        }
    }

    auditsReads(kind: 'aggregate' | 'log'): boolean {
        const mode = this.config.auditReads ?? 'all';
        return mode === 'all' || (mode === 'aggregates' && kind === 'aggregate');
    }

    async encryptEvent(event: CreateEventInput): Promise<CreateEventInput> {
        const classification = this.classify(event.type);
        if (classification === 'public') return { ...event, metadata: { ...event.metadata, es_classification: classification } };

        const { keyId, key } = await this.keys.keyForWriting(this.scope(event));
        const tnt = this.tenantHash();
        const plaintext = utf8(JSON.stringify({ p: event.payload ?? {}, m: event.metadata ?? {} }));
        const envelope: Envelope = { es_enc: 1, kid: keyId, ...await seal(key, plaintext, eventAad(event, keyId, tnt)), ...(tnt ? { tnt } : {}) };
        return { ...event, payload: envelope, metadata: { es_key: keyId, es_classification: classification } };
    }

    async decryptEvent(event: EventRecord, kind: 'aggregate' | 'log' = 'aggregate'): Promise<EventRecord> {
        if (!isEnvelope(event.payload)) return event;
        const envelope = event.payload;
        await this.checkTenant(envelope.tnt, kind, event);
        const label = event.metadata?.es_classification ? { es_classification: event.metadata.es_classification } : {};
        const key = await this.keys.keyForReading(envelope.kid);
        if (!key) return { ...event, payload: {}, metadata: { ...label, es_shredded: true } };
        try {
            const { p, m } = JSON.parse(fromUtf8(await open(key, envelope.iv, envelope.ct, eventAad(event, envelope.kid, envelope.tnt))));
            return { ...event, payload: p, metadata: { ...m, ...label } };
        } catch (err) {
            if (err instanceof IntegrityError) {
                await this.audit({ action: 'integrity.failure', outcome: 'failure', eventIds: [event.id], aggregates: [ref(event)], keyId: envelope.kid, detail: err.message });
            }
            throw err;
        }
    }

    async encryptSnapshot(snapshot: CreateSnapshotInput): Promise<CreateSnapshotInput> {
        const { keyId, key } = await this.keys.keyForWriting(this.scope(snapshot));
        const tnt = this.tenantHash();
        const envelope: Envelope = { es_enc: 1, kid: keyId, ...await seal(key, utf8(JSON.stringify(snapshot.state ?? null)), snapshotAad(snapshot, keyId, tnt)), ...(tnt ? { tnt } : {}) };
        return { ...snapshot, state: envelope };
    }

    /** null if the snapshot's key was destroyed: the store then replays the (shredded) events */
    async decryptSnapshot(snapshot: SnapshotRecord | null): Promise<SnapshotRecord | null> {
        if (!snapshot || !isEnvelope(snapshot.state)) return snapshot;
        const envelope = snapshot.state;
        await this.checkTenant(envelope.tnt, 'aggregate', snapshot);
        const key = await this.keys.keyForReading(envelope.kid);
        if (!key) return null;
        try {
            return { ...snapshot, state: JSON.parse(fromUtf8(await open(key, envelope.iv, envelope.ct, snapshotAad(snapshot, envelope.kid, envelope.tnt)))) };
        } catch (err) {
            if (err instanceof IntegrityError) {
                await this.audit({ action: 'integrity.failure', outcome: 'failure', aggregates: [ref(snapshot)], keyId: envelope.kid, detail: `snapshot ${snapshot.id}: ${err.message}` });
            }
            throw err;
        }
    }

    async cacheKey(): Promise<{ keyId: string; key: Uint8Array }> {
        return this.keys.keyForWriting(CACHE_SCOPE);
    }
}
