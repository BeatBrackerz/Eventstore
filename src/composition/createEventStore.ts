import type {SupabaseClient} from "@supabase/supabase-js";
import type {ILogger, IReadModelStore} from "../ports/index.js";
import {type CacheConfig, createCacheService} from "./cache.js";
import type {RedisClientLike} from "../adapters/redis/index.js";
import {
    SupabaseEventPublisher,
    SupabaseEventRepository,
    SupabaseReadModelStore,
    SupabaseSequenceRepository,
    SupabaseSnapshotRepository,
} from "../adapters/supabase/index.js";
import type {ComplianceConfig} from "../app/compliance/index.js";
import {EventStore} from "../app/EventStore.js";
import type {ProjectionOptions} from "../app/ProjectionEngine.js";
import type {ProjectionDefinition} from "../ports/index.js";

export interface EventStoreBuilderConfig {
    supabase: SupabaseClient<any, any, any>;
    redis?: RedisClientLike; // Shared cache; without it an in-memory cache is used
    cache?: CacheConfig;
    enablePublisher?: boolean;
    rpc?: boolean | 'auto'; // Use the database functions from sql/eventstore.sql (default: 'auto')
    pageSize?: number; // Rows per request when paginating, at most PostgREST's max-rows (default: 1000)
    projections?: readonly ProjectionDefinition[]; // Projections keeping read models up to date
    readModelStore?: IReadModelStore; // Default store of read models (default: tables in Supabase)
    projectionOptions?: ProjectionOptions;
    logger?: ILogger; // Where handled errors are reported (default: console); redacted in the compliance mode
    compliance?: ComplianceConfig; // Encryption, crypto-shredding and audit trail for BSI C5
}

/**
 * Factory function to create Event Store with Supabase adapters
 */
export function createEventStore(config: EventStoreBuilderConfig): EventStore {
    const adapterOptions = { rpc: config.rpc ?? 'auto', pageSize: config.pageSize };
    const eventRepository = new SupabaseEventRepository(config.supabase, adapterOptions);
    const sequenceRepository = new SupabaseSequenceRepository(config.supabase);
    const snapshotRepository = new SupabaseSnapshotRepository(config.supabase, adapterOptions);

    const cacheService = createCacheService(config);

    const eventPublisher = config.enablePublisher
        ? new SupabaseEventPublisher(config.supabase)
        : undefined;

    return new EventStore({
        eventRepository,
        sequenceRepository,
        snapshotRepository,
        cacheService,
        eventPublisher,
        cache: config.cache,
        readModelStore: config.readModelStore ?? new SupabaseReadModelStore(config.supabase, { pageSize: config.pageSize }),
        projections: config.projections,
        projectionOptions: config.projectionOptions,
        compliance: config.compliance,
        logger: config.logger,
    });
}
