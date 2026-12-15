import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {
    type CreateEventInput,
    EventStore,
    type IEventRepository,
    type IReadModelStore,
    type ISequenceRepository,
    type ISnapshotRepository,
    type IKeyStore,
    type IAuditSink,
    HashChainedAuditSink,
    verifyAuditChain,
    LocalKeyProvider,
    MemoryAuditSink,
    MemoryReadModelStore,
    NoOpCacheService,
    type ProjectionDefinition,
    START_POSITION,
} from '../../src/index.js';

export interface Backend {
    eventRepository: IEventRepository;
    sequenceRepository: ISequenceRepository;
    snapshotRepository: ISnapshotRepository;
    /** A store for read models in the same database, if the backend has one */
    readModelStore?: IReadModelStore;
    /** Store of wrapped data keys (compliance mode) in the same database */
    keyStore?: IKeyStore;
    /** Audit trail in the same database */
    auditSink?: IAuditSink;
    close?(): Promise<void>;
}

let run = 0;

/**
 * The behaviour every event store backend must show. `setup` starts from empty tables/collections
 * (or is given unique aggregate ids by the tests); read model tables `es_it_orders` (key id, columns
 * status text, items int, total numeric) must exist for backends with a read model store.
 */
export function backendContract(name: string, setup: (() => Promise<Backend>) | undefined, options: { projections?: boolean } = {}) {
    const projections = options.projections !== false;
    describe.skipIf(!setup)(`${name} backend`, { timeout: 30_000 }, () => {
        let backend: Backend;
        let store: EventStore;
        const prefix = `c${Date.now().toString(36)}${run++}`;
        const id = (n: number | string) => `${prefix}-${n}`;
        const ev = (type: string, aggregateId: string, payload: Record<string, unknown> = {}, aggregateType = 'order'): CreateEventInput =>
            ({ type, aggregate_id: aggregateId, aggregate_type: aggregateType, created_by: 'user-1', payload, metadata: { source: 'test' } });

        beforeAll(async () => {
            backend = await setup!();
            store = new EventStore({ ...backend, cacheService: new NoOpCacheService() });
        }, 60_000);
        afterAll(async () => { await backend?.close?.(); });

        it('appends atomically with gap-free sequence numbers per aggregate', async () => {
            const a = id('a'), b = id('b');
            const first = await store.appendEvents([ev('Created', a, { n: 1 }), ev('Created', b), ev('Changed', a, { n: 2, nested: { x: [1, 'y'] } })]);
            expect(first.map(e => [e.aggregate_id, e.sequence_number])).toEqual([[a, 1], [b, 1], [a, 2]]);
            const single = await store.appendEvent(ev('Changed', a));
            expect(single.sequence_number).toBe(3);
            expect(single.id).toMatch(/^[0-9a-f-]{36}$/);

            const stream = await store.getAggregateEvents(a, 'order');
            expect(stream.map(e => e.sequence_number)).toEqual([1, 2, 3]);
            expect(stream[1]).toMatchObject({ type: 'Changed', payload: { n: 2, nested: { x: [1, 'y'] } }, metadata: { source: 'test' }, created_by: 'user-1', version: 1 });
            expect(Number.isNaN(Date.parse(stream[0].created_at))).toBe(false);
            expect(await store.getCurrentSequenceNumber(a, 'order')).toBe(3);
            expect((await store.getLatestEvent(a, 'order'))?.sequence_number).toBe(3);
            expect((await store.queryEvents({ aggregate_id: a, aggregate_type: 'order', from_sequence: 2, order: 'desc' })).map(e => e.sequence_number)).toEqual([3, 2]);
            expect((await store.getEventsByType('Changed', 100)).filter(e => e.aggregate_id === a)).toHaveLength(2);
        });

        it('serializes concurrent appends to one aggregate', async () => {
            const a = id('concurrent');
            await Promise.all(Array.from({ length: 8 }, (_, i) => store.appendEvents([ev('Tick', a, { i }), ev('Tick', a, { i })])));
            const stream = await store.getAggregateEvents(a, 'order');
            expect(stream.map(e => e.sequence_number)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
        });

        it('stores, finds and prunes snapshots', async () => {
            const a = id('snap');
            await store.appendEvents([ev('Created', a), ev('Changed', a), ev('Changed', a)]);
            for (const sequence of [1, 2, 3]) await store.createSnapshot({ aggregate_id: a, aggregate_type: 'order', sequence_number: sequence, state: { sequence, list: [sequence] } });
            expect((await store.getLatestSnapshot(a, 'order'))?.state).toEqual({ sequence: 3, list: [3] });
            expect((await store.getSnapshotAtSequence(a, 'order', 2))?.sequence_number).toBe(2);
            expect(await store.getSnapshotAtSequence(a, 'order', 0)).toBeNull();
            expect(await store.pruneSnapshots(a, 'order', 1)).toBe(2);
            expect((await store.getLatestSnapshot(a, 'order'))?.sequence_number).toBe(3);

            // Replays start from the latest snapshot
            const replayed = await store.replayEvents(a, 'order', { initialState: { sequence: 0, list: [] as number[] }, applyEvent: s => s });
            expect(replayed).toEqual({ sequence: 3, list: [3] });
        });

        it.runIf(projections)('reads all events in commit order', async () => {
            let before = START_POSITION;
            for (let page = await store.readAll(before, { limit: 1000 }); ; page = await store.readAll(before, { limit: 1000 })) {
                before = page.next;
                if (page.done) break;
            }
            const a = id('log1'), b = id('log2');
            await store.appendEvents([ev('Created', a), ev('Created', b, {}, 'invoice')]);
            await store.appendEvent(ev('Changed', a));

            const all = await store.readAll(before, { limit: 10 });
            expect(all.events.map(e => [e.aggregate_id, e.type])).toEqual([[a, 'Created'], [b, 'Created'], [a, 'Changed']]);
            expect(all.done).toBe(true);
            const positions = all.events.map(e => e.global_position!);
            expect([...positions].sort((x, y) => x - y)).toEqual(positions);

            const paged = await store.readAll(before, { limit: 2 });
            expect(paged.events).toHaveLength(2);
            expect(paged.done).toBe(false);
            const rest = await store.readAll(paged.next, { limit: 2 });
            expect(rest.events.map(e => e.type)).toEqual(['Changed']);

            const filtered = await store.readAll(before, { limit: 10, aggregateTypes: ['invoice'] });
            expect(filtered.events.map(e => e.aggregate_id)).toEqual([b]);
            expect(filtered.done).toBe(true);
            expect(filtered.next.globalPosition).toBeGreaterThanOrEqual(positions[2]);
        });

        it.runIf(projections)('keeps read models up to date exactly once', async () => {
            const readModels = backend.readModelStore ?? new MemoryReadModelStore();
            const collection = backend.readModelStore ? 'es_it_orders' : 'orders';
            const definition: ProjectionDefinition = {
                name: `orders-${prefix}`,
                collections: [{ name: collection, search: { fields: ['status'] } }],
                aggregateTypes: ['shop'],
                handlers: {
                    Created: (e, ctx) => ctx.upsert(collection, { id: e.aggregate_id, status: 'open', items: 0, total: 0 }),
                    Added: (e, ctx) => ctx.increment(collection, e.aggregate_id, { items: 1, total: e.payload.price }),
                    Paid: (e, ctx) => ctx.upsert(collection, { id: e.aggregate_id, status: 'paid' }),
                    Removed: (e, ctx) => ctx.delete(collection, e.aggregate_id),
                },
            };
            const projected = new EventStore({ ...backend, cacheService: new NoOpCacheService(), readModelStore: readModels, projections: [definition] });
            const [o1, o2, o3] = [id('o1'), id('o2'), id('o3')];
            await projected.appendEvents([ev('Created', o1, {}, 'shop'), ev('Added', o1, { price: 10 }, 'shop'), ev('Added', o1, { price: 5.5 }, 'shop')]);
            await projected.appendEvents([ev('Created', o2, {}, 'shop'), ev('Paid', o2, {}, 'shop'), ev('Created', o3, {}, 'shop'), ev('Removed', o3, {}, 'shop')]);
            await projected.projections.catchUp();

            const row = await projected.readModels.get<Record<string, unknown>>(collection, o1);
            expect(row).toMatchObject({ id: o1, status: 'open' });
            expect(Number(row!.items)).toBe(2);
            expect(Number(row!.total)).toBe(15.5);
            expect(await projected.readModels.get(collection, o3)).toBeNull();

            const paid = await projected.readModels.find<Record<string, unknown>>(collection, { filter: { status: 'paid', id: { in: [o1, o2] } }, count: true });
            expect(paid).toMatchObject({ items: [{ id: o2, status: 'paid' }], total: 1 });
            const searched = await projected.readModels.find<Record<string, unknown>>(collection, { search: 'PAI', filter: { id: { in: [o1, o2, o3] } } });
            expect(searched.items.map(r => r.id)).toEqual([o2]);
            const sorted = await projected.readModels.find<Record<string, unknown>>(collection, { filter: { id: { in: [o1, o2] } }, sort: [{ field: 'id', order: 'desc' }], limit: 1, offset: 1 });
            expect(sorted.items.map(r => r.id)).toEqual([o1]);

            // A second process replaying the same batch changes nothing
            const checkpoint = await readModels.getCheckpoint(definition.name);
            expect(await readModels.commit({ projection: definition.name, version: 1, expected: START_POSITION, next: checkpoint!.position, changes: [] })).toBe(false);
            await projected.projections.catchUp();
            expect(Number((await projected.readModels.get<Record<string, unknown>>(collection, o1))!.items)).toBe(2);
        });

        it('stores, finds, re-wraps and shreds data keys', async () => {
            const keys = backend.keyStore;
            if (!keys) return;
            const run6 = randomUUID().slice(0, 8);
            const scope = `${prefix}`.padEnd(64, '0').slice(0, 64), other = `${prefix}x`.padEnd(64, '1').slice(0, 64);
            const key = (n: number, s = scope) => ({ keyId: `${run6}-0000-4000-8000-${String(n).padStart(12, '0')}`, scope: s, wrappedKey: `w${n}`, kekId: 'k1', createdAt: new Date(Date.UTC(2026, 0, n)).toISOString() });
            await keys.create(key(1));
            await keys.create(key(2));
            await keys.create(key(3, other));
            expect(await keys.get(key(1).keyId)).toEqual(key(1));
            expect((await keys.findLatest(scope))?.keyId).toBe(key(2).keyId);
            await keys.update({ ...key(1), wrappedKey: 'rewrapped', kekId: 'k2' });
            expect(await keys.get(key(1).keyId)).toMatchObject({ wrappedKey: 'rewrapped', kekId: 'k2' });
            const listed: string[] = [];
            for (let after: string | undefined, page; (page = await keys.list(after, 2)).length; after = page.at(-1)!.keyId) listed.push(...page.map(k => k.keyId));
            expect(listed).toEqual(expect.arrayContaining([key(1).keyId, key(2).keyId, key(3).keyId]));
            expect([...listed].sort()).toEqual(listed);
            expect(await keys.deleteScope(scope)).toBe(2);
            expect(await keys.get(key(1).keyId)).toBeNull();
            expect(await keys.findLatest(scope)).toBeNull();
            expect((await keys.findLatest(other))?.keyId).toBe(key(3).keyId);
        });

        it('runs in C5 mode: encrypted at rest, verified on read, crypto-shredded', async () => {
            if (!backend.keyStore) return;
            const audit = new MemoryAuditSink();
            const c5 = new EventStore({
                ...backend, cacheService: new NoOpCacheService(),
                compliance: { mode: 'c5', allowLocalKeys: true, keyProvider: new LocalKeyProvider({ keys: { k1: LocalKeyProvider.generateKey() } }), keyStore: backend.keyStore, audit },
            });
            const a = id('c5');
            await c5.appendEvents([ev('Created', a, { name: 'Erika Mustermann' }), ev('Changed', a, { name: 'Erika M.' })]);
            await c5.createSnapshot({ aggregate_id: a, aggregate_type: 'order', sequence_number: 2, state: { name: 'Erika M.' } });

            const raw = await backend.eventRepository.findEventsByAggregate(a, 'order');
            expect(JSON.stringify(raw)).not.toContain('Erika');
            expect(JSON.stringify(await backend.snapshotRepository.findLatestSnapshot(a, 'order'))).not.toContain('Erika');
            expect((await c5.getAggregateEvents(a, 'order')).map(e => e.payload.name)).toEqual(['Erika Mustermann', 'Erika M.']);
            expect((await c5.getLatestSnapshot(a, 'order'))?.state).toEqual({ name: 'Erika M.' });

            await c5.compliance!.shred({ aggregateType: 'order', aggregateId: a });
            expect((await c5.getAggregateEvents(a, 'order')).map(e => e.metadata.es_shredded)).toEqual([true, true]);
            expect(await c5.getLatestSnapshot(a, 'order')).toBeNull();
            expect(await c5.compliance!.verifyAggregate(a, 'order')).toMatchObject({ events: 2, shredded: 2, failures: [] });
            expect(JSON.stringify(audit.entries)).not.toContain('Erika');
        });

        it('keeps a queryable, chained audit trail', async () => {
            if (!backend.auditSink) return;
            const sink = new HashChainedAuditSink(backend.auditSink);
            const a = id('audit');
            const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString();
            await sink.record({ at: at(1), action: 'event.append', outcome: 'success', tenant: prefix, aggregates: [{ type: 'order', id: a }], count: 1 });
            await sink.record({ at: at(2), action: 'event.read', outcome: 'success', tenant: prefix, aggregates: [{ type: 'order', id: `${a}x` }], count: 2 });
            await sink.record({ at: at(3), action: 'data.export', outcome: 'success', tenant: `${prefix}-other`, aggregates: [{ type: 'order', id: a }] });

            const own = await backend.auditSink.query!({ tenant: prefix });
            expect(own.map(e => e.action)).toEqual(['event.append', 'event.read']);
            expect((await backend.auditSink.query!({ aggregate: { type: 'order', id: a } })).map(e => e.action)).toEqual(['event.append', 'data.export']);
            expect((await backend.auditSink.query!({ tenant: prefix, from: at(2) })).map(e => e.action)).toEqual(['event.read']);
            expect((await backend.auditSink.query!({ tenant: prefix, after: own[0].hash })).map(e => e.action)).toEqual(['event.read']);

            const restarted = new HashChainedAuditSink(backend.auditSink); // continues from the stored chain
            await restarted.record({ at: at(4), action: 'key.shred', outcome: 'success', tenant: prefix });
            const mine = await backend.auditSink.query!({ tenant: prefix });
            expect(mine.at(-1)!.prevHash).toBe((await backend.auditSink.query!({}))[(await backend.auditSink.query!({})).length - 2].hash);
            expect(verifyAuditChain(await backend.auditSink.query!({}))).toBe(-1);
        });
    });
}
