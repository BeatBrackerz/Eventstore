import {type CreateEventInput, type CreateSnapshotInput, type EventRecord, EventStoreError, type QueryEventsOptions, type SnapshotRecord} from "../../domain/index.js";
import type {IEventRepository, ISequenceRepository, ISnapshotRepository} from "../../ports/index.js";
import {groupByStream, newEventRecord, newSnapshotRecord, pad, selectEvents, snapshotsNewestFirst} from "../shared/records.js";

/**
 * Minimal subset of a CouchDB database used by the CouchDB adapters: `nano`'s `DocumentScope`
 * (`nano(url).use('events')`) satisfies it structurally.
 */
export interface CouchDbLike {
    get(id: string): Promise<any>;
    bulk(body: { docs: object[] }): Promise<Array<{ id: string; rev?: string; error?: string; reason?: string }>>;
    list(params: { startkey?: string; endkey?: string; include_docs?: boolean; descending?: boolean; limit?: number }): Promise<{ rows: Array<{ id: string; value?: { rev: string }; doc?: any }> }>;
    find(query: { selector: object; limit?: number; bookmark?: string }): Promise<{ docs: any[]; bookmark?: string }>;
}

const MAX_RETRIES = 20;
const PAGE = 1000;

/**
 * Event repository for CouchDB.
 *
 * CouchDB has no transactions. Each append writes one document per aggregate holding all its
 * new events; the document id is derived from the aggregate and its first sequence number, so two
 * concurrent appends to the same aggregate compute the same id and one of them conflicts – it is
 * retried with the new head. An append is atomic per aggregate (an append to several aggregates can
 * partly succeed). There is no global commit order: readAll and projections are not supported.
 */
export class CouchDbEventRepository implements IEventRepository {
    constructor(private readonly db: CouchDbLike) {}

    async saveEvent(event: CreateEventInput, sequenceNumber: number): Promise<EventRecord> {
        return (await this.saveEvents([{ event, sequenceNumber }]))[0];
    }

    async saveEvents(events: Array<{ event: CreateEventInput; sequenceNumber: number }>): Promise<EventRecord[]> {
        const createdAt = new Date().toISOString();
        const records = events.map(({ event, sequenceNumber }) => newEventRecord(event, sequenceNumber, createdAt));
        const results = await this.db.bulk({ docs: batches(records) });
        const failed = results.find(r => r.error);
        if (failed) throw new EventStoreError(`Failed to save events: ${failed.error} ${failed.reason ?? ''} (${failed.id})`.trim(), failed);
        return records;
    }

    async appendEvents(events: CreateEventInput[]): Promise<EventRecord[]> {
        const saved = new Map<CreateEventInput, EventRecord>();
        let pending = groupByStream(events);

        for (let attempt = 0; pending.length > 0; attempt++) {
            if (attempt === MAX_RETRIES) throw new EventStoreError(`Failed to append events: ${pending.length} aggregate(s) kept changing`);
            const createdAt = new Date().toISOString();
            const attemptRecords = await Promise.all(pending.map(async group => {
                const last = await this.head(group.aggregateType, group.aggregateId);
                return group.events.map((event, i) => [event, newEventRecord(event, last + i + 1, createdAt)] as const);
            }));
            const results = await this.db.bulk({ docs: attemptRecords.map(pairs => batchDoc(pairs.map(([, r]) => r))) });

            const retry: typeof pending = [];
            results.forEach((result, i) => {
                if (!result.error) attemptRecords[i].forEach(([event, record]) => saved.set(event, record));
                else if (result.error === 'conflict') retry.push(pending[i]);
                else throw new EventStoreError(`Failed to append events: ${result.error} ${result.reason ?? ''}`.trim(), result);
            });
            pending = retry;
        }
        return events.map(event => saved.get(event)!);
    }

    async findEvents(options: QueryEventsOptions): Promise<EventRecord[]> {
        if (options.aggregate_id !== undefined && options.aggregate_type !== undefined) {
            return selectEvents(await this.stream(options.aggregate_type, options.aggregate_id), options);
        }
        const selector: Record<string, unknown> = { kind: 'events' };
        if (options.aggregate_id !== undefined) selector.aggregate_id = options.aggregate_id;
        if (options.aggregate_type !== undefined) selector.aggregate_type = options.aggregate_type;
        if (options.type !== undefined) selector.events = { $elemMatch: { type: options.type } };
        const docs = await findAll(this.db, selector);
        return selectEvents(docs.flatMap(d => d.events as EventRecord[]), options);
    }

