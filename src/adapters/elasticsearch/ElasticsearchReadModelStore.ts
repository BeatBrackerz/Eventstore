import {randomBytes} from "node:crypto";
import {
    filterConditions,
    comparePositions,
    DEFAULT_QUERY_LIMIT,
    EventStoreError,
    type ReadModelChange,
    type ReadModelCollection,
    type ReadModelPage,
    type ReadModelQuery,
    type ReadModelRow,
    START_POSITION,
} from "../../domain/index.js";
import type {IReadModelStore, ProjectionCheckpoint, ProjectionCommit} from "../../ports/index.js";
import {
    type ElasticsearchClientLike,
    type ElasticsearchReadModelStoreOptions,
    INCREMENT_SCRIPT,
    documentId,
    mappingsOf,
    messageOf,
    RESET_ATTEMPTS,
    statusOf,
    type StoredCheckpoint,
    toParams,
    UPSERT_SCRIPT,
    withoutPosition,
} from "./ElasticsearchClient.js";

/**
 * Adapter: Elasticsearch Read Model Store
 *
 * Read models are indices; each row is a document whose id is its key. Elasticsearch has no
 * transactions, so changes are written idempotently instead: every document remembers the last
 * change applied to it and older changes are skipped. A batch that is written twice (after a
 * crash, or by two processes) therefore has no further effect. Deletes are not guarded: run one
 * projector per Elasticsearch projection if it deletes.
 *
 * Queries read the alias `<indexPrefix><collection>`. Every reset (new projection, version bump,
 * rebuild) writes a new generation of indices (`<alias>-<generation>`) and moves the alias to it,
 * so processes still writing the previous generation cannot affect the new one.
 */
export class ElasticsearchReadModelStore implements IReadModelStore {
    private readonly prefix: string;
    private readonly checkpointIndex: string;
    private readonly refresh: boolean | 'wait_for';

    constructor(private readonly client: ElasticsearchClientLike, options: ElasticsearchReadModelStoreOptions = {}) {
        this.prefix = options.indexPrefix ?? '';
        this.checkpointIndex = options.checkpointIndex ?? 'eventstore-projections';
        this.refresh = options.refresh ?? 'wait_for';
    }

    async getCheckpoint(projection: string): Promise<ProjectionCheckpoint | null> {
        return (await this.readCheckpoint(projection))?.checkpoint ?? null;
    }

    async commit(commit: ProjectionCommit): Promise<boolean> {
        const stored = await this.readCheckpoint(commit.projection);
        if (!stored) return false;
        const { checkpoint, generation } = stored;
        if (checkpoint.version !== commit.version || comparePositions(checkpoint.position, commit.expected) !== 0) return false;

        if (commit.changes.length > 0) {
            const response = await this.client.bulk({
                operations: commit.changes.flatMap(change => this.operations(change, generation)),
                refresh: this.refresh,
            });
            const failed = response.items.map(item => Object.values(item)[0]).find(result => result?.error);
            // Only the error type: Elasticsearch's reason can quote field values (OPS-11); the full error is the cause
            if (failed) throw new EventStoreError(`Elasticsearch rejected a read model change: ${errorType(failed.error)}`, failed.error);
        }

        return this.writeCheckpoint(commit.projection, { version: commit.version, position: commit.next }, generation, stored);
    }

    async reset(projection: string, version: number, collections: readonly ReadModelCollection[], force = false): Promise<boolean> {
        for (let attempt = 1; ; attempt++) {
            const stored = await this.readCheckpoint(projection);
            if (stored && stored.checkpoint.version > version) return false;
            if (stored?.checkpoint.version === version && !force) return true;

            // Unique per attempt, so concurrent resets never touch each other's indices
            const generation = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
            const indices = collections.map(collection => this.physicalIndex(collection.name, generation));
            for (const [i, collection] of collections.entries()) {
                await this.client.indices.create({ index: indices[i], mappings: mappingsOf(collection), settings: collection.elasticsearch?.settings });
            }

            if (!(await this.writeCheckpoint(projection, { version, position: START_POSITION }, generation, stored))) {
                // Another process committed or reset in the meantime: start over from its checkpoint
                for (const index of indices) await this.client.indices.delete({ index });
                if (attempt < RESET_ATTEMPTS) continue;
                throw new EventStoreError(`Failed to reset projection ${projection}: its checkpoint keeps changing`);
            }

            // Move the aliases and drop the previous generation in one atomic step
            const actions: unknown[] = [];
            for (const collection of collections) {
                actions.push({ add: { index: this.physicalIndex(collection.name, generation), alias: this.aliasName(collection.name) } });
                const previous = stored && this.physicalIndex(collection.name, stored.generation);
                if (previous && await this.client.indices.exists({ index: previous })) actions.push({ remove_index: { index: previous } });
            }
            await this.client.indices.updateAliases({ actions });
            return true;
        }
    }

    async get<T = ReadModelRow>(collection: ReadModelCollection, key: ReadModelRow): Promise<T | null> {
        try {
            const response = await this.client.get({ index: this.aliasName(collection.name), id: documentId(key) });
            return response.found ? withoutPosition(response._source) as T : null;
        } catch (err) {
            if (statusOf(err) === 404) return null;
            throw new EventStoreError(`Failed to read ${collection.name}: ${messageOf(err)}`, err);
        }
    }

