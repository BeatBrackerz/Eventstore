import type {EventRecord, Position, ProjectionContext, ProjectionError, ReadModelCollection} from "../../domain/index.js";
import type {IReadModelStore} from "../outbound/IReadModelStore.js";
import type {ShredTarget} from "./ICompliance.js";

export type ProjectionHandler = (event: EventRecord, context: ProjectionContext) => void | Promise<void>;

/**
 * A projection turns events into read models – tables or search indices that queries read
 * directly instead of replaying events.
 */
export interface ProjectionDefinition {
    /** Unique name; the checkpoint is stored under it */
    name: string;
    /** Increase it after changing handlers or collections: the read models are rebuilt from the first event (default: 1) */
    version?: number;
    /** Collections the projection writes to. They belong to it: a rebuild empties them. */
    collections: ReadonlyArray<string | ReadModelCollection>;
    /** Handlers by event type. Only events of these types are read. */
    handlers: Readonly<Record<string, ProjectionHandler>>;
    /** Only events of these aggregate types */
    aggregateTypes?: readonly string[];
    /**
     * `'inline'` (default): appends through this EventStore return after the projection has processed
     * the new events, so the writer reads its own writes. `'async'`: processed by `start()`, `catchUp()`
     * and reads with `consistentWith` only, which keeps appends fast.
     */
    mode?: 'inline' | 'async';
    /** Store of the collections (default: the EventStore's read model store) */
    store?: IReadModelStore;
    /**
     * Compliance mode: remove the read model rows of erased data (`compliance.shred`/`erase`).
     * Default: for an erased aggregate, delete the rows whose single key column is the aggregate id.
     */
    onShred?: (target: ShredTarget, context: ProjectionContext) => void | Promise<void>;
    /** Hand events whose data was erased (`metadata.es_shredded`) to the handlers too (default: false, they are skipped) */
    includeShredded?: boolean;
}

export interface StartOptions {
    intervalMs?: number; // Poll interval (default: 1000)
    realtime?: boolean; // Also wake up on new events via the event publisher (Supabase Realtime, needs enablePublisher)
}

export interface ProjectionStatus {
    name: string;
    version: number;
    mode: 'inline' | 'async';
    position: Position | null; // Checkpoint as last seen by this process (null before the first run)
    lastError: ProjectionError | null;
}

/**
 * Inbound port: Projections (`eventStore.projections`) – keep read models up to date
 */
export interface IProjections {
    /** Add a projection; its read models are initialized on the first run */
    register(definition: ProjectionDefinition): void;
    /** Process all events up to now (all projections or the named ones) */
    catchUp(names?: readonly string[]): Promise<void>;
    /** Empty the projection's read models and process every event again */
    rebuild(name: string): Promise<void>;
    /** Resolve once the projections have processed the given position */
    waitFor(target: Position, names?: readonly string[], timeoutMs?: number): Promise<void>;
    /** Process new events in the background (async projections) */
    start(options?: StartOptions): void;
    stop(): Promise<void>;
    status(): ProjectionStatus[];
}
