import {DatabaseSync} from 'node:sqlite';
import {describe, expect, it} from 'vitest';
import {
    type AuditEntry,
    AwsKmsKeyProvider,
    AzureKeyVaultKeyProvider,
    type ComplianceConfig,
    type CreateEventInput,
    ensureSqlSchema,
    EventStore,
    GcpKmsKeyProvider,
    HashChainedAuditSink,
    IntegrityError,
    LocalKeyProvider,
    MemoryAuditSink,
    MemoryKeyStore,
    MemoryReadModelStore,
    NoOpCacheService,
    sqliteExecutor,
    SqlEventRepository,
    SqlAuditSink,
    SqlKeyStore,
    SqlSequenceRepository,
    SqlSnapshotRepository,
    VaultTransitKeyProvider,
    verifyAuditChain,
} from '../../src/index.js';
import {SharedCache} from '../support/fakes.js';

const SECRET = 'Erika Mustermann, IBAN DE02120300000000202051';

async function setup(overrides: Partial<ComplianceConfig> = {}, cacheService = new NoOpCacheService() as never) {
    const db = new DatabaseSync(':memory:');
    const executor = sqliteExecutor(db);
    await ensureSqlSchema(executor);
    const audit = new MemoryAuditSink();
    const keyStore = new SqlKeyStore(executor);
    const keyProvider = new LocalKeyProvider({ keys: { k1: LocalKeyProvider.generateKey() } });
    const compliance: ComplianceConfig = { mode: 'c5', allowLocalKeys: true, keyProvider, keyStore, audit, actor: () => 'alice', ...overrides };
    const store = new EventStore({
        eventRepository: new SqlEventRepository(executor),
        sequenceRepository: new SqlSequenceRepository(executor),
        snapshotRepository: new SqlSnapshotRepository(executor),
        cacheService,
        compliance,
    });
    const raw = (sql: string) => db.prepare(sql).all() as Array<Record<string, any>>;
    return { db, store, audit, keyStore, keyProvider, raw, executor, compliance };
}

const ev = (type: string, id: string, payload: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}): CreateEventInput =>
    ({ type, aggregate_id: id, aggregate_type: 'customer', created_by: 'u-1', payload, metadata });

