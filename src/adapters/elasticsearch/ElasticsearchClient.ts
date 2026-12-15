import {keyColumns, type ReadModelChange, type ReadModelCollection, type ReadModelRow} from "../../domain/index.js";
import type {ProjectionCheckpoint} from "../../ports/index.js";

/**
 * Minimal subset of the Elasticsearch client API used by the read model store.
 *
 * The official client (`@elastic/elasticsearch` 8 or newer) satisfies it structurally, so it
 * does not have to be installed unless you actually use Elasticsearch.
 */
export interface ElasticsearchClientLike {
    bulk(params: { operations: unknown[]; refresh?: boolean | 'wait_for' }): Promise<{
        items: Array<Partial<Record<string, { status: number; error?: unknown }>>>;
    }>;
    get(params: { index: string; id: string }): Promise<{
        found: boolean;
        _source?: unknown;
        _seq_no?: number;
        _primary_term?: number;
    }>;
    index(params: {
        index: string;
        id: string;
        document: unknown;
        refresh?: boolean | 'wait_for';
        op_type?: 'create' | 'index';
        if_seq_no?: number;
        if_primary_term?: number;
    }): Promise<unknown>;
    search(params: {
        index: string;
        query?: any; // Query DSL (typed as `any` so the official client's request types are accepted)
        sort?: any;
        from?: number;
        size?: number;
        track_total_hits?: boolean;
        ignore_unavailable?: boolean;
    }): Promise<{
        hits: {
            total?: number | { value: number };
            hits: Array<{ _id?: string | null; _source?: unknown }>;
        };
    }>;
    indices: {
        exists(params: { index: string }): Promise<boolean>;
        create(params: { index: string; mappings?: any; settings?: any }): Promise<unknown>;
        delete(params: { index: string }): Promise<unknown>;
        updateAliases(params: { actions: any[] }): Promise<unknown>;
    };
}

export interface ElasticsearchReadModelStoreOptions {
    indexPrefix?: string; // Prepended to collection names, e.g. 'prod-' (default: '')
    /** Index holding the projection checkpoints (default: 'eventstore-projections') */
    checkpointIndex?: string;
    /**
     * Refresh after each batch: `'wait_for'` (default) makes changes searchable before the commit
     * returns, which read-your-writes needs; `false` gives the highest indexing throughput.
     */
    refresh?: boolean | 'wait_for';
}

export interface StoredCheckpoint {
    checkpoint: ProjectionCheckpoint;
    generation: string; // New for every reset; each generation writes its own indices
    seqNo?: number;
    primaryTerm?: number;
}

// Last change applied to a document (event position and the change's ordinal within the event):
// guards against applying older changes again
export const POSITION_FIELDS = ['es_tx', 'es_pos', 'es_ord'] as const;

export const RESET_ATTEMPTS = 5;

export const SKIP_OLDER = `
def s = ctx._source;
boolean older = false;
if (s.es_tx != null) {
  long tx = ((Number) s.es_tx).longValue();
  long pos = ((Number) s.es_pos).longValue();
  long ord = s.es_ord == null ? 0 : ((Number) s.es_ord).longValue();
  long ptx = ((Number) params.tx).longValue();
  long ppos = ((Number) params.pos).longValue();
  long pord = ((Number) params.ord).longValue();
  older = tx > ptx || (tx == ptx && (pos > ppos || (pos == ppos && ord >= pord)));
}`;

export const STAMP = 's.es_tx = params.tx; s.es_pos = params.pos; s.es_ord = params.ord;';

export const UPSERT_SCRIPT = `${SKIP_OLDER}
if (older) { ctx.op = 'noop'; } else { s.putAll(params.doc); ${STAMP} }`;

export const INCREMENT_SCRIPT = `${SKIP_OLDER}
if (older) { ctx.op = 'noop'; } else {
  for (entry in params.values.entrySet()) {
    def value = s[entry.getKey()];
    s[entry.getKey()] = (value == null ? 0 : value) + entry.getValue();
  }
  ${STAMP}
}`;


/**
 * Document id of a key: the value of a single key column, or the JSON array of all key values
 */
export function documentId(key: ReadModelRow): string {
    const values = Object.values(key);
    return values.length === 1 ? String(values[0]) : JSON.stringify(values);
}

/**
 * Mappings for a new index: strings are keywords (exact filters and sorting work as with
 * PostgreSQL columns) unless the collection maps them differently, e.g. as `text` for search.
 */
export function mappingsOf(collection: ReadModelCollection): Record<string, unknown> {
    const custom = collection.elasticsearch?.mappings ?? {};
    const keyProperties = Object.fromEntries(keyColumns(collection).map(column => [column, { type: 'keyword' }]));

    return {
        dynamic_templates: [{ strings_as_keywords: { match_mapping_type: 'string', mapping: { type: 'keyword', ignore_above: 8191 } } }],
        ...custom,
        properties: {
            ...keyProperties,
            es_tx: { type: 'long' },
            es_pos: { type: 'long' },
            es_ord: { type: 'long' },
            ...(custom.properties as Record<string, unknown> | undefined),
        },
    };
}

export function toParams(change: ReadModelChange): { tx: number; pos: number; ord: number } {
    return { tx: Number(change.position.transactionId), pos: change.position.globalPosition, ord: change.ordinal ?? 0 };
}

export function withoutPosition(source: unknown): ReadModelRow {
    const row = { ...(source as ReadModelRow) };
    for (const field of POSITION_FIELDS) delete row[field];
    return row;
}


export function statusOf(err: unknown): number | undefined {
    const error = err as { meta?: { statusCode?: number }; statusCode?: number } | undefined;
    return error?.meta?.statusCode ?? error?.statusCode;
}

export function messageOf(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
