import {type CreateEventInput, type EventRecord, EventStoreError, type QueryEventsOptions} from "../../domain/index.js";
import type {IEventRepository, TransportInfo} from "../../ports/index.js";
import {groupByStream, newEventRecord, selectEvents} from "../shared/records.js";
import {batchDoc, batches, type CouchDbLike, descending, findAll, MAX_RETRIES, PAGE, streamPrefix, couchDbTransport} from "./CouchDbClient.js";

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

    transport(): TransportInfo {
        return couchDbTransport(this.db);
    }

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
