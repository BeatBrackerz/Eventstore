import type {EventRecord, Position, ReadModelKey, ReadModelPage, ReadModelQuery, ReadModelRow} from "../../domain/index.js";

export interface ConsistencyOptions {
    /**
     * Wait until the projection writing the collection has processed these events (e.g. the result
     * of `appendEvents`) or this position before reading – read-your-writes for async projections
     */
    consistentWith?: EventRecord | readonly EventRecord[] | Position;
    timeoutMs?: number; // Default: the engine's waitTimeoutMs
}

/**
 * Inbound port: Read model queries (`eventStore.readModels`)
 */
export interface IReadModels {
    get<T = ReadModelRow>(collection: string, key: ReadModelKey, options?: ConsistencyOptions): Promise<T | null>;
    find<T = ReadModelRow>(collection: string, query?: ReadModelQuery & ConsistencyOptions): Promise<ReadModelPage<T>>;
    /** Resolve once the projections writing the collections have processed these events or this position */
    waitFor(events: EventRecord | readonly EventRecord[] | Position, options?: { collections?: readonly string[]; timeoutMs?: number }): Promise<void>;
}