    async findEventsByAggregate(aggregateId: string, aggregateType: string, fromSequence?: number): Promise<EventRecord[]> {
        return this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, from_sequence: fromSequence });
    }

    async findEventsByType(type: string, limit?: number): Promise<EventRecord[]> {
        return this.findEvents({ type, limit, order: 'desc' });
    }

    async findLatestEvent(aggregateId: string, aggregateType: string): Promise<EventRecord | null> {
        const { rows } = await this.db.list({ ...descending(streamPrefix(aggregateType, aggregateId)), include_docs: true, limit: 1 });
        return (rows[0]?.doc?.events as EventRecord[] | undefined)?.at(-1) ?? null;
    }

    /** Last sequence number of an aggregate (0 if it has no events) */
    async head(aggregateType: string, aggregateId: string): Promise<number> {
        const { rows } = await this.db.list({ ...descending(streamPrefix(aggregateType, aggregateId)), include_docs: true, limit: 1 });
        const doc = rows[0]?.doc;
        return doc ? doc.first + doc.events.length - 1 : 0;
    }

    private async stream(aggregateType: string, aggregateId: string): Promise<EventRecord[]> {
        const prefix = streamPrefix(aggregateType, aggregateId);
        const events: EventRecord[] = [];
        for (let startkey = prefix; ;) {
            const { rows } = await this.db.list({ startkey, endkey: `${prefix}￰`, include_docs: true, limit: PAGE + 1 });
            for (const row of rows.slice(0, PAGE)) events.push(...row.doc.events);
            if (rows.length <= PAGE) return events;
            startkey = rows[PAGE].id;
        }
    }
}

/**
 * Sequence numbers of the CouchDB adapters: read from the aggregate's last events document.
 * CouchDB cannot reserve numbers; appends allocate them themselves (CouchDbEventRepository.appendEvents).
 */
export class CouchDbSequenceRepository implements ISequenceRepository {
    private readonly events: CouchDbEventRepository;

    constructor(db: CouchDbLike) {
        this.events = new CouchDbEventRepository(db);
    }

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return this.events.head(aggregateType, aggregateId);
    }

    async getNextSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return (await this.events.head(aggregateType, aggregateId)) + 1;
    }
}

/**
 * Snapshots of the CouchDB adapters: one document per snapshot, keyed by aggregate and sequence number
 */
export class CouchDbSnapshotRepository implements ISnapshotRepository {
    constructor(private readonly db: CouchDbLike) {}

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        return (await this.saveSnapshots([snapshot]))[0];
    }

    async saveSnapshots(snapshots: CreateSnapshotInput[]): Promise<SnapshotRecord[]> {
        const createdAt = new Date().toISOString();
        const records = snapshots.map(s => newSnapshotRecord(s, createdAt));
        if (records.length === 0) return records;
        const results = await this.db.bulk({
            docs: records.map(r => ({ _id: `${snapshotPrefix(r.aggregate_type, r.aggregate_id)}${pad(r.sequence_number)}:${r.created_at}:${r.id}`, kind: 'snapshot', snapshot: r })),
        });
        const failed = results.find(r => r.error);
        if (failed) throw new EventStoreError(`Failed to save snapshot: ${failed.error}`, failed);
        return records;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return (await this.list(aggregateType, aggregateId, `${snapshotPrefix(aggregateType, aggregateId)}￰`, 1))[0]?.snapshot ?? null;
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        if (sequenceNumber < 0) return null;
        return (await this.list(aggregateType, aggregateId, `${snapshotPrefix(aggregateType, aggregateId)}${pad(sequenceNumber)}:￰`, 1))[0]?.snapshot ?? null;
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        const latest = await this.findLatestSnapshot(aggregateId, aggregateType);
        return latest && latest.sequence_number > afterSequence ? latest : null;
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const all = await this.list(aggregateType, aggregateId, `${snapshotPrefix(aggregateType, aggregateId)}￰`);
        const ordered = snapshotsNewestFirst(all.map(d => d.snapshot));
        const doomed = new Set(ordered.slice(Math.max(0, keepCount)).map(s => s.id));
        const docs = all.filter(d => doomed.has(d.snapshot.id)).map(d => ({ _id: d._id, _rev: d._rev, _deleted: true }));
        if (docs.length) await this.db.bulk({ docs });
        return docs.length;
    }

    private async list(aggregateType: string, aggregateId: string, startkey: string, limit?: number): Promise<Array<{ _id: string; _rev: string; snapshot: SnapshotRecord }>> {
        const { rows } = await this.db.list({ startkey, endkey: snapshotPrefix(aggregateType, aggregateId), descending: true, include_docs: true, ...(limit ? { limit } : {}) });
        return rows.map(r => r.doc);
    }
}

function streamPrefix(aggregateType: string, aggregateId: string): string {
    return `e:${encodeURIComponent(aggregateType)}:${encodeURIComponent(aggregateId)}:`;
}

function snapshotPrefix(aggregateType: string, aggregateId: string): string {
    return `s:${encodeURIComponent(aggregateType)}:${encodeURIComponent(aggregateId)}:`;
}

function descending(prefix: string) {
    return { startkey: `${prefix}￰`, endkey: prefix, descending: true };
}

/** One document per aggregate and append, id: aggregate + first sequence number */
function batchDoc(records: EventRecord[]): object {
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
function batches(records: EventRecord[]): object[] {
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

async function findAll(db: CouchDbLike, selector: object): Promise<any[]> {
    const docs: any[] = [];
    for (let bookmark: string | undefined; ;) {
        const page = await db.find({ selector, limit: PAGE, ...(bookmark ? { bookmark } : {}) });
        docs.push(...page.docs);
        if (page.docs.length < PAGE || !page.bookmark) return docs;
        bookmark = page.bookmark;
    }
}
