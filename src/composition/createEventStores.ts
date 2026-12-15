import {EventStoreError} from "../domain/index.js";
import type {RedisClientLike} from "../adapters/redis/index.js";
import type {IEventRepository, ILogger, IReadModelStore, ISequenceRepository, ISnapshotRepository} from "../ports/index.js";
import {CouchDbEventRepository, type CouchDbLike, CouchDbSequenceRepository, CouchDbSnapshotRepository} from "../adapters/couchdb/index.js";
import {
    type DynamoDbAdapterOptions,
    type DynamoDbDocumentLike,
    DynamoDbEventRepository,
    DynamoDbSequenceRepository,
    DynamoDbSnapshotRepository,
} from "../adapters/dynamodb/index.js";
import {
    type FirestoreAdapterOptions,
    FirestoreEventRepository,
    type FirestoreLike,
    FirestoreSequenceRepository,
    FirestoreSnapshotRepository,
} from "../adapters/firestore/index.js";
import {
    type MongoAdapterOptions,
    type MongoClientLike,
    MongoEventRepository,
    MongoReadModelStore,
    MongoSequenceRepository,
    MongoSnapshotRepository,
} from "../adapters/mongodb/index.js";
import {
    type RedisCommandClientLike,
    RedisEventRepository,
    type RedisEventStoreOptions,
    RedisSequenceRepository,
    RedisSnapshotRepository,
} from "../adapters/redis/index.js";
import {
    type SqlExecutor,
    SqlEventRepository,
    SqlReadModelStore,
    SqlSequenceRepository,
    SqlSnapshotRepository,
} from "../adapters/sql/index.js";
import {EventStore} from "../app/EventStore.js";
import {type CacheConfig, createCacheService} from "./cache.js";
import type {ComplianceConfig} from "../app/compliance/index.js";
import type {ProjectionOptions} from "../app/ProjectionEngine.js";
import type {ProjectionDefinition} from "../ports/index.js";

/**
 * Options of every `create...EventStore` factory
 */
export interface EventStoreOptions {
    redis?: RedisClientLike; // Shared cache of aggregate reads; without it an in-memory cache is used
    cache?: CacheConfig;
    projections?: readonly ProjectionDefinition[];
    /** Default store of read models (SQL and MongoDB: their own database; others: required for projections) */
    readModelStore?: IReadModelStore;
    projectionOptions?: ProjectionOptions;
    logger?: ILogger; // Where handled errors are reported (default: console); redacted in the compliance mode
    compliance?: ComplianceConfig; // Encryption, crypto-shredding and audit trail for BSI C5 (see docs/C5.md)
}

interface Repositories {
    eventRepository: IEventRepository;
    sequenceRepository: ISequenceRepository;
    snapshotRepository: ISnapshotRepository;
}

function assemble(name: string, repositories: Repositories, options: EventStoreOptions, readModelStore?: IReadModelStore): EventStore {
    const store = options.readModelStore ?? readModelStore;
    if (options.projections?.some(p => !p.store) && !store) {
        throw new EventStoreError(`${name} keeps no read models: pass readModelStore (e.g. a SqlReadModelStore, MongoReadModelStore or ElasticsearchReadModelStore) for projections`);
    }
    return new EventStore({
        ...repositories,
        cacheService: createCacheService(options),
        cache: options.cache,
        readModelStore: store,
        projections: options.projections,
        projectionOptions: options.projectionOptions,
        compliance: options.compliance,
        logger: options.logger,
    });
}

/** PostgreSQL, MySQL/MariaDB, SQLite or SQL Server through a {@link SqlExecutor}; read models in the same database */
export function createSqlEventStore(config: EventStoreOptions & { executor: SqlExecutor }): EventStore {
    const db = config.executor;
    return assemble('SQL', {
        eventRepository: new SqlEventRepository(db),
        sequenceRepository: new SqlSequenceRepository(db),
        snapshotRepository: new SqlSnapshotRepository(db),
    }, config, new SqlReadModelStore(db));
}

/** MongoDB (replica set or sharded cluster); read models in the same database */
export function createMongoEventStore(config: EventStoreOptions & MongoAdapterOptions & { client: MongoClientLike }): EventStore {
    return assemble('MongoDB', {
        eventRepository: new MongoEventRepository(config.client, config),
        sequenceRepository: new MongoSequenceRepository(config.client, config),
        snapshotRepository: new MongoSnapshotRepository(config.client, config),
    }, config, new MongoReadModelStore(config.client, config));
}

/** CouchDB. No projections or readAll: CouchDB has no global commit order. */
export function createCouchDbEventStore(config: Omit<EventStoreOptions, 'projections' | 'readModelStore' | 'projectionOptions'> & { db: CouchDbLike }): EventStore {
    if ((config as EventStoreOptions).projections?.length) throw new EventStoreError('CouchDB does not support projections (no global commit order)');
    return assemble('CouchDB', {
        eventRepository: new CouchDbEventRepository(config.db),
        sequenceRepository: new CouchDbSequenceRepository(config.db),
        snapshotRepository: new CouchDbSnapshotRepository(config.db),
    }, config);
}

/** DynamoDB (single table, see dynamoDbTableDefinition); read models in another store */
export function createDynamoDbEventStore(config: EventStoreOptions & DynamoDbAdapterOptions & { client: DynamoDbDocumentLike }): EventStore {
    return assemble('DynamoDB', {
        eventRepository: new DynamoDbEventRepository(config.client, config),
        sequenceRepository: new DynamoDbSequenceRepository(config.client, config),
        snapshotRepository: new DynamoDbSnapshotRepository(config.client, config),
    }, config);
}

/** Firestore (see firestoreIndexes); read models in another store */
export function createFirestoreEventStore(config: EventStoreOptions & FirestoreAdapterOptions & { db: FirestoreLike }): EventStore {
    return assemble('Firestore', {
        eventRepository: new FirestoreEventRepository(config.db, config),
        sequenceRepository: new FirestoreSequenceRepository(config.db, config),
        snapshotRepository: new FirestoreSnapshotRepository(config.db, config),
    }, config);
}

/**
 * Redis Streams as the event store; read models in another store. `client` stores the events,
 * the optional `redis` option caches aggregate reads (may be the same client).
 */
export function createRedisEventStore(config: EventStoreOptions & RedisEventStoreOptions & { client: RedisCommandClientLike }): EventStore {
    return assemble('Redis', {
        eventRepository: new RedisEventRepository(config.client, config),
        sequenceRepository: new RedisSequenceRepository(config.client, config),
        snapshotRepository: new RedisSnapshotRepository(config.client, config),
    }, config);
}