describe('C5 compliance mode', () => {
    it('fails closed without key provider, key store or audit sink', () => {
        const base = { eventRepository: {} as never, sequenceRepository: {} as never, snapshotRepository: {} as never, cacheService: new NoOpCacheService() };
        const keyProvider = new LocalKeyProvider({ keys: { k: LocalKeyProvider.generateKey() } });
        expect(() => new EventStore({ ...base, compliance: { mode: 'c5', keyStore: new MemoryKeyStore(), audit: new MemoryAuditSink() } as never })).toThrow(/keyProvider/);
        expect(() => new EventStore({ ...base, compliance: { mode: 'c5', allowLocalKeys: true, keyProvider, audit: new MemoryAuditSink() } as never })).toThrow(/keyStore/);
        expect(() => new EventStore({ ...base, compliance: { mode: 'c5', allowLocalKeys: true, keyProvider, keyStore: new MemoryKeyStore() } as never })).toThrow(/audit/);
        expect(() => new EventStore({ ...base, compliance: { mode: 'other' } as never })).toThrow(/Unknown compliance mode/);
    });

    it('refuses a key encryption key in process memory unless explicitly allowed (T-001, CRY-10)', async () => {
        const base = { eventRepository: {} as never, sequenceRepository: {} as never, snapshotRepository: {} as never, cacheService: new NoOpCacheService() };
        const keyProvider = new LocalKeyProvider({ keys: { k: LocalKeyProvider.generateKey() } });
        expect(() => new EventStore({ ...base, compliance: { mode: 'c5', keyProvider, keyStore: new MemoryKeyStore(), audit: new MemoryAuditSink() } })).toThrow(/LocalKeyProvider/);

        const { store, audit } = await setup();
        await store.appendEvent(ev('Registered', 'c1', { name: 'x' }));
        expect(audit.entries[0]).toMatchObject({ action: 'config.warning', detail: expect.stringMatching(/LocalKeyProvider/) });
    });

    it('erases read model rows with the keys and returns the evidence (T-002, PI-03)', async () => {
        const { compliance, executor, audit } = await setup();
        const readModels = new MemoryReadModelStore();
        const store = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(), compliance, readModelStore: readModels,
            projections: [
                { name: 'names', collections: ['names'], handlers: { Registered: (e, ctx) => ctx.upsert('names', { id: e.aggregate_id, name: e.payload.name }) } },
                {
                    name: 'by-email', collections: [{ name: 'emails', key: ['email', 'customer'] }],
                    handlers: { Registered: (e, ctx) => ctx.upsert('emails', { email: e.payload.email, customer: e.aggregate_id }) },
                    onShred: async (target, ctx) => { if ('aggregateId' in target) ctx.delete('emails', { email: 'erika@example.com', customer: target.aggregateId }); },
                },
            ],
        });
        await store.appendEvents([ev('Registered', 'c1', { name: SECRET, email: 'erika@example.com' }), ev('Registered', 'c2', { name: 'keep', email: 'k@example.com' })]);
        expect(await store.readModels.get('names', 'c1')).toMatchObject({ name: SECRET });

        const proof = await store.compliance!.erase({ aggregateType: 'customer', aggregateId: 'c1' });
        expect(proof).toMatchObject({ keysDestroyed: 1, cachesCleared: true, scope: expect.stringMatching(/^[0-9a-f]{64}$/) });
        expect(proof.readModels).toEqual(expect.arrayContaining([
            { projection: 'names', handled: 'default', changes: 1 },
            { projection: 'by-email', handled: 'handler', changes: 1 },
        ]));
        expect(await store.readModels.get('names', 'c1')).toBeNull();
        expect(await store.readModels.find('emails', { filter: { customer: 'c1' } })).toEqual({ items: [] });
        expect(await store.readModels.get('names', 'c2')).toMatchObject({ name: 'keep' });
        expect(audit.entries.find(e => e.action === 'data.erasure')).toMatchObject({ aggregates: [{ type: 'customer', id: 'c1' }], count: 1 });

        // A rebuild does not bring erased data back: shredded events are skipped
        await store.projections.rebuild('names');
        expect(await store.readModels.get('names', 'c1')).toBeNull();
        expect(await store.readModels.get('names', 'c2')).toMatchObject({ name: 'keep' });
        expect(JSON.stringify(audit.entries)).not.toContain('Erika');
    });

    it('stores payload and metadata only encrypted and returns them decrypted', async () => {
        const { store, raw, audit } = await setup();
        const [saved] = await store.appendEvents([ev('Registered', 'c1', { name: SECRET }, { ip: '203.0.113.7' })]);
        expect(saved.payload).toEqual({ name: SECRET });
        expect(saved.metadata).toEqual({ ip: '203.0.113.7', es_classification: 'confidential' });

        const [row] = raw('SELECT payload, metadata FROM es_events');
        expect(row.payload).not.toContain('Erika');
        expect(row.metadata).not.toContain('203.0.113.7');
        expect(JSON.parse(row.payload)).toMatchObject({ es_enc: 1, kid: expect.any(String), iv: expect.any(String), ct: expect.any(String) });
        expect(JSON.parse(row.metadata)).toEqual({ es_key: JSON.parse(row.payload).kid, es_classification: 'confidential' });
        // Wrapped keys only: the key store holds no usable key material
        expect(raw('SELECT scope FROM es_keys')[0].scope).toMatch(/^[0-9a-f]{64}$/);

        expect((await store.getAggregateEvents('c1', 'customer'))[0].payload).toEqual({ name: SECRET });
        const actions = audit.entries.map(e => e.action);
        expect(actions).toEqual(expect.arrayContaining(['key.create', 'event.append', 'event.read']));
        expect(JSON.stringify(audit.entries)).not.toContain('Erika');
        expect(audit.entries.find(e => e.action === 'event.append')).toMatchObject({ actor: 'alice', aggregates: [{ type: 'customer', id: 'c1' }], count: 1, outcome: 'success' });
    });

    it('keeps public event types in plaintext, labelled', async () => {
        const { store, raw } = await setup({ classification: { eventTypes: { CatalogPublished: 'public' } } });
        await store.appendEvent(ev('CatalogPublished', 'c1', { title: 'Spring' }));
        expect(JSON.parse(raw('SELECT payload, metadata FROM es_events')[0].payload)).toEqual({ title: 'Spring' });
        expect(JSON.parse(raw('SELECT metadata FROM es_events')[0].metadata)).toEqual({ es_classification: 'public' });
    });

    it('detects changed ciphertext and ciphertext moved to another event', async () => {
        const { store, db, audit } = await setup();
        await store.appendEvents([ev('Registered', 'c1', { name: SECRET }), ev('Registered', 'c2', { name: 'other' })]);

        const [first] = db.prepare("SELECT payload FROM es_events WHERE aggregate_id = 'c1'").all() as Array<{ payload: string }>;
        db.prepare("UPDATE es_events SET payload = ? WHERE aggregate_id = 'c2'").run(first.payload);
        await expect(store.getAggregateEvents('c2', 'customer')).rejects.toThrow(IntegrityError);

        const tampered = JSON.parse(first.payload);
        tampered.ct = Buffer.from(Buffer.from(tampered.ct, 'base64').map((b, i) => i === 0 ? b ^ 1 : b)).toString('base64');
        db.prepare("UPDATE es_events SET payload = ? WHERE aggregate_id = 'c1'").run(JSON.stringify(tampered));
        await expect(store.getAggregateEvents('c1', 'customer')).rejects.toThrow(/Integrity check failed/);
        expect(audit.entries.filter(e => e.action === 'integrity.failure')).toHaveLength(2);

        const verification = await store.compliance!.verifyAggregate('c1', 'customer');
        expect(verification.failures).toHaveLength(1);
    });

    it('crypto-shreds an aggregate: events unreadable, snapshots deleted, replay still works', async () => {
        const { store, raw, audit } = await setup();
        await store.appendEvents([ev('Registered', 'c1', { name: SECRET }), ev('Renamed', 'c1', { name: 'x' }), ev('Registered', 'c2', { name: 'keep' })]);
        await store.createSnapshot({ aggregate_id: 'c1', aggregate_type: 'customer', sequence_number: 2, state: { name: SECRET } });
        expect(JSON.stringify(raw('SELECT state FROM es_snapshots'))).not.toContain('Erika');
        expect((await store.getLatestSnapshot('c1', 'customer'))?.state).toEqual({ name: SECRET });

        expect(await store.compliance!.shred({ aggregateType: 'customer', aggregateId: 'c1' })).toBe(1);

        const events = await store.getAggregateEvents('c1', 'customer');
        expect(events.map(e => [e.sequence_number, e.type, e.payload, e.metadata])).toEqual([
            [1, 'Registered', {}, { es_classification: 'confidential', es_shredded: true }],
            [2, 'Renamed', {}, { es_classification: 'confidential', es_shredded: true }],
        ]);
        expect(await store.getLatestSnapshot('c1', 'customer')).toBeNull();
        expect(await store.replayEvents('c1', 'customer', { initialState: 0, applyEvent: s => s + 1 })).toBe(2);
        expect((await store.getAggregateEvents('c2', 'customer'))[0].payload).toEqual({ name: 'keep' });
        expect(await store.compliance!.verifyAggregate('c1', 'customer')).toMatchObject({ events: 2, shredded: 2, failures: [] });
        expect(audit.entries.find(e => e.action === 'key.shred')).toMatchObject({ count: 1, scope: expect.stringMatching(/^[0-9a-f]{64}$/) });
    });

    it('shreds a data subject across aggregates with a custom key scope', async () => {
        const { store } = await setup({ keyScope: s => s.metadata?.subject ? `subject:${s.metadata.subject}` : `aggregate:${s.aggregate_type}:${s.aggregate_id}` });
        await store.appendEvents([
            ev('Ordered', 'o1', { item: 'a' }, { subject: 'u1' }),
            ev('Ordered', 'o2', { item: 'b' }, { subject: 'u1' }),
            ev('Ordered', 'o3', { item: 'c' }, { subject: 'u2' }),
        ]);
        await store.compliance!.shred({ scope: 'subject:u1' });
        expect((await store.getAggregateEvents('o1', 'customer'))[0].metadata.es_shredded).toBe(true);
        expect((await store.getAggregateEvents('o2', 'customer'))[0].metadata.es_shredded).toBe(true);
        expect((await store.getAggregateEvents('o3', 'customer'))[0].payload).toEqual({ item: 'c' });
    });

    it('re-wraps data keys after a KEK rotation', async () => {
        const first = LocalKeyProvider.generateKey(), second = LocalKeyProvider.generateKey();
        const { store, executor, keyStore, audit, raw } = await setup({ keyProvider: new LocalKeyProvider({ keys: { k1: first } }) });
        await store.appendEvent(ev('Registered', 'c1', { name: SECRET }));

        const rotated = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(),
            compliance: { mode: 'c5', allowLocalKeys: true, keyStore, audit, keyProvider: new LocalKeyProvider({ keys: { k1: first, k2: second }, currentKeyId: 'k2' }) },
        });
        expect(await rotated.compliance!.rotateKeyEncryptionKeys()).toBe(1);
        expect(raw('SELECT kek_id FROM es_keys').map(r => r.kek_id)).toEqual(['k2']);

        // The old KEK can be retired
        const retired = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(),
            compliance: { mode: 'c5', allowLocalKeys: true, keyStore, audit, keyProvider: new LocalKeyProvider({ keys: { k2: second } }) },
        });
        expect((await retired.getAggregateEvents('c1', 'customer'))[0].payload).toEqual({ name: SECRET });
    });

    it('stores shared cache entries encrypted', async () => {
        const written: string[] = [];
        const cache = new SharedCache();
        const recording = Object.assign(Object.create(cache), {
            set: (key: string, value: unknown, ttl: number) => { written.push(JSON.stringify(value)); return cache.set(key, value, ttl); },
            setMultiple: (entries: Array<{ key: string; value: unknown; ttl: number }>) => { written.push(...entries.map(e => JSON.stringify(e.value))); return cache.setMultiple(entries); },
        });
        const { store } = await setup({}, recording as never);
        await store.appendEvent(ev('Registered', 'c1', { name: SECRET }));
        expect((await store.getAggregateEvents('c1', 'customer'))[0].payload).toEqual({ name: SECRET });
        expect((await store.getAggregateEvents('c1', 'customer'))[0].payload).toEqual({ name: SECRET });
        expect(written.length).toBeGreaterThan(0);
        for (const value of written) {
            expect(value).not.toContain('Erika');
            expect(JSON.parse(value)).toMatchObject({ es_enc: 1 });
        }
    });

    it('projections read decrypted events', async () => {
        const { compliance, executor } = await setup();
        const readModels = new MemoryReadModelStore();
        const store = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(), compliance, readModelStore: readModels,
            projections: [{ name: 'names', collections: ['names'], handlers: { Registered: (e, ctx) => ctx.upsert('names', { id: e.aggregate_id, name: e.payload.name }) } }],
        });
        await store.appendEvent(ev('Registered', 'c1', { name: SECRET }));
        expect(await store.readModels.get('names', 'c1')).toEqual({ id: 'c1', name: SECRET });
    });

    it('exports an aggregate decrypted and records the export', async () => {
        const { store, audit } = await setup();
        await store.appendEvent(ev('Registered', 'c1', { name: SECRET }));
        const exported = await store.compliance!.exportAggregate('c1', 'customer');
        expect(exported.events[0].payload).toEqual({ name: SECRET });
        expect(audit.entries.at(-1)).toMatchObject({ action: 'data.export', count: 1 });
    });
});

