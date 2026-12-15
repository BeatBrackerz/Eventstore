import {
    keyColumns,
    ProjectionError,
    comparePositions,
    type EventRecord,
    EventStoreError,
    latestPosition,
    type Position,
    positionOf,
    type ReadModelCollection,
    START_POSITION,
} from "../domain/index.js";
import type {
    IEventPublisher,
    IEventRepository,
    IProjections,
    IReadModelStore,
    ProjectionDefinition,
    ProjectionStatus,
    ShredTarget,
    ReadAllResult,
    StartOptions,
} from "../ports/index.js";
import {handles, messageOf, type ProjectionState, reached, settlesWithin, sleep} from "./projectionSupport.js";
import {BatchContext} from "./BatchContext.js";
import {consoleLogger, type Logging, logError} from "./logging.js";

export interface ProjectionOptions {
    batchSize?: number; // Events per batch; each batch is stored in one commit (default: 500)
    waitTimeoutMs?: number; // How long inline projections and `consistentWith` reads wait (default: 5000)
    /** Errors of inline and background processing (default: the event store's logger). Called once per new error. */
    onError?: (error: ProjectionError) => void;
}




/** Where a collection is stored and which projection writes it */
export interface CollectionTarget {
    store: IReadModelStore;
    collection: ReadModelCollection;
    projection?: string;
}


interface Loop {
    intervalMs: number;
    timer?: ReturnType<typeof setTimeout>;
    running?: Promise<void>;
    again: boolean;
    unsubscribe?: () => void;
}

/**
 * Runs projections: reads events in commit order, hands them to the handlers in batches and
 * stores each batch's read model changes together with the projection's checkpoint.
 *
 * Every store commit is conditional on the checkpoint it started from, so several processes can
 * run the same projection: a batch that lost the race is discarded and processing continues from
 * the stored checkpoint.
 */
export class ProjectionEngine implements IProjections {
    private readonly states = new Map<string, ProjectionState>();
    private readonly owners = new Map<string, ProjectionState>();
    private readonly batchSize: number;
    private readonly waitTimeoutMs: number;
    private readonly onError: (error: ProjectionError) => void;
    private loop?: Loop;

    constructor(
        private readonly repository: IEventRepository,
        private readonly defaultStore?: IReadModelStore,
        definitions: readonly ProjectionDefinition[] = [],
        options: ProjectionOptions = {},
        private readonly publisher?: IEventPublisher,
        private readonly logging: Logging = { logger: consoleLogger, redact: false }
    ) {
        this.batchSize = options.batchSize ?? 500;
        this.waitTimeoutMs = options.waitTimeoutMs ?? 5000;
        this.onError = options.onError ?? (error => logError(this.logging, `projection ${error.projection} failed`, error.cause ?? error, error.event ? { eventId: error.event.id, eventType: error.event.type } : {}));

        for (const definition of definitions) this.register(definition);
    }

    /**
     * Register a projection
     */
    register(definition: ProjectionDefinition): void {
        const { name } = definition;
        const version = definition.version ?? 1;

        if (this.states.has(name)) throw new EventStoreError(`Projection ${name} is registered twice`);
        if (!Number.isInteger(version) || version < 1) throw new EventStoreError(`Projection ${name}: version must be a positive integer`);

        const store = definition.store ?? this.defaultStore;
        if (!store) throw new EventStoreError(`Projection ${name} has no store and the EventStore has no read model store`);

        const eventTypes = Object.keys(definition.handlers);
        if (eventTypes.length === 0) throw new EventStoreError(`Projection ${name} has no handlers`);

        const collections = new Map<string, ReadModelCollection>();
        for (const entry of definition.collections) {
            const collection = typeof entry === 'string' ? { name: entry } : entry;
            const owner = this.owners.get(collection.name);
            if (owner || collections.has(collection.name)) {
                throw new EventStoreError(`Collection ${collection.name} is written by projection ${owner?.name ?? name} already`);
            }
            collections.set(collection.name, collection);
        }

        const state: ProjectionState = {
            name,
            version,
            mode: definition.mode ?? 'inline',
            definition,
            store,
            collections,
            eventTypes,
            position: null,
            lastError: null,
            lock: Promise.resolve(),
        };

        this.states.set(name, state);
        for (const collection of collections.keys()) this.owners.set(collection, state);
    }

