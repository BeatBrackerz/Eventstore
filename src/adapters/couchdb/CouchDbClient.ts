import type {TransportInfo} from "../../ports/index.js";
import {urlTransport} from "../shared/transport.js";
import type {EventRecord} from "../../domain/index.js";
import {groupByStream, pad} from "../shared/records.js";

/**
 * Minimal subset of a CouchDB database used by the CouchDB adapters: `nano`'s `DocumentScope`
 * (`nano(url).use('events')`) satisfies it structurally.
 */
export interface CouchDbLike {
    config?: { url?: string };
    get(id: string): Promise<any>;
    bulk(body: { docs: object[] }): Promise<Array<{ id: string; rev?: string; error?: string; reason?: string }>>;
    list(params: { startkey?: string; endkey?: string; include_docs?: boolean; descending?: boolean; limit?: number }): Promise<{ rows: Array<{ id: string; value?: { rev: string }; doc?: any }> }>;
    find(query: { selector: object; limit?: number; bookmark?: string }): Promise<{ docs: any[]; bookmark?: string }>;
}

export const MAX_RETRIES = 20;
export const PAGE = 1000;

export function streamPrefix(aggregateType: string, aggregateId: string): string {
    return `e:${encodeURIComponent(aggregateType)}:${encodeURIComponent(aggregateId)}:`;
}

export function snapshotPrefix(aggregateType: string, aggregateId: string): string {
    return `s:${encodeURIComponent(aggregateType)}:${encodeURIComponent(aggregateId)}:`;
}

export function descending(prefix: string) {
    return { startkey: `${prefix}￰`, endkey: prefix, descending: true };
}

/** One document per aggregate and append, id: aggregate + first sequence number */
export function batchDoc(records: EventRecord[]): object {
    const first = records[0];
    return {
        _id: `${streamPrefix(first.aggregate_type, first.aggregate_id)}${pad(first.sequence_number)}`,
        kind: 'events',
        aggregate_type: first.aggregate_type,
        aggregate_id: first.aggregate_id,
        first: first.sequence_number,
        events: records,
    };
}

/** Records with given sequence numbers as documents of consecutive runs per aggregate */
export function batches(records: EventRecord[]): object[] {
    const docs: object[] = [];
    for (const group of groupByStream(records)) {
        const own = records.filter(r => r.aggregate_type === group.aggregateType && r.aggregate_id === group.aggregateId)
            .sort((a, b) => a.sequence_number - b.sequence_number);
        let run: EventRecord[] = [];
        for (const record of own) {
            if (run.length && record.sequence_number !== run.at(-1)!.sequence_number + 1) { docs.push(batchDoc(run)); run = []; }
            run.push(record);
        }
        if (run.length) docs.push(batchDoc(run));
    }
    return docs;
}

export async function findAll(db: CouchDbLike, selector: object): Promise<any[]> {
    const docs: any[] = [];
    for (let bookmark: string | undefined; ;) {
        const page = await db.find({ selector, limit: PAGE, ...(bookmark ? { bookmark } : {}) });
        docs.push(...page.docs);
        if (page.docs.length < PAGE || !page.bookmark) return docs;
        bookmark = page.bookmark;
    }
}

/** Transport of a CouchDB database (C5 CRY-04): its server URL */
export function couchDbTransport(db: CouchDbLike): TransportInfo {
    return urlTransport(db.config?.url, 'CouchDB (nano)');
}
