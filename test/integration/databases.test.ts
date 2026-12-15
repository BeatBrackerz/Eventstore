/**
 * The backend contract against real databases. Each suite runs when its connection is configured:
 *   EVENTSTORE_IT_PG_URL         postgres://user:pass@host:5432/db
 *   EVENTSTORE_IT_MYSQL_URL      mysql://user:pass@host:3306/db
 *   EVENTSTORE_IT_MSSQL_URL      Server=host,1433;Database=db;User Id=sa;Password=...;Encrypt=false
 *   EVENTSTORE_IT_MONGO_URL      mongodb://host:27017/?replicaSet=rs0 (transactions need a replica set)
 *   EVENTSTORE_IT_COUCHDB_URL    http://admin:pass@host:5984
 *   EVENTSTORE_IT_DYNAMODB_URL   http://host:8000 (DynamoDB Local)
 *   EVENTSTORE_IT_FIRESTORE_HOST host:8080 (Firestore emulator)
 *   EVENTSTORE_IT_REDIS_URL      redis://host:6379
 * With EVENTSTORE_IT_DATABASES_REQUIRED=true a missing connection fails instead of skipping.
 */
import {backendContract, type Backend} from '../support/contract.js';
import {
    ensureSqlSchema,
    type SqlExecutor,
    SqlEventRepository,
    SqlAuditSink,
    SqlKeyStore,
    SqlReadModelStore,
    SqlSequenceRepository,
    SqlSnapshotRepository,
} from '../../src/index.js';

const env = process.env;
const required = env.EVENTSTORE_IT_DATABASES_REQUIRED === 'true';
const when = <T>(value: string | undefined, setup: (value: string) => Promise<T>) => value || required ? () => setup(value!) : undefined;

const DROP = ['es_events', 'es_streams', 'es_log', 'es_snapshots', 'es_projections', 'es_keys', 'es_audit', 'es_it_orders'];

async function sqlBackend(executor: SqlExecutor, ordersDdl: string, close: () => Promise<void>): Promise<Backend> {
    for (const table of DROP) await executor.query(`DROP TABLE IF EXISTS ${table}`);
    await ensureSqlSchema(executor);
    await ensureSqlSchema(executor);
    await executor.query(ordersDdl);
    return {
        eventRepository: new SqlEventRepository(executor),
        sequenceRepository: new SqlSequenceRepository(executor),
        snapshotRepository: new SqlSnapshotRepository(executor),
        readModelStore: new SqlReadModelStore(executor),
        keyStore: new SqlKeyStore(executor),
        auditSink: new SqlAuditSink(executor),
        close,
    };
}

backendContract('PostgreSQL (pg)', when(env.EVENTSTORE_IT_PG_URL, async url => {
    const {default: pg} = await import('pg');
    const {pgExecutor} = await import('../../src/index.js');
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    return sqlBackend(pgExecutor(pool), 'CREATE TABLE es_it_orders (id TEXT PRIMARY KEY, status TEXT, items INTEGER, total NUMERIC)', () => pool.end());
}));

backendContract('MySQL (mysql2)', when(env.EVENTSTORE_IT_MYSQL_URL, async url => {
    const mysql = await import('mysql2/promise');
    const {mysqlExecutor} = await import('../../src/index.js');
    // Test servers run without TLS: accept the server's key for caching_sha2_password (never do this over a network you do not trust)
    const pool = mysql.createPool({ uri: url, connectionLimit: 10, allowPublicKeyRetrieval: true });
    return sqlBackend(mysqlExecutor(pool), 'CREATE TABLE es_it_orders (id VARCHAR(100) PRIMARY KEY, status TEXT, items INT, total DECIMAL(12, 2))', () => pool.end());
}));

backendContract('SQL Server (mssql)', when(env.EVENTSTORE_IT_MSSQL_URL, async url => {
    const {default: mssql} = await import('mssql');
    const {mssqlExecutor} = await import('../../src/index.js');
    const pool = await new mssql.ConnectionPool(url).connect();
    return sqlBackend(mssqlExecutor(pool), 'CREATE TABLE es_it_orders (id NVARCHAR(100) PRIMARY KEY, status NVARCHAR(50), items INT, total DECIMAL(12, 2))', () => pool.close());
}));