    /**
     * Process all events available now. Without names, all projections.
     */
    async catchUp(names?: readonly string[]): Promise<void> {
        await Promise.all(this.select(names).map(state => this.pass(state)));
    }

    /**
     * Empty the projection's collections and process all events again
     */
    async rebuild(name: string): Promise<void> {
        const state = this.state(name);

        await this.exclusive(state, async () => {
            const collections = Array.from(state.collections.values());
            if (!(await state.store.reset(state.name, state.version, collections, true))) throw this.outdated(state);
            state.position = START_POSITION;
        });

        await this.pass(state);
    }

    /**
     * Wait until the projections (default: all) have processed everything up to `target`,
     * processing events in this process meanwhile
     */
    async waitFor(target: Position, names?: readonly string[], timeoutMs: number = this.waitTimeoutMs): Promise<void> {
        const deadline = Date.now() + timeoutMs;

        await Promise.all(this.select(names).map(async state => {
            const timedOut = () => new ProjectionError(
                `Projection ${state.name} did not reach position ${target.transactionId}/${target.globalPosition} within ${timeoutMs} ms`,
                state.name
            );

            // Events of transactions that started earlier but are still running hold back newer ones
            for (let delay = 5; !reached(state, target); delay = Math.min(delay * 2, 100)) {
                // A long catch-up (or a handler appending to its own projection) continues in the background
                const pass = this.pass(state);
                if (!(await settlesWithin(pass, deadline - Date.now()))) {
                    pass.then(() => this.recovered(state), err => this.report(state, err));
                    throw timedOut();
                }
                await pass;
                if (reached(state, target)) return;
                if (Date.now() >= deadline) throw timedOut();
                await sleep(Math.min(delay, Math.max(0, deadline - Date.now())));
            }
        }));
    }

    /**
     * Called by the EventStore after events were appended: waits for the inline projections that
     * handle them. Errors are reported to `onError`, not thrown – the events are stored either way.
     */
    async afterAppend(events: readonly EventRecord[]): Promise<void> {
        const waits: Promise<void>[] = [];

        for (const state of this.states.values()) {
            if (state.mode !== 'inline') continue;

            const relevant = events.filter(event => handles(state, event));
            if (relevant.length === 0) continue;

            const target = latestPosition(relevant);
            const wait = target ? this.waitFor(target, [state.name]) : this.pass(state);
            waits.push(wait.then(() => this.recovered(state), err => this.report(state, err)));
        }

        await Promise.all(waits);
    }

    /**
     * Process events in the background: every `intervalMs` and, with `realtime`, as soon as
     * new events are published
     */
    start(options: StartOptions = {}): void {
        if (this.loop) return;
        if (options.realtime && !this.publisher) {
            throw new EventStoreError('Projections: realtime needs an event publisher (enablePublisher: true)');
        }

        const loop: Loop = { intervalMs: options.intervalMs ?? 1000, again: false };
        this.loop = loop;
        if (options.realtime) loop.unsubscribe = this.publisher!.subscribe(() => this.wake());
        this.wake();
    }

    /**
     * Stop background processing and wait for the current run to finish
     */
    async stop(): Promise<void> {
        const loop = this.loop;
        if (!loop) return;

        this.loop = undefined;
        clearTimeout(loop.timer);
        loop.unsubscribe?.();
        await loop.running;
    }