describe('HashChainedAuditSink', () => {
    it('chains entries so that changes, removals and reordering are detected', async () => {
        const memory = new MemoryAuditSink();
        const sink = new HashChainedAuditSink(memory);
        await Promise.all([1, 2, 3].map(i => sink.record({ at: `2026-01-0${i}T00:00:00Z`, action: 'event.read', outcome: 'success', count: i })));
        expect(memory.entries.map(e => e.count)).toEqual([1, 2, 3]);
        expect(verifyAuditChain(memory.entries)).toBe(-1);

        const changed: AuditEntry[] = structuredClone(memory.entries);
        changed[1].count = 99;
        expect(verifyAuditChain(changed)).toBe(1);
        expect(verifyAuditChain([memory.entries[0], memory.entries[2]])).toBe(1);
        expect(verifyAuditChain([memory.entries[1], memory.entries[0]])).toBe(0);
    });
});

describe('KMS key providers', () => {
    const dataKey = new Uint8Array(32).fill(7);

    it('AWS KMS passes the context as encryption context', async () => {
        const calls: unknown[] = [];
        const provider = new AwsKmsKeyProvider({
            encrypt: async input => { calls.push(input); return { CiphertextBlob: Buffer.concat([Buffer.from('x'), Buffer.from(input.Plaintext)]) }; },
            decrypt: async input => { calls.push(input); return { Plaintext: new Uint8Array(Buffer.from(input.CiphertextBlob).subarray(1)) }; },
        }, { keyId: 'arn:aws:kms:eu-central-1:1:key/abc' });
        const wrapped = await provider.wrap(dataKey, 'ctx');
        expect(wrapped.keyId).toBe('arn:aws:kms:eu-central-1:1:key/abc');
        expect([...await provider.unwrap(wrapped.wrappedKey, wrapped.keyId, 'ctx')]).toEqual([...dataKey]);
        expect(calls).toEqual([
            expect.objectContaining({ KeyId: 'arn:aws:kms:eu-central-1:1:key/abc', EncryptionContext: { 'es-context': 'ctx' } }),
            expect.objectContaining({ KeyId: 'arn:aws:kms:eu-central-1:1:key/abc', EncryptionContext: { 'es-context': 'ctx' } }),
        ]);
    });

    it('Google Cloud KMS passes the context as additional authenticated data', async () => {
        let aad = '';
        const provider = new GcpKmsKeyProvider({
            encrypt: async r => { aad = Buffer.from(r.additionalAuthenticatedData!).toString(); return [{ ciphertext: Buffer.from(r.plaintext) }]; },
            decrypt: async r => [{ plaintext: r.ciphertext }],
        }, { keyName: 'projects/p/locations/europe-west3/keyRings/r/cryptoKeys/k' });
        const wrapped = await provider.wrap(dataKey, 'ctx');
        expect(aad).toBe('ctx');
        expect([...await provider.unwrap(wrapped.wrappedKey, wrapped.keyId, 'ctx')]).toEqual([...dataKey]);
    });

    it('Azure Key Vault wraps with RSA-OAEP-256 and needs a client for older key versions', async () => {
        const client = { wrapKey: async (alg: string, key: Uint8Array) => ({ result: Buffer.from(key), keyID: `v1-${alg}` }), unwrapKey: async (_: string, key: Uint8Array) => ({ result: key }) };
        const provider = new AzureKeyVaultKeyProvider(client, { keyId: 'https://vault/keys/k/v2' });
        const wrapped = await provider.wrap(dataKey);
        expect(wrapped.keyId).toBe('v1-RSA-OAEP-256');
        await expect(provider.unwrap(wrapped.wrappedKey, 'https://vault/keys/k/v0')).rejects.toThrow(/clientFor/);
        expect([...await provider.unwrap(wrapped.wrappedKey, 'https://vault/keys/k/v2')]).toEqual([...dataKey]);
    });

    it('Vault Transit uses HTTPS, the token and associated data', async () => {
        expect(() => new VaultTransitKeyProvider({ address: 'http://vault.example.com', token: 't', keyName: 'k' })).toThrow(/HTTPS/);
        const requests: Array<{ url: string; init: RequestInit }> = [];
        const fetch = (async (url: string, init: RequestInit) => {
            requests.push({ url, init });
            const body = JSON.parse(String(init.body));
            const data = url.includes('/encrypt/') ? { ciphertext: `vault:v1:${body.plaintext}` } : { plaintext: body.ciphertext.slice('vault:v1:'.length) };
            return new Response(JSON.stringify({ data }), { status: 200 });
        }) as unknown as typeof globalThis.fetch;
        const provider = new VaultTransitKeyProvider({ address: 'https://vault.example.com:8200', token: async () => 's.token', keyName: 'events', namespace: 'eu', fetch });
        const wrapped = await provider.wrap(dataKey, 'ctx');
        expect([...await provider.unwrap(wrapped.wrappedKey, wrapped.keyId, 'ctx')]).toEqual([...dataKey]);
        expect(requests[0].url).toBe('https://vault.example.com:8200/v1/transit/encrypt/events');
        expect(requests[0].init.headers).toMatchObject({ 'x-vault-token': 's.token', 'x-vault-namespace': 'eu' });
        expect(JSON.parse(String(requests[0].init.body)).associated_data).toBe(Buffer.from('ctx').toString('base64'));
    });
});

