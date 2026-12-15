import {
    type CreateEventInput,
    type CreateSnapshotInput,
    type DataClassification,
    type EventRecord,
    EventStoreError,
    type KeyScopeSource,
    type QueryEventsOptions,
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
    LoadedStream,
    ReadAllQuery,
    StreamQuery,
} from "../../ports/index.js";
import {type Envelope, hashScope, IntegrityError, isEnvelope, KeyManager, open, requireConfig, seal} from "./KeyManager.js";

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

/** Result of {@link ComplianceService.verifyAggregate} */
export interface VerificationResult {
    events: number;
    shredded: number; // Events whose key was destroyed
    snapshots: number;
    failures: Array<{ kind: 'event' | 'snapshot'; id: string; detail: string }>;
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
            cacheService: adapters.cacheService.scope === 'local' ? adapters.cacheService : new EncryptingCacheService(adapters.cacheService, this),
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
        const plaintext = Buffer.from(JSON.stringify({ p: event.payload ?? {}, m: event.metadata ?? {} }), 'utf8');
        const envelope: Envelope = { es_enc: 1, kid: keyId, ...seal(key, plaintext, eventAad(event, keyId)) };
        return { ...event, payload: envelope, metadata: { es_key: keyId, es_classification: classification } };
    }

    async decryptEvent(event: EventRecord): Promise<EventRecord> {
        if (!isEnvelope(event.payload)) return event;
        const envelope = event.payload;
        const label = event.metadata?.es_classification ? { es_classification: event.metadata.es_classification } : {};
        const key = await this.keys.keyForReading(envelope.kid);
        if (!key) return { ...event, payload: {}, metadata: { ...label, es_shredded: true } };
        try {
            const { p, m } = JSON.parse(open(key, envelope.iv, envelope.ct, eventAad(event, envelope.kid)).toString('utf8'));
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
        const envelope: Envelope = { es_enc: 1, kid: keyId, ...seal(key, Buffer.from(JSON.stringify(snapshot.state ?? null), 'utf8'), snapshotAad(snapshot, keyId)) };
        return { ...snapshot, state: envelope };
    }

    /** null if the snapshot's key was destroyed: the store then replays the (shredded) events */
    async decryptSnapshot(snapshot: SnapshotRecord | null): Promise<SnapshotRecord | null> {
        if (!snapshot || !isEnvelope(snapshot.state)) return snapshot;
        const envelope = snapshot.state;
        const key = await this.keys.keyForReading(envelope.kid);
        if (!key) return null;
        try {
            return { ...snapshot, state: JSON.parse(open(key, envelope.iv, envelope.ct, snapshotAad(snapshot, envelope.kid)).toString('utf8')) };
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

/**
 * Public operations of the compliance layer (`eventStore.compliance`)
 */
export class ComplianceService {
    constructor(
        private readonly runtime: ComplianceRuntime,
        private readonly events: IEventRepository,
        private readonly snapshots: ISnapshotRepository,
        private readonly clearCache: (target?: { aggregateId: string; aggregateType: string }) => Promise<void>
    ) {}

    /**
     * Erase data by destroying its keys (crypto-shredding, PI-03). With an aggregate: its scope
     * (see keyScope); its snapshots are deleted as well. With `scope`: any scope your keyScope returns.
     * Shredded events keep type, aggregate, sequence number, time and creator; payload and metadata
     * read as `{}` with `metadata.es_shredded = true`.
     */
    async shred(target: { aggregateType: string; aggregateId: string; metadata?: Record<string, any> } | { scope: string }): Promise<number> {
        if ('scope' in target) {
            const deleted = await this.runtime.keys.shred(target.scope);
            await this.clearCache();
            return deleted;
        }
        const source: KeyScopeSource = { aggregate_type: target.aggregateType, aggregate_id: target.aggregateId, metadata: target.metadata };
        const deleted = await this.runtime.keys.shred(this.runtime.scope(source));
        await this.snapshots.deleteOldSnapshots(target.aggregateId, target.aggregateType, 0);
        await this.clearCache({ aggregateId: target.aggregateId, aggregateType: target.aggregateType });
        return deleted;
    }

    /** Re-wrap the data keys with the key provider's current KEK (CRY-07); by default only keys wrapped with another KEK */
    async rotateKeyEncryptionKeys(options: { all?: boolean } = {}): Promise<number> {
        return this.runtime.keys.rewrapAll({ onlyOutdated: !options.all });
    }

    /** Decrypt and verify every event and snapshot of an aggregate (integrity check, e.g. scheduled) */
    async verifyAggregate(aggregateId: string, aggregateType: string): Promise<VerificationResult> {
        const result: VerificationResult = { events: 0, shredded: 0, snapshots: 0, failures: [] };
        const raw = (this.events as EncryptedEventRepository).inner.findEventsByAggregate(aggregateId, aggregateType);
        for (const event of await raw) {
            result.events++;
            try {
                const decrypted = await this.runtime.decryptEvent(event);
                if (decrypted.metadata?.es_shredded) result.shredded++;
            } catch (err) {
                result.failures.push({ kind: 'event', id: event.id, detail: (err as Error).message });
            }
        }
        const snapshot = await (this.snapshots as EncryptedSnapshotRepository).inner.findLatestSnapshot(aggregateId, aggregateType);
        if (snapshot) {
            result.snapshots++;
            try { await this.runtime.decryptSnapshot(snapshot); } catch (err) { result.failures.push({ kind: 'snapshot', id: snapshot.id, detail: (err as Error).message }); }
        }
        return result;
    }

    /** All events of an aggregate, decrypted, in a portable JSON structure (PI-01, data subject access) */
    async exportAggregate(aggregateId: string, aggregateType: string): Promise<{ aggregateType: string; aggregateId: string; exportedAt: string; events: EventRecord[] }> {
        const events = await (this.events as EncryptedEventRepository).inner.findEventsByAggregate(aggregateId, aggregateType);
        const decrypted = await Promise.all(events.map(e => this.runtime.decryptEvent(e)));
        await this.runtime.audit({ action: 'data.export', outcome: 'success', aggregates: [{ type: aggregateType, id: aggregateId }], count: decrypted.length });
        return { aggregateType, aggregateId, exportedAt: new Date().toISOString(), events: decrypted };
    }

    /** Hashed form of a scope, as stored in the key store and the audit trail */
    hashScope(scope: string): string {
        return hashScope(scope);
    }
}

/**
 * Decorator: encrypts events before they are stored and decrypts (and verifies) them when read
 */
export class EncryptedEventRepository implements IEventRepository {
    appendEvents?: IEventRepository['appendEvents'];
    loadStream?: IEventRepository['loadStream'];
    getAggregateStats?: IEventRepository['getAggregateStats'];
    findEventsPage?: IEventRepository['findEventsPage'];
    readAll?: IEventRepository['readAll'];

    constructor(readonly inner: IEventRepository, private readonly c: ComplianceRuntime) {
        if (inner.appendEvents) {
            this.appendEvents = async events => {
                const stored = await inner.appendEvents!(await Promise.all(events.map(e => c.encryptEvent(e))));
                return stored && this.written(stored);
            };
        }
        if (inner.loadStream) {
            this.loadStream = async (query: StreamQuery) => {
                const loaded = await inner.loadStream!(query);
                if (!loaded) return loaded;
                const result: LoadedStream = { snapshot: await c.decryptSnapshot(loaded.snapshot), events: await this.read(loaded.events, 'aggregate') };
                // A destroyed snapshot key: replay the whole stream instead
                if (loaded.snapshot && !result.snapshot) {
                    result.events = await this.read(await inner.findEvents({ aggregate_id: query.aggregateId, aggregate_type: query.aggregateType, to_sequence: query.toSequence }), 'aggregate');
                }
                return result;
            };
        }
        if (inner.getAggregateStats) {
            this.getAggregateStats = async (id, type) => {
                const stats = await inner.getAggregateStats!(id, type);
                if (!stats) return stats;
                return {
                    ...stats,
                    firstEvent: stats.firstEvent && await c.decryptEvent(stats.firstEvent),
                    lastEvent: stats.lastEvent && await c.decryptEvent(stats.lastEvent),
                };
            };
        }
        if (inner.findEventsPage) {
            this.findEventsPage = async (options, offset, limit) => this.read(await inner.findEventsPage!(options, offset, limit), 'aggregate');
        }
        if (inner.readAll) {
            this.readAll = async (query: ReadAllQuery) => {
                const result = await inner.readAll!(query);
                return result && { ...result, events: await this.read(result.events, 'log') };
            };
        }
    }

    async saveEvent(event: CreateEventInput, sequenceNumber: number): Promise<EventRecord> {
        return (await this.written([await this.inner.saveEvent(await this.c.encryptEvent(event), sequenceNumber)]))[0];
    }

    async saveEvents(events: Array<{ event: CreateEventInput; sequenceNumber: number }>): Promise<EventRecord[]> {
        const encrypted = await Promise.all(events.map(async e => ({ event: await this.c.encryptEvent(e.event), sequenceNumber: e.sequenceNumber })));
        return this.written(await this.inner.saveEvents(encrypted));
    }

    async findEvents(options: QueryEventsOptions): Promise<EventRecord[]> {
        return this.read(await this.inner.findEvents(options), 'aggregate');
    }

    async findEventsByAggregate(aggregateId: string, aggregateType: string, fromSequence?: number): Promise<EventRecord[]> {
        return this.read(await this.inner.findEventsByAggregate(aggregateId, aggregateType, fromSequence), 'aggregate');
    }

    async findEventsByType(type: string, limit?: number): Promise<EventRecord[]> {
        return this.read(await this.inner.findEventsByType(type, limit), 'aggregate');
    }

    async findLatestEvent(aggregateId: string, aggregateType: string): Promise<EventRecord | null> {
        const event = await this.inner.findLatestEvent(aggregateId, aggregateType);
        return event && (await this.read([event], 'aggregate'))[0];
    }

    private async written(stored: EventRecord[]): Promise<EventRecord[]> {
        const events = await Promise.all(stored.map(e => this.c.decryptEvent(e)));
        await this.c.audit({
            action: 'event.append', outcome: 'success', actor: this.c.config.actor?.() ?? distinct(events.map(e => e.created_by)).join(','),
            aggregates: refs(events), eventIds: events.map(e => e.id), count: events.length,
        });
        return events;
    }

    private async read(stored: EventRecord[], kind: 'aggregate' | 'log'): Promise<EventRecord[]> {
        const events = await Promise.all(stored.map(e => this.c.decryptEvent(e)));
        if (events.length > 0 && this.c.auditsReads(kind)) {
            await this.c.audit({ action: 'event.read', outcome: 'success', aggregates: refs(events), count: events.length, ...(kind === 'log' ? { detail: 'log' } : {}) });
        }
        return events;
    }
}

/**
 * Decorator: encrypts snapshot state and decrypts (and verifies) it when read
 */
export class EncryptedSnapshotRepository implements ISnapshotRepository {
    saveSnapshots?: ISnapshotRepository['saveSnapshots'];
    findLatestSnapshotAfter?: ISnapshotRepository['findLatestSnapshotAfter'];

    constructor(readonly inner: ISnapshotRepository, private readonly c: ComplianceRuntime) {
        if (inner.saveSnapshots) {
            this.saveSnapshots = async snapshots => {
                const saved = await inner.saveSnapshots!(await Promise.all(snapshots.map(s => c.encryptSnapshot(s))));
                await c.audit({ action: 'snapshot.write', outcome: 'success', aggregates: refs(saved), count: saved.length });
                return saved.map((s, i) => ({ ...s, state: snapshots[i].state }));
            };
        }
        if (inner.findLatestSnapshotAfter) {
            this.findLatestSnapshotAfter = async (id, type, after) => this.read(await inner.findLatestSnapshotAfter!(id, type, after));
        }
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        const saved = await this.inner.saveSnapshot(await this.c.encryptSnapshot(snapshot));
        await this.c.audit({ action: 'snapshot.write', outcome: 'success', aggregates: [ref(saved)], count: 1 });
        return { ...saved, state: snapshot.state };
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.read(await this.inner.findLatestSnapshot(aggregateId, aggregateType));
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return this.read(await this.inner.findSnapshotAtSequence(aggregateId, aggregateType, sequenceNumber));
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const deleted = await this.inner.deleteOldSnapshots(aggregateId, aggregateType, keepCount);
        await this.c.audit({ action: 'snapshot.delete', outcome: 'success', aggregates: [{ type: aggregateType, id: aggregateId }], count: deleted });
        return deleted;
    }

    private async read(snapshot: SnapshotRecord | null): Promise<SnapshotRecord | null> {
        const decrypted = await this.c.decryptSnapshot(snapshot);
        if (decrypted && this.c.auditsReads('aggregate')) {
            await this.c.audit({ action: 'snapshot.read', outcome: 'success', aggregates: [ref(decrypted)], count: 1 });
        }
        return decrypted;
    }
}

/**
 * Decorator: stores cache entries encrypted (AES-256-GCM, bound to their cache key), so a shared
 * cache such as Redis never holds plaintext. Entries that cannot be decrypted count as misses.
 */
export class EncryptingCacheService implements ICacheService {
    readonly scope: 'local' | 'shared' | undefined;
    deleteMany?: ICacheService['deleteMany'];

    constructor(private readonly inner: ICacheService, private readonly c: ComplianceRuntime) {
        this.scope = inner.scope;
        if (inner.deleteMany) this.deleteMany = keys => inner.deleteMany!(keys);
    }

    async get<T>(key: string): Promise<T | null> {
        return this.decrypt<T>(key, await this.inner.get<Envelope>(key));
    }

    async set<T>(key: string, value: T, ttl: number): Promise<void> {
        await this.inner.set(key, await this.encrypt(key, value), ttl);
    }

    delete(key: string): Promise<void> {
        return this.inner.delete(key);
    }

    deletePattern(pattern: string): Promise<void> {
        return this.inner.deletePattern(pattern);
    }

    async getMultiple<T>(keys: string[]): Promise<Map<string, T>> {
        const stored = await this.inner.getMultiple<Envelope>(keys);
        const result = new Map<string, T>();
        for (const [key, value] of stored) {
            const decrypted = await this.decrypt<T>(key, value);
            if (decrypted !== null) result.set(key, decrypted);
        }
        return result;
    }

    async setMultiple<T>(entries: Array<{ key: string; value: T; ttl: number }>): Promise<void> {
        await this.inner.setMultiple(await Promise.all(entries.map(async e => ({ ...e, value: await this.encrypt(e.key, e.value) }))));
    }

    private async encrypt(cacheKey: string, value: unknown): Promise<Envelope> {
        const { keyId, key } = await this.c.cacheKey();
        return { es_enc: 1, kid: keyId, ...seal(key, Buffer.from(JSON.stringify(value), 'utf8'), `es:1|cache|${keyId}|${cacheKey}`) };
    }

    private async decrypt<T>(cacheKey: string, value: Envelope | null): Promise<T | null> {
        if (!isEnvelope(value)) return null; // Plaintext entries from before C5 mode are ignored
        const key = await this.c.keys.keyForReading(value.kid);
        if (!key) return null;
        try {
            return JSON.parse(open(key, value.iv, value.ct, `es:1|cache|${value.kid}|${cacheKey}`).toString('utf8'));
        } catch {
            return null; // Tampered or moved entries are misses; the database stays the source of truth
        }
    }
}

/** Associated data: binds the ciphertext to its event, so it cannot be moved to another one */
function eventAad(event: Pick<CreateEventInput, 'type' | 'aggregate_type' | 'aggregate_id' | 'created_by' | 'version'>, keyId: string): string {
    return JSON.stringify(['es:1:event', keyId, event.aggregate_type, event.aggregate_id, event.type, event.version ?? 1, event.created_by]);
}

function snapshotAad(snapshot: Pick<CreateSnapshotInput, 'aggregate_type' | 'aggregate_id' | 'sequence_number' | 'version'>, keyId: string): string {
    return JSON.stringify(['es:1:snapshot', keyId, snapshot.aggregate_type, snapshot.aggregate_id, snapshot.sequence_number, snapshot.version ?? 1]);
}

function ref(record: { aggregate_type: string; aggregate_id: string }): { type: string; id: string } {
    return { type: record.aggregate_type, id: record.aggregate_id };
}

function refs(records: Array<{ aggregate_type: string; aggregate_id: string }>): Array<{ type: string; id: string }> {
    const seen = new Map<string, { type: string; id: string }>();
    for (const r of records) seen.set(JSON.stringify([r.aggregate_type, r.aggregate_id]), ref(r));
    return [...seen.values()];
}

function distinct(values: string[]): string[] {
    return [...new Set(values)];
}