    /**
     * State of the projections as seen by this process. `es_projection_status` in the database
     * shows the stored checkpoints and how many events each projection has still to process.
     */
    /**
     * Remove the read model rows of erased data, in every projection (compliance mode): with the
     * projection's `onShred`, or by default the rows keyed by the erased aggregate's id. Stored
     * together with the unchanged checkpoint, so it does not race with event processing.
     */
    async erase(target: ShredTarget): Promise<Array<{ projection: string; handled: 'handler' | 'default' | 'none'; changes: number }>> {
        return Promise.all(Array.from(this.states.values(), state => new Promise<{ projection: string; handled: 'handler' | 'default' | 'none'; changes: number }>((resolve, reject) => {
            this.exclusive(state, async () => {
                const handled = state.definition.onShred ? 'handler' : 'aggregateType' in target && this.erasesByDefault(state, target) ? 'default' : 'none';
                if (handled === 'none') return resolve({ projection: state.name, handled, changes: 0 });

                for (let attempt = 0; attempt < 10; attempt++) {
                    const checkpoint = state.position ?? await this.loadCheckpoint(state);
                    const context = new BatchContext(state);
                    context.begin(checkpoint);
                    if (state.definition.onShred) {
                        await state.definition.onShred(target, context);
                    } else if ('aggregateId' in target) {
                        for (const [name, collection] of state.collections) {
                            if (keyColumns(collection).length === 1) context.delete(name, target.aggregateId);
                        }
                    }
                    if (context.changes.length === 0) return resolve({ projection: state.name, handled, changes: 0 });
                    const committed = await state.store.commit({
                        projection: state.name, version: state.version, expected: checkpoint, next: checkpoint, changes: context.changes,
                    });
                    if (committed) return resolve({ projection: state.name, handled, changes: context.changes.length });
                    state.position = null; // Another process moved the checkpoint: reload and retry
                }
                throw new ProjectionError(`Projection ${state.name}: erasure kept conflicting with event processing`, state.name);
            }).catch(reject);
        })));
    }

    status(): ProjectionStatus[] {
        return Array.from(this.states.values(), state => ({
            name: state.name,
            version: state.version,
            mode: state.mode,
            position: state.position,
            lastError: state.lastError,
        }));
    }

    /**
     * Store and projection of a collection. Collections no projection writes are looked up in the
     * default read model store.
     */
    collection(name: string): CollectionTarget {
        const owner = this.owners.get(name);
        if (owner) return { store: owner.store, collection: owner.collections.get(name)!, projection: owner.name };
        if (!this.defaultStore) throw new EventStoreError(`Collection ${name} is not written by any projection and there is no read model store`);
        return { store: this.defaultStore, collection: { name } };
    }

    // ============================================================================
    // PRIVATE HELPERS
    // ============================================================================

    /**
     * Run a pass after the current one. Callers arriving before it starts share it, so a burst of
     * appends does not queue one pass per append.
     */
    private pass(state: ProjectionState): Promise<void> {
        return state.pendingPass ??= this.exclusive(state, () => {
            state.pendingPass = undefined;
            return this.process(state);
        });
    }

    private erasesByDefault(state: ProjectionState, target: { aggregateType: string }): boolean {
        const types = state.definition.aggregateTypes;
        return !types || types.includes(target.aggregateType);
    }

    private exclusive(state: ProjectionState, task: () => Promise<void>): Promise<void> {
        const result = state.lock.then(task);
        state.lock = result.catch(() => undefined);
        return result;
    }