    async find<T = ReadModelRow>(collection: ReadModelCollection, query: ReadModelQuery): Promise<ReadModelPage<T>> {
        const filter: unknown[] = [];
        const mustNot: unknown[] = [];
        const must: unknown[] = [];

        for (const [field, condition] of Object.entries(query.filter ?? {})) {
            for (const [operator, value] of filterConditions(field, condition)) {
                switch (operator) {
                    case 'eq': (value === null ? mustNot : filter).push(value === null ? { exists: { field } } : { term: { [field]: value } }); break;
                    case 'neq': (value === null ? filter : mustNot).push(value === null ? { exists: { field } } : { term: { [field]: value } }); break;
                    case 'in': filter.push({ terms: { [field]: value } }); break;
                    default: filter.push({ range: { [field]: { [operator]: value } } });
                }
            }
        }

        if (query.search) {
            must.push({
                simple_query_string: {
                    query: query.search,
                    fields: collection.search?.fields ?? ['*'],
                    default_operator: 'and',
                },
            });
        }

        try {
            const response = await this.client.search({
                index: this.aliasName(collection.name),
                query: { bool: { filter, must, must_not: mustNot } },
                sort: query.sort?.map(({ field, order }) => ({ [field]: { order: order ?? 'asc' } })),
                from: query.offset ?? 0,
                size: query.limit ?? DEFAULT_QUERY_LIMIT,
                track_total_hits: query.count === true,
                ignore_unavailable: true,
            });

            const items = response.hits.hits.map(hit => withoutPosition(hit._source) as T);
            if (!query.count) return { items };

            const total = response.hits.total;
            return { items, total: typeof total === 'number' ? total : total?.value ?? items.length };
        } catch (err) {
            throw new EventStoreError(`Failed to query ${collection.name}: ${messageOf(err)}`, err);
        }
    }

    private operations(change: ReadModelChange, generation: string): unknown[] {
        const target = { _index: this.physicalIndex(change.collection, generation), _id: documentId(change.key) };
        const params = toParams(change);
        const stamp = { es_tx: params.tx, es_pos: params.pos, es_ord: params.ord };

        switch (change.op) {
            case 'upsert':
                return [
                    { update: { ...target, retry_on_conflict: 3 } },
                    {
                        script: { source: UPSERT_SCRIPT, params: { ...params, doc: change.row } },
                        upsert: { ...change.row, ...stamp },
                    },
                ];
            case 'increment':
                return [
                    { update: { ...target, retry_on_conflict: 3 } },
                    {
                        script: { source: INCREMENT_SCRIPT, params: { ...params, values: change.values } },
                        upsert: { ...change.key, ...change.values, ...stamp },
                    },
                ];
            case 'delete':
                return [{ delete: target }];
        }
    }

    private async readCheckpoint(projection: string): Promise<StoredCheckpoint | null> {
        try {
            const response = await this.client.get({ index: this.checkpointIndex, id: projection });
            if (!response.found) return null;

            const source = response._source as { version: number; transaction_id: string; global_position: number; generation?: string };
            return {
                checkpoint: {
                    version: source.version,
                    position: { transactionId: String(source.transaction_id), globalPosition: Number(source.global_position) },
                },
                generation: source.generation ?? '',
                seqNo: response._seq_no,
                primaryTerm: response._primary_term,
            };
        } catch (err) {
            if (statusOf(err) === 404) return null;
            throw new EventStoreError(`Failed to read checkpoint of projection ${projection}: ${messageOf(err)}`, err);
        }
    }

    /**
     * Store a checkpoint unless it changed since it was read (optimistic concurrency control)
     */
    private async writeCheckpoint(
        projection: string,
        checkpoint: ProjectionCheckpoint,
        generation: string,
        stored: StoredCheckpoint | null
    ): Promise<boolean> {
        try {
            await this.client.index({
                index: this.checkpointIndex,
                id: projection,
                document: {
                    version: checkpoint.version,
                    transaction_id: checkpoint.position.transactionId,
                    global_position: checkpoint.position.globalPosition,
                    generation,
                    updated_at: new Date().toISOString(),
                },
                ...(stored?.seqNo !== undefined && stored.primaryTerm !== undefined
                    ? { if_seq_no: stored.seqNo, if_primary_term: stored.primaryTerm }
                    : { op_type: 'create' as const }),
            });
            return true;
        } catch (err) {
            if (statusOf(err) === 409) return false;
            throw new EventStoreError(`Failed to store checkpoint of projection ${projection}: ${messageOf(err)}`, err);
        }
    }

    /** Alias that queries read */
    private aliasName(collection: string): string {
        return this.prefix + collection;
    }

    /** Index of one generation, written by projections */
    private physicalIndex(collection: string, generation: string): string {
        return `${this.aliasName(collection)}-${generation}`;
    }
}

function errorType(error: unknown): string {
    const e = error as { type?: string; caused_by?: { type?: string } } | undefined;
    return [e?.type, e?.caused_by?.type].filter(Boolean).join(' / ') || 'unknown error';
}