describe('tenant separation (T-004, OPS-30/31)', () => {
    async function tenantStore(cacheService: never = new NoOpCacheService() as never) {
        let current: string | undefined;
        const { executor, audit } = await setup();
        const readModels = new MemoryReadModelStore();
        const store = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService, readModelStore: readModels,
            compliance: {
                mode: 'c5', allowLocalKeys: true, audit, keyStore: new SqlKeyStore(executor),
                keyProvider: new LocalKeyProvider({ keys: { k1: LocalKeyProvider.generateKey() } }), tenant: () => current,
            },
            projections: [{
                name: 'customers', collections: [{ name: 'customers', tenantColumn: 'tenant' }],
                handlers: { Registered: (e, ctx) => ctx.upsert('customers', { id: e.aggregate_id, tenant: e.metadata.tenant, name: e.payload.name }) },
            }],
        });
        const as = <T>(tenant: string | undefined, work: () => Promise<T>) => { current = tenant; return work().finally(() => { current = undefined; }); };
        return { store, audit, as };
    }

    it('denies another tenant and callers without a tenant, and audits it', async () => {
        const { store, audit, as } = await tenantStore();
        await as('acme', () => store.appendEvent(ev('Registered', 'c1', { name: SECRET }, { tenant: 'acme' })));
        expect((await as('acme', () => store.getAggregateEvents('c1', 'customer')))[0].payload).toEqual({ name: SECRET });

        await expect(as('globex', () => store.getAggregateEvents('c1', 'customer'))).rejects.toThrow(/Access denied/);
        await expect(as(undefined, () => store.getAggregateEvents('c1', 'customer'))).rejects.toThrow(/Access denied/);
        await expect(as(undefined, () => store.appendEvent(ev('Registered', 'c2', { name: 'x' })))).rejects.toThrow(/needs a tenant/);
        expect(audit.entries.filter(e => e.action === 'access.denied')).toHaveLength(2);
        expect(audit.entries.find(e => e.action === 'event.append')).toMatchObject({ tenant: 'acme' });
    });

    it('keeps tenants apart in read models and caches; projection workers see all tenants', async () => {
        const { store, as } = await tenantStore(new SharedCache() as never);
        await as('acme', () => store.appendEvent(ev('Registered', 'a1', { name: 'Acme customer' }, { tenant: 'acme' })));
        await as('globex', () => store.appendEvent(ev('Registered', 'g1', { name: 'Globex customer' }, { tenant: 'globex' })));
        await store.projections.catchUp();

        expect((await as('acme', () => store.readModels.find('customers', { filter: { tenant: 'globex' } }))).items.map(r => r.id)).toEqual(['a1']);
        expect(await as('acme', () => store.readModels.get('customers', 'g1'))).toBeNull();
        expect(await as('globex', () => store.readModels.get('customers', 'g1'))).toMatchObject({ name: 'Globex customer' });
        await expect(as(undefined, () => store.readModels.find('customers'))).rejects.toThrow(/Access denied/);

        // The cached stream of acme's aggregate is no shortcut for globex
        await as('acme', () => store.getAggregateEvents('a1', 'customer'));
        await expect(as('globex', () => store.getAggregateEvents('a1', 'customer'))).rejects.toThrow(/Access denied/);
    });

    it('binds the tenant to the ciphertext: a forged tenant marker fails the integrity check', async () => {
        const { executor } = await setup();
        let current: string | undefined = 'acme';
        const store = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(),
            compliance: { mode: 'c5', allowLocalKeys: true, audit: new MemoryAuditSink(), keyStore: new SqlKeyStore(executor), keyProvider: new LocalKeyProvider({ keys: { k: LocalKeyProvider.generateKey() } }), tenant: () => current },
        });
        await store.appendEvent(ev('Registered', 'c1', { name: SECRET }));
        const [row] = await executor.query<{ payload: string }>("SELECT payload FROM es_events WHERE aggregate_id = 'c1'");
        const envelope = JSON.parse(row.payload);
        const { createHash } = await import('node:crypto');
        envelope.tnt = createHash('sha256').update('es-tenant:globex').digest('hex');
        await executor.query("UPDATE es_events SET payload = ? WHERE aggregate_id = 'c1'", [JSON.stringify(envelope)]);
        current = 'globex';
        await expect(store.getAggregateEvents('c1', 'customer')).rejects.toThrow(IntegrityError);
    });
});

