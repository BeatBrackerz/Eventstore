import type {EventRecord} from "./event.js";

/**
 * Base class of every error the event store throws
 */
export class EventStoreError extends Error {
    constructor(message: string, public readonly cause?: unknown) {
        super(message);
        this.name = 'EventStoreError';
    }
}

/**
 * A projection failed to process an event (its handler threw, or its store rejected a batch)
 */
export class ProjectionError extends EventStoreError {
    constructor(message: string, readonly projection: string, cause?: unknown, readonly event?: EventRecord) {
        super(message, cause);
        this.name = 'ProjectionError';
    }
}

/**
 * Stored data failed its integrity check: it was changed or does not belong where it is
 */
export class IntegrityError extends EventStoreError {
    constructor(detail: string) {
        super(`Integrity check failed: ${detail}`);
        this.name = 'IntegrityError';
    }
}
