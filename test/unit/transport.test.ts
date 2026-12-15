import pg from 'pg';
import mysql from 'mysql2/promise';
import mssql from 'mssql';
import {Redis} from 'ioredis';
import {MongoClient} from 'mongodb';
import nano from 'nano';
import {createClient} from '@supabase/supabase-js';
import {describe, expect, it} from 'vitest';
import {
    CouchDbEventRepository,
    EventStore,
    LocalKeyProvider,
    MemoryAuditSink,
    MemoryKeyStore,
    MongoEventRepository,
    mssqlExecutor,
    mysqlExecutor,
    NoOpCacheService,
    pgExecutor,
    RedisCacheService,
    SqlEventRepository,
    SqlSequenceRepository,
    SqlSnapshotRepository,
    SupabaseEventRepository,
    VaultTransitKeyProvider,
} from '../../src/index.js';

// Clients are only constructed: nothing connects
describe('transport security (T-016, CRY-04/COS-08)', () => {
    it('reports how each driver reaches its service', () => {
        const info = (x: { transport?(): unknown }) => x.transport!();
        expect(info(new SqlEventRepository(pgExecutor(new pg.Pool({ connectionString: 'postgres://u:p@db.example.com/x' }))))).toMatchObject({ encrypted: false, host: 'db.example.com' });
        expect(info(new SqlEventRepository(pgExecutor(new pg.Pool({ connectionString: 'postgres://u:p@db.example.com/x?sslmode=verify-full' }))))).toMatchObject({ encrypted: true });
        expect(info(new SqlEventRepository(pgExecutor(new pg.Pool({ host: 'db.example.com', ssl: { rejectUnauthorized: false } }))))).toMatchObject({ encrypted: false });
        expect(info(new SqlEventRepository(mysqlExecutor(mysql.createPool({ uri: 'mysql://u:p@db.example.com/x', ssl: {} }))))).toMatchObject({ encrypted: true, host: 'db.example.com' });
        expect(info(new SqlEventRepository(mysqlExecutor(mysql.createPool({ uri: 'mysql://u:p@db.example.com/x' }))))).toMatchObject({ encrypted: false });
        expect(info(new SqlEventRepository(mssqlExecutor(new mssql.ConnectionPool('Server=sql.example.com;Database=x;User Id=u;Password=p;Encrypt=true'))))).toMatchObject({ encrypted: true });
        expect(info(new SqlEventRepository(mssqlExecutor(new mssql.ConnectionPool('Server=sql.example.com;Database=x;User Id=u;Password=p;Encrypt=true;TrustServerCertificate=true'))))).toMatchObject({ encrypted: false });
        expect(info(new RedisCacheService(new Redis('rediss://cache.example.com:6380', { lazyConnect: true })))).toMatchObject({ encrypted: true });
        expect(info(new RedisCacheService(new Redis('redis://cache.example.com', { lazyConnect: true })))).toMatchObject({ encrypted: false });
        expect(info(new MongoEventRepository(new MongoClient('mongodb+srv://u:p@cluster0.example.net/x')))).toMatchObject({ encrypted: true, host: 'cluster0.example.net' });
        expect(info(new MongoEventRepository(new MongoClient('mongodb://db.example.com:27017/x')))).toMatchObject({ encrypted: false, host: 'db.example.com' });
        expect(info(new CouchDbEventRepository(nano('http://couch.example.com').use('x')))).toMatchObject({ encrypted: false });
        expect(info(new SupabaseEventRepository(createClient('https://abc.supabase.co', 'key')))).toMatchObject({ encrypted: true, host: 'abc.supabase.co' });
        expect(info(new VaultTransitKeyProvider({ address: 'https://vault.example.com', token: 't', keyName: 'k' }))).toMatchObject({ encrypted: true });
    });

    function c5Store(pool: pg.Pool, allowInsecureTransport = false) {
        const executor = pgExecutor(pool);
        const audit = new MemoryAuditSink();
        return {
            audit,
            create: () => new EventStore({
                eventRepository: new SqlEventRepository(executor), sequenceRepository: new SqlSequenceRepository(executor),
                snapshotRepository: new SqlSnapshotRepository(executor), cacheService: new NoOpCacheService(),
                compliance: { mode: 'c5', allowLocalKeys: true, allowInsecureTransport, audit, keyStore: new MemoryKeyStore(), keyProvider: new LocalKeyProvider({ keys: { k: LocalKeyProvider.generateKey() } }) },
            }),
        };
    }

    it('refuses to start the C5 mode over unencrypted connections to other hosts', () => {
        expect(() => c5Store(new pg.Pool({ connectionString: 'postgres://u:p@db.example.com/x' })).create()).toThrow(/unencrypted connections.*PostgreSQL \(pg\) at db\.example\.com/);
        expect(() => c5Store(new pg.Pool({ connectionString: 'postgres://u:p@db.example.com/x?sslmode=verify-full' })).create()).not.toThrow();
        expect(() => c5Store(new pg.Pool({ connectionString: 'postgres://u:p@localhost/x' })).create()).not.toThrow();
    });

    it('allows them only explicitly, and audits it', async () => {
        const { create, audit } = c5Store(new pg.Pool({ connectionString: 'postgres://u:p@db.example.com/x' }), true);
        const store = create();
        await store.compliance!.rotateKeyEncryptionKeys(); // any audited operation flushes the warnings
        await store.compliance!.erase({ scope: 'nothing' });
        expect(audit.entries[0]).toMatchObject({ action: 'config.warning', detail: expect.stringMatching(/LocalKeyProvider/) });
        expect(audit.entries[1]).toMatchObject({ action: 'config.warning', detail: expect.stringMatching(/Unencrypted connections allowed.*db\.example\.com/) });
    });
});
