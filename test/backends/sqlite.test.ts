import {DatabaseSync} from 'node:sqlite';
import {describe, expect, it} from 'vitest';
import {createCouchDbEventStore, createRedisEventStore, createSqlEventStore, ensureSqlSchema, MemoryReadModelStore, sqliteExecutor, SqlEventRepository, SqlAuditSink, SqlKeyStore, SqlReadModelStore, SqlSequenceRepository, SqlSnapshotRepository} from '../../src/index.js';
import {backendContract} from '../support/contract.js';

backendContract('SQLite (node:sqlite)', async () => {
    const db = new DatabaseSync(':memory:');
    const executor = sqliteExecutor(db);
    await ensureSqlSchema(executor);
    await ensureSqlSchema(executor); // idempotent
    await executor.query('CREATE TABLE es_it_orders (id TEXT PRIMARY KEY, status TEXT, items INTEGER, total NUMERIC)');
    return {
        eventRepository: new SqlEventRepository(executor),
        sequenceRepository: new SqlSequenceRepository(executor),
        snapshotRepository: new SqlSnapshotRepository(executor),
        readModelStore: new SqlReadModelStore(executor),
        keyStore: new SqlKeyStore(executor),
        auditSink: new SqlAuditSink(executor),
        close: async () => db.close(),
    };
});

describe('database factories', () => {
    it('creates a SQL event store with read models in the same database', async () => {
        const executor = sqliteExecutor(new DatabaseSync(':memory:'));
        await ensureSqlSchema(executor);
        await executor.query('CREATE TABLE counters (id TEXT PRIMARY KEY, n INTEGER)');
        const store = createSqlEventStore({
            executor,
            projections: [{ name: 'counters', collections: ['counters'], handlers: { Ticked: (e, ctx) => ctx.increment('counters', e.aggregate_id, { n: 1 }) } }],
        });
        await store.appendEvents([{ type: 'Ticked', aggregate_id: 'a', aggregate_type: 'clock', created_by: 'u' }, { type: 'Ticked', aggregate_id: 'a', aggregate_type: 'clock', created_by: 'u' }]);
        expect(await store.readModels.get('counters', 'a')).toEqual({ id: 'a', n: 2 });
    });

    it('requires a read model store for projections where the database keeps none', () => {
        const projections = [{ name: 'p', collections: ['c'], handlers: { X: () => undefined } }];
        expect(() => createRedisEventStore({ client: { call: async () => null }, projections })).toThrow(/readModelStore/);
        expect(() => createCouchDbEventStore({ db: {} as never, ...({ projections } as object) })).toThrow(/does not support projections/);
        expect(createRedisEventStore({ client: { call: async () => null }, projections, readModelStore: new MemoryReadModelStore() })).toBeDefined();
    });

    it('rejects identifiers that are not plain names', async () => {
        const executor = sqliteExecutor(new DatabaseSync(':memory:'));
        const store = new SqlReadModelStore(executor);
        await expect(store.find({ name: 'x"; DROP TABLE es_events; --' }, {})).rejects.toThrow(/Invalid SQL identifier/);
        await expect(store.find({ name: 'es_events' }, {})).rejects.toThrow(/not a read model table/);
        await expect(store.find({ name: 'orders' }, { sort: [{ field: 'id desc, (select 1)' }] })).rejects.toThrow(/Invalid SQL identifier/);
    });
});