describe('log redaction (T-014, OPS-10/11)', () => {
    it('logs error names and codes only in the compliance mode, never quoted data', async () => {
        const logged: string[] = [];
        const logger = { warn: (m: string, c?: object) => { logged.push(`${m} ${JSON.stringify(c)}`); }, error: (m: string, c?: object) => { logged.push(`${m} ${JSON.stringify(c)}`); } };
        const failingCache = Object.assign(new SharedCache(), {
            get: async () => { throw Object.assign(new Error(`cache down while reading ${SECRET}`), { code: 'ECONNRESET' }); },
        });
        const { executor } = await setup();
        const store = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: failingCache as never, logger,
            readModelStore: new MemoryReadModelStore(),
            compliance: { mode: 'c5', allowLocalKeys: true, audit: new MemoryAuditSink(), keyStore: new SqlKeyStore(executor), keyProvider: new LocalKeyProvider({ keys: { k: LocalKeyProvider.generateKey() } }) },
            projections: [{ name: 'p', mode: 'async', collections: ['c'], handlers: { Registered: e => { throw new Error(`cannot index ${e.payload.name}`); } } }],
        });
        await store.appendEvent(ev('Registered', 'c1', { name: SECRET }));
        expect((await store.getAggregateEvents('c1', 'customer'))[0].payload).toEqual({ name: SECRET });
        store.projections.start({ intervalMs: 10 });
        await new Promise(resolve => setTimeout(resolve, 100));
        await store.projections.stop();

        expect(logged.some(l => l.includes('cache read failed') && l.includes('ECONNRESET'))).toBe(true);
        expect(logged.some(l => l.includes('projection p failed') && l.includes('"error":"Error"'))).toBe(true);
        expect(logged.join('\n')).not.toContain('Erika');
    });
});

