import {
    EventStoreError,
    keyId,
    normalizeKey,
    type Position,
    type ProjectionContext,
    type ReadModelChange,
    type ReadModelCollection,
    type ReadModelKey,
    type ReadModelRow,
    START_POSITION,
    applyChange,
} from "../domain/index.js";
import type {ProjectionState} from "./projectionSupport.js";

/**
 * Collects the changes of one batch. `get` sees the stored row plus the changes made so far.
 */
export class BatchContext implements ProjectionContext {
    readonly changes: ReadModelChange[] = [];
    private position: Position = START_POSITION;
    private ordinal = 0;
    private readonly loaded = new Map<string, Promise<ReadModelRow | null>>();

    constructor(private readonly state: ProjectionState) {}

    /** Start collecting the changes of the next event */
    begin(position: Position): void {
        this.position = position;
        this.ordinal = 0;
    }

    upsert(collection: string, row: ReadModelRow): void {
        const key = normalizeKey(this.collection(collection), row);
        // Undefined values are not given (as in JSON), so they leave the stored value unchanged
        const given = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
        this.push({ op: 'upsert', collection, key, row: structuredClone(given) });
    }

    increment(collection: string, key: ReadModelKey, values: Record<string, number>): void {
        const normalized = normalizeKey(this.collection(collection), key);
        for (const [column, value] of Object.entries(values)) {
            if (column in normalized) throw new EventStoreError(`increment: ${column} is a key column of ${collection}`);
            if (typeof value !== 'number' || !Number.isFinite(value)) throw new EventStoreError(`increment: ${column} must be a finite number`);
        }
        this.push({ op: 'increment', collection, key: normalized, values: { ...values } });
    }

    delete(collection: string, key: ReadModelKey): void {
        const normalized = normalizeKey(this.collection(collection), key);
        this.push({ op: 'delete', collection, key: normalized });
    }

    async get<T extends ReadModelRow = ReadModelRow>(collection: string, key: ReadModelKey): Promise<T | null> {
        const spec = this.collection(collection);
        const normalized = normalizeKey(spec, key);
        const id = `${collection}\u0000${keyId(normalized)}`;

        let loaded = this.loaded.get(id);
        if (!loaded) {
            loaded = this.state.store.get<ReadModelRow>(spec, normalized);
            this.loaded.set(id, loaded);
        }

        let row = structuredClone(await loaded);
        for (const change of this.changes) {
            if (change.collection === collection && keyId(change.key) === keyId(normalized)) {
                row = applyChange(row, change);
            }
        }
        return row as T | null;
    }

    private push(change: Unpositioned<ReadModelChange>): void {
        this.changes.push({ ...change, position: this.position, ordinal: this.ordinal++ } as ReadModelChange);
    }

    private collection(name: string): ReadModelCollection {
        const collection = this.state.collections.get(name);
        if (!collection) throw new EventStoreError(`Projection ${this.state.name} does not declare collection ${name}`);
        return collection;
    }
}

export type Unpositioned<T> = T extends unknown ? Omit<T, 'position' | 'ordinal'> : never;