backendContract('Redis Streams (ioredis)', when(env.EVENTSTORE_IT_REDIS_URL, async url => {
    const {Redis} = await import('ioredis');
    const {RedisKeyStore, RedisEventRepository, RedisSequenceRepository, RedisSnapshotRepository} = await import('../../src/index.js');
    const redis = new Redis(url);
    const options = { keyPrefix: `{es-it-${Date.now()}}:` };
    return {
        eventRepository: new RedisEventRepository(redis, options),
        sequenceRepository: new RedisSequenceRepository(redis, options),
        snapshotRepository: new RedisSnapshotRepository(redis, options),
        keyStore: new RedisKeyStore(redis, options),
        close: async () => { redis.disconnect(); },
    };
}));

backendContract('MongoDB (mongodb)', when(env.EVENTSTORE_IT_MONGO_URL, async url => {
    const {MongoClient} = await import('mongodb');
    const {ensureMongoIndexes, MongoKeyStore, MongoEventRepository, MongoReadModelStore, MongoSequenceRepository, MongoSnapshotRepository} = await import('../../src/index.js');
    const client = await new MongoClient(url).connect();
    const options = { database: `es_it_${Date.now()}` };
    await ensureMongoIndexes(client, options);
    return {
        eventRepository: new MongoEventRepository(client, options),
        sequenceRepository: new MongoSequenceRepository(client, options),
        snapshotRepository: new MongoSnapshotRepository(client, options),
        readModelStore: new MongoReadModelStore(client, options),
        keyStore: new MongoKeyStore(client, options),
        close: async () => { await client.db(options.database).dropDatabase(); await client.close(); },
    };
}));

backendContract('CouchDB (nano)', when(env.EVENTSTORE_IT_COUCHDB_URL, async url => {
    const {default: nano} = await import('nano');
    const {CouchDbKeyStore, CouchDbEventRepository, CouchDbSequenceRepository, CouchDbSnapshotRepository} = await import('../../src/index.js');
    const server = nano(url);
    const name = `es_it_${Date.now()}`;
    await server.db.create(name);
    const db = server.use(name);
    return {
        eventRepository: new CouchDbEventRepository(db),
        sequenceRepository: new CouchDbSequenceRepository(db),
        snapshotRepository: new CouchDbSnapshotRepository(db),
        keyStore: new CouchDbKeyStore(db),
        close: async () => { await server.db.destroy(name); },
    };
}), { projections: false });

backendContract('DynamoDB (@aws-sdk/lib-dynamodb)', when(env.EVENTSTORE_IT_DYNAMODB_URL, async endpoint => {
    const {CreateTableCommand, DeleteTableCommand, DynamoDBClient} = await import('@aws-sdk/client-dynamodb');
    const {DynamoDBDocument} = await import('@aws-sdk/lib-dynamodb');
    const {DynamoDbKeyStore, DynamoDbEventRepository, DynamoDbSequenceRepository, DynamoDbSnapshotRepository, dynamoDbTableDefinition} = await import('../../src/index.js');
    const client = new DynamoDBClient({ endpoint, region: 'eu-central-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });
    const options = { tableName: `es_it_${Date.now()}` };
    await client.send(new CreateTableCommand(dynamoDbTableDefinition(options.tableName)));
    const db = DynamoDBDocument.from(client);
    return {
        eventRepository: new DynamoDbEventRepository(db, options),
        sequenceRepository: new DynamoDbSequenceRepository(db, options),
        snapshotRepository: new DynamoDbSnapshotRepository(db, options),
        keyStore: new DynamoDbKeyStore(db, options),
        close: async () => { await client.send(new DeleteTableCommand({ TableName: options.tableName })); client.destroy(); },
    };
}));

backendContract('Firestore (@google-cloud/firestore)', when(env.EVENTSTORE_IT_FIRESTORE_HOST, async host => {
    process.env.FIRESTORE_EMULATOR_HOST = host;
    const {Firestore} = await import('@google-cloud/firestore');
    const {FirestoreKeyStore, FirestoreEventRepository, FirestoreSequenceRepository, FirestoreSnapshotRepository} = await import('../../src/index.js');
    const db = new Firestore({ projectId: 'es-it' });
    const options = { collectionPrefix: `es_it_${Date.now()}_` };
    return {
        eventRepository: new FirestoreEventRepository(db, options),
        sequenceRepository: new FirestoreSequenceRepository(db, options),
        snapshotRepository: new FirestoreSnapshotRepository(db, options),
        keyStore: new FirestoreKeyStore(db, options),
        close: () => db.terminate(),
    };
}));
