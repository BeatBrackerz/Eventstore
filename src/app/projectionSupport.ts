import {
    ProjectionError,
    comparePositions,
    type EventRecord,
    EventStoreError,
    latestPosition,
    type Position,
    type ReadModelCollection,
} from "../domain/index.js";
import type {IReadModelStore, ProjectionDefinition} from "../ports/index.js";

export interface ProjectionState {
    name: string;
    version: number;
    mode: 'inline' | 'async';
    definition: ProjectionDefinition;
    store: IReadModelStore;
    collections: Map<string, ReadModelCollection>;
    eventTypes: string[];
    position: Position | null;
    lastError: ProjectionError | null;
    reportedError?: string;
    lock: Promise<void>;
    pendingPass?: Promise<void>;
}


export function handles(state: ProjectionState, event: EventRecord): boolean {
    const aggregateTypes = state.definition.aggregateTypes;
    return Object.hasOwn(state.definition.handlers, event.type)
        && (!aggregateTypes || aggregateTypes.includes(event.aggregate_type));
}

export function reached(state: ProjectionState, target: Position): boolean {
    return state.position !== null && comparePositions(state.position, target) >= 0;
}

export function toPosition(value: EventRecord | readonly EventRecord[] | Position): Position {
    if ('transactionId' in value) return value;
    const position = latestPosition(Array.isArray(value) ? value : [value as EventRecord]);
    if (!position) throw new EventStoreError('The events have no position: run sql/eventstore.sql');
    return position;
}

export function messageOf(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

export function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Whether the promise settles (fulfilled or rejected) within `ms`
 */
export async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>(resolve => {
        timer = setTimeout(() => resolve(false), Math.max(0, ms));
    });
    try {
        return await Promise.race([promise.then(() => true, () => true), timeout]);
    } finally {
        clearTimeout(timer);
    }
}