    private async process(state: ProjectionState): Promise<void> {
        try {
            let checkpoint = state.position ?? await this.loadCheckpoint(state);

            for (;;) {
                const batch = await this.read(state, checkpoint);
                if (batch.events.length === 0 && comparePositions(batch.next, checkpoint) <= 0) break;

                const context = new BatchContext(state);
                for (const event of batch.events) {
                    if (!handles(state, event)) continue;
                    // Erased data must not come back into read models through a rebuild
                    if (event.metadata?.es_shredded && !state.definition.includeShredded) continue;
                    context.begin(positionOf(event) ?? batch.next);
                    try {
                        await state.definition.handlers[event.type](event, context);
                    } catch (err) {
                        throw new ProjectionError(
                            `Projection ${state.name} failed on event ${event.id} (${event.type}): ${messageOf(err)}`,
                            state.name, err, event
                        );
                    }
                }

                const committed = await state.store.commit({
                    projection: state.name,
                    version: state.version,
                    expected: checkpoint,
                    next: batch.next,
                    changes: context.changes,
                });

                if (!committed) {
                    // Another process stored this batch (or rebuilt the projection) first
                    checkpoint = await this.loadCheckpoint(state);
                    continue;
                }

                checkpoint = batch.next;
                state.position = checkpoint;
                if (batch.done) break;
            }

            state.lastError = null;
        } catch (err) {
            const error = err instanceof ProjectionError
                ? err
                : new ProjectionError(`Projection ${state.name} failed: ${messageOf(err)}`, state.name, err);
            state.lastError = error;
            throw error;
        }
    }

    /**
     * Stored checkpoint; a projection that is new or has a higher version than stored is reset first.
     * If another process initialized it in the meantime, the first commit from the start conflicts
     * and processing continues from that process' checkpoint.
     */
    private async loadCheckpoint(state: ProjectionState): Promise<Position> {
        const stored = await state.store.getCheckpoint(state.name);

        if (stored && stored.version === state.version) {
            state.position = stored.position;
            return stored.position;
        }
        if (stored && stored.version > state.version) throw this.outdated(state, stored.version);

        if (!(await state.store.reset(state.name, state.version, Array.from(state.collections.values())))) {
            throw this.outdated(state);
        }
        state.position = START_POSITION;
        return START_POSITION;
    }

    private async read(state: ProjectionState, after: Position): Promise<ReadAllResult> {
        const result = await this.repository.readAll?.({
            after,
            limit: this.batchSize,
            eventTypes: state.eventTypes,
            aggregateTypes: state.definition.aggregateTypes,
        });
        if (!result) {
            throw new ProjectionError('Projections need the database function es_read_all: run sql/eventstore.sql', state.name);
        }
        return result;
    }

    private outdated(state: ProjectionState, storedVersion?: number): ProjectionError {
        return new ProjectionError(
            `Projection ${state.name} is stored with ${storedVersion ? `version ${storedVersion}` : 'a newer version'}; ` +
            `this process runs version ${state.version} and leaves it alone`,
            state.name
        );
    }

    private wake(): void {
        const loop = this.loop;
        if (!loop) return;
        if (loop.running) {
            loop.again = true;
            return;
        }

        clearTimeout(loop.timer);
        loop.running = this.tick().finally(() => {
            loop.running = undefined;
            if (this.loop !== loop) return;
            if (loop.again) {
                loop.again = false;
                this.wake();
            } else {
                loop.timer = setTimeout(() => this.wake(), loop.intervalMs);
            }
        });
    }

    private async tick(): Promise<void> {
        await Promise.all(Array.from(this.states.values(), state =>
            this.pass(state).then(() => this.recovered(state), err => this.report(state, err))
        ));
    }

    private report(state: ProjectionState, err: unknown): void {
        const error = err instanceof ProjectionError ? err : new ProjectionError(messageOf(err), state.name, err);
        // Retries fail the same way until the cause is fixed: report each error once
        if (state.reportedError === error.message) return;
        state.reportedError = error.message;
        try {
            this.onError(error);
        } catch {
            // An error handler must not break processing
        }
    }

    private recovered(state: ProjectionState): void {
        state.reportedError = undefined;
    }

    private state(name: string): ProjectionState {
        const state = this.states.get(name);
        if (!state) throw new EventStoreError(`Unknown projection ${name}`);
        return state;
    }

    private select(names?: readonly string[]): ProjectionState[] {
        return names ? names.map(name => this.state(name)) : Array.from(this.states.values());
    }
}
