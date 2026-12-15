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
} from "../../ports/index.js";
import {fromUtf8, open, seal, utf8} from "./crypto.js";
import {type Envelope, isEnvelope, KeyManager, requireConfig} from "./KeyManager.js";
import {EncryptedEventRepository} from "./EncryptedEventRepository.js";
import {EncryptedSnapshotRepository} from "./EncryptedSnapshotRepository.js";
import {EncryptingCacheService} from "./EncryptingCacheService.js";
import {eventAad, ref, snapshotAad} from "./support.js";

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

    constructor(readonly config: ComplianceConfig) {
        if (config.mode !== 'c5') throw new EventStoreError(`Unknown compliance mode: ${String(config.mode)}`);
        requireConfig(config.keyProvider, 'keyProvider');
        requireConfig(config.keyStore, 'keyStore');
        requireConfig(config.audit, 'audit');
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
            cacheService: adapters.cacheService.scope === 'local' || adapters.cacheService.enabled === false ? adapters.cacheService : new EncryptingCacheService(adapters.cacheService, this),
            eventPublisher: adapters.eventPublisher && {
                subscribe: (callback, filter) => adapters.eventPublisher!.subscribe(event => {
                    this.decryptEvent(event).then(callback, err => console.error('eventstore: dropped a realtime event that failed decryption', (err as Error).message));
                }, filter),
            },
        };
    }

    scope(source: KeyScopeSource): string {
        return this.scopeOf(source);
    }

    classify(type: string): DataClassification {
        return this.config.classification?.eventTypes?.[type] ?? this.config.classification?.default ?? 'confidential';
    }

    async audit(entry: Omit<AuditEntry, 'at'>): Promise<void> {
        const actor = entry.actor ?? this.config.actor?.();
        // Fail closed: an action that cannot be recorded is reported as failed
        await this.config.audit.record({ at: new Date().toISOString(), ...entry, ...(actor ? { actor } : {}) });
    }

    auditsReads(kind: 'aggregate' | 'log'): boolean {
        const mode = this.config.auditReads ?? 'all';
        return mode === 'all' || (mode === 'aggregates' && kind === 'aggregate');
    }

    async encryptEvent(event: CreateEventInput): Promise<CreateEventInput> {
        const classification = this.classify(event.type);
        if (classification === 'public') return { ...event, metadata: { ...event.metadata, es_classification: classification } };

        const { keyId, key } = await this.keys.keyForWriting(this.scope(event));
        const plaintext = utf8(JSON.stringify({ p: event.payload ?? {}, m: event.metadata ?? {} }));
        const envelope: Envelope = { es_enc: 1, kid: keyId, ...await seal(key, plaintext, eventAad(event, keyId)) };
        return { ...event, payload: envelope, metadata: { es_key: keyId, es_classification: classification } };
    }

    async decryptEvent(event: EventRecord): Promise<EventRecord> {
        if (!isEnvelope(event.payload)) return event;
        const envelope = event.payload;
        const label = event.metadata?.es_classification ? { es_classification: event.metadata.es_classification } : {};
        const key = await this.keys.keyForReading(envelope.kid);
        if (!key) return { ...event, payload: {}, metadata: { ...label, es_shredded: true } };
        try {
            const { p, m } = JSON.parse(fromUtf8(await open(key, envelope.iv, envelope.ct, eventAad(event, envelope.kid))));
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
        const envelope: Envelope = { es_enc: 1, kid: keyId, ...await seal(key, utf8(JSON.stringify(snapshot.state ?? null)), snapshotAad(snapshot, keyId)) };
        return { ...snapshot, state: envelope };
    }

    /** null if the snapshot's key was destroyed: the store then replays the (shredded) events */
    async decryptSnapshot(snapshot: SnapshotRecord | null): Promise<SnapshotRecord | null> {
        if (!snapshot || !isEnvelope(snapshot.state)) return snapshot;
        const envelope = snapshot.state;
        const key = await this.keys.keyForReading(envelope.kid);
        if (!key) return null;
        try {
            return { ...snapshot, state: JSON.parse(fromUtf8(await open(key, envelope.iv, envelope.ct, snapshotAad(snapshot, envelope.kid)))) };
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
