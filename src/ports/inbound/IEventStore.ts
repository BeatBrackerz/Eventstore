import type {
    CreateEventInput,
    CreateSnapshotInput,
    EventProjection,
    EventRecord,
    Position,
    QueryEventsOptions,
    ReplayOptions,
    SnapshotRecord,
} from "../../domain/index.js";
import type {ReadAllResult} from "../outbound/IEventRepository.js";
import type {ICompliance} from "./ICompliance.js";
import type {IProjections} from "./IProjections.js";
import type {IReadModels} from "./IReadModels.js";

/**
 * Inbound port: the event store's use cases – what applications call. Implemented by `EventStore`;
 * program against this interface to swap or mock the store in your own tests.
 */
export interface IEventStore {
    readonly projections: IProjections;
    readonly readModels: IReadModels;
    /** Present when the compliance mode is configured */
    readonly compliance?: ICompliance;

    // Write side
    appendEvent(event: CreateEventInput): Promise<EventRecord>;
    appendEvents(events: CreateEventInput[]): Promise<EventRecord[]>;
    createSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord>;
    pruneSnapshots(aggregateId: string, aggregateType: string, keepCount?: number): Promise<number>;

    // Reading events
    queryEvents(options?: QueryEventsOptions): Promise<EventRecord[]>;
    getAggregateEvents(aggregateId: string, aggregateType: string, fromSequence?: number): Promise<EventRecord[]>;
    getEventsByType(type: string, limit?: number): Promise<EventRecord[]>;
    getLatestEvent(aggregateId: string, aggregateType: string): Promise<EventRecord | null>;
    getCurrentSequenceNumber(aggregateId: string, aggregateType: string): Promise<number>;
    readAll(after?: Position, options?: { limit?: number; eventTypes?: readonly string[]; aggregateTypes?: readonly string[] }): Promise<ReadAllResult>;
    subscribeToEvents(callback: (event: EventRecord) => void, options?: Omit<QueryEventsOptions, 'limit' | 'order'>): () => void;

    // Snapshots and state
    getLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null>;
    getSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null>;
    replayEvents<T>(aggregateId: string, aggregateType: string, projection: EventProjection<T>, options?: ReplayOptions): Promise<T>;
    replayEventStream(options: Omit<QueryEventsOptions, 'limit'>, batchCallback: (events: EventRecord[], batchNumber: number) => Promise<void>, batchSize?: number): Promise<void>;
    rebuildWithSnapshots<T>(aggregateId: string, aggregateType: string, projection: EventProjection<T>, snapshotInterval?: number): Promise<T>;
    getStateAtSequence<T>(aggregateId: string, aggregateType: string, projection: EventProjection<T>, sequenceNumber: number): Promise<T>;
    getAggregateStats(aggregateId: string, aggregateType: string): Promise<{
        totalEvents: number;
        firstEvent: EventRecord | null;
        lastEvent: EventRecord | null;
        eventTypes: Map<string, number>;
    }>;
    validateEventStream(aggregateId: string, aggregateType: string): Promise<{ valid: boolean; issues: string[] }>;

    // Cache
    clearCache(): Promise<void>;
    clearAggregateCache(aggregateId: string, aggregateType: string): Promise<void>;
    warmupCache(aggregateId: string, aggregateType: string): Promise<void>;
    getCacheStats(): Promise<{ enabled: boolean; type: string; info?: { keys: number; memory: string } }>;
}