describe('data key compromise (T-019, CRY-13)', () => {
    it('starts a new data key at once; old records stay readable, new ones use the new key', async () => {
        const { store, audit, raw } = await setup();
        await store.appendEvent(ev('Registered', 'c1', { name: 'before' }));
        const before = JSON.parse(raw('SELECT payload FROM es_events')[0].payload).kid;
        const rotated = await store.compliance!.rotateDataKey({ aggregateType: 'customer', aggregateId: 'c1' }, 'suspected leak INC-42');
        expect(rotated).not.toBe(before);
        await store.appendEvent(ev('Renamed', 'c1', { name: 'after' }));
        expect(raw('SELECT payload FROM es_events ORDER BY sequence_number').map(r => JSON.parse(r.payload).kid)).toEqual([before, rotated]);
        expect((await store.getAggregateEvents('c1', 'customer')).map(e => e.payload.name)).toEqual(['before', 'after']);
        expect(audit.entries.find(e => e.action === 'key.create' && e.detail?.includes('INC-42'))).toMatchObject({ keyId: rotated });
    });
});

describe('audit trail store, chain anchor and monitoring (T-015, T-018, OPS-14/17, PSS-04)', () => {
    it('continues the hash chain across restarts and detects a changed stored entry', async () => {
        const { db, executor } = await setup();
        const make = () => new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(),
            compliance: { mode: 'c5', allowLocalKeys: true, keyStore: new SqlKeyStore(executor), audit: new HashChainedAuditSink(new SqlAuditSink(executor)),
                keyProvider: new LocalKeyProvider({ keys: { k: 'tQJ0dI5Y4y2l8x2p3iFq3b6c5U7q8p9r0s1t2u3v4w8=' } }) },
        });
        await make().appendEvent(ev('Registered', 'c1', { name: SECRET }));
        const restarted = make(); // new process: the chain continues from the newest stored entry
        await restarted.appendEvent(ev('Renamed', 'c1', { name: 'x' }));
        expect(await restarted.compliance!.verifyAuditTrail()).toMatchObject({ brokenAt: -1 });
        const { entries } = await restarted.compliance!.verifyAuditTrail();
        expect(entries).toBeGreaterThanOrEqual(4);

        const [row] = db.prepare("SELECT seq, entry FROM es_audit WHERE action = 'event.append' ORDER BY seq LIMIT 1").all() as Array<{ seq: number; entry: string }>;
        db.prepare('UPDATE es_audit SET entry = ? WHERE seq = ?').run(JSON.stringify({ ...JSON.parse(row.entry), actor: 'mallory' }), row.seq);
        expect((await restarted.compliance!.verifyAuditTrail()).brokenAt).toBe(row.seq - 1);
        expect(JSON.stringify(db.prepare('SELECT entry FROM es_audit').all())).not.toContain('Erika');
    });

    it('fails the operation and calls onAuditFailure when the audit trail is unavailable', async () => {
        const { executor, keyProvider } = await setup();
        const failures: string[] = [];
        const store = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(),
            compliance: { mode: 'c5', allowLocalKeys: true, keyProvider, keyStore: new SqlKeyStore(executor),
                audit: { record: () => { throw new Error('SIEM down'); } }, onAuditFailure: (_, entry) => failures.push(entry.action) },
        });
        await expect(store.appendEvent(ev('Registered', 'c1', { name: SECRET }))).rejects.toThrow(/Audit trail unavailable/);
        expect(failures.length).toBeGreaterThan(0);
    });

    it('lets each tenant query only its own audit entries', async () => {
        const { executor } = await setup();
        let current: string | undefined;
        const store = new EventStore({
            eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
            snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(),
            compliance: { mode: 'c5', allowLocalKeys: true, tenant: () => current, keyStore: new SqlKeyStore(executor), audit: new SqlAuditSink(executor),
                keyProvider: new LocalKeyProvider({ keys: { k: LocalKeyProvider.generateKey() } }) },
        });
        current = 'acme'; await store.appendEvent(ev('Registered', 'a1', { name: 'a' }));
        current = 'globex'; await store.appendEvent(ev('Registered', 'g1', { name: 'g' }));
        current = 'acme';
        const own = await store.compliance!.queryAudit({ tenant: 'globex' });
        expect(own.length).toBeGreaterThan(0);
        expect(own.every(e => e.tenant === 'acme')).toBe(true);
        expect((await store.compliance!.queryAudit({ aggregate: { type: 'customer', id: 'a1' } })).map(e => e.action)).toContain('event.append');
        current = undefined;
        await expect(store.compliance!.queryAudit()).rejects.toThrow(/needs a tenant/);
    });
});

describe('export integrity (T-020, PI-01)', () => {
    it('signs exports with an HMAC and rejects changed ones', async () => {
        const { store } = await setup();
        await store.appendEvents([ev('Registered', 'c1', { name: SECRET }), ev('Renamed', 'c1', { name: 'x' })]);
        const exported = await store.compliance!.exportAggregate('c1', 'customer');
        expect(exported.integrity).toMatchObject({ algorithm: 'HMAC-SHA-256', mac: expect.stringMatching(/^[0-9a-f]{64}$/) });
        expect(await store.compliance!.verifyExport(structuredClone(exported))).toBe(true);

        const changed = structuredClone(exported);
        changed.events[0].payload.name = 'Someone else';
        expect(await store.compliance!.verifyExport(changed)).toBe(false);
        expect(await store.compliance!.verifyExport({ ...structuredClone(exported), events: exported.events.slice(1) })).toBe(false);
    });
});
