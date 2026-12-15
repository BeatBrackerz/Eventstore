import {
    type EventRecord,
    EventStoreError,
    normalizeKey,
    type Position,
    type ReadModelKey,
    type ReadModelPage,
    type ReadModelQuery,
    type ReadModelRow,
} from "../domain/index.js";
import type {ConsistencyOptions, IReadModels} from "../ports/index.js";
import {toPosition} from "./projectionSupport.js";
import type {CollectionTarget, ProjectionEngine} from "./ProjectionEngine.js";

/**
 * Reads read models: by key or with a query, from whichever store holds the collection
 */
export class ReadModels implements IReadModels {
    constructor(private readonly engine: ProjectionEngine, private readonly tenant?: () => string | undefined) {}

    /**
     * Row of a collection by key
     */
    async get<T = ReadModelRow>(collection: string, key: ReadModelKey, options: ConsistencyOptions = {}): Promise<T | null> {
        const target = await this.resolve(collection, options);
        const row = await target.store.get<T>(target.collection, normalizeKey(target.collection, key));
        const column = target.collection.tenantColumn;
        if (!column || row === null) return row;
        // A row of another tenant is reported as missing
        return (row as Record<string, unknown>)[column] === this.currentTenant(collection) ? row : null;
    }

    /**
     * Rows of a collection matching a query
     */
    async find<T = ReadModelRow>(collection: string, query: ReadModelQuery & ConsistencyOptions = {}): Promise<ReadModelPage<T>> {
        const { consistentWith, timeoutMs, ...rest } = query;
        const target = await this.resolve(collection, { consistentWith, timeoutMs });
        const column = target.collection.tenantColumn;
        if (!column) return target.store.find<T>(target.collection, rest);
        // The caller's tenant replaces any filter on the tenant column
        return target.store.find<T>(target.collection, { ...rest, filter: { ...rest.filter, [column]: this.currentTenant(collection) } });
    }

    /**
     * Wait until the projections writing the given collections (default: all projections) have
     * processed the events
     */
    async waitFor(
        events: EventRecord | readonly EventRecord[] | Position,
        options: { collections?: readonly string[]; timeoutMs?: number } = {}
    ): Promise<void> {
        const names = options.collections?.map(name => this.engine.collection(name).projection)
            .filter((name): name is string => name !== undefined);
        await this.engine.waitFor(toPosition(events), names, options.timeoutMs);
    }

    private currentTenant(collection: string): string {
        const tenant = this.tenant?.();
        if (!tenant) throw new EventStoreError(`Access denied: collection ${collection} is tenant-separated and the call has no tenant (compliance.tenant)`);
        return tenant;
    }

    private async resolve(collection: string, options: ConsistencyOptions): Promise<CollectionTarget> {
        const target = this.engine.collection(collection);
        if (options.consistentWith) {
            if (!target.projection) throw new EventStoreError(`consistentWith: collection ${collection} is not written by a projection`);
            await this.engine.waitFor(toPosition(options.consistentWith), [target.projection], options.timeoutMs);
        }
        return target;
    }
}
