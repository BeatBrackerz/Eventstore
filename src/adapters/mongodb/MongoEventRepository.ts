import type {CreateEventInput, EventRecord, QueryEventsOptions} from "../../domain/index.js";
import type {IEventRepository, LoadedStream, ReadAllQuery, ReadAllResult, StreamQuery, TransportInfo} from "../../ports/index.js";
import {buildAppend, groupByStream, logPosition, newEventRecord} from "../shared/records.js";
import {type MongoAdapterOptions, type MongoClientLike, MongoCollections, type MongoSessionLike, updatedDocument, withoutId} from "./MongoClient.js";

const NO_ID = { projection: { _id: 0 } };

/**
 * Event repository for MongoDB.
 *
 * Every append increments the log's head document in its transaction; concurrent appends
 * conflict on it and the driver retries them, so appends commit one after another and global
 * positions follow commit order (which projections rely on).
 */
export class MongoEventRepository implements IEventRepository {
    private readonly c: MongoCollections;

    constructor(client: MongoClientLike, options: MongoAdapterOptions = {}) {
        this.c = new MongoCollections(client, options);
    }

    transport(): TransportInfo {
        return this.c.transport;
    }

    async saveEvent(event: CreateEventInput, sequenceNumber: number): Promise<EventRecord> {
        return (await this.saveEvents([{ event, sequenceNumber }]))[0];
    }

    async saveEvents(events: Array<{ event: CreateEventInput; sequenceNumber: number }>): Promise<EventRecord[]> {
        return this.c.transaction(async session => {
            const head = await this.advanceLog(session, events.length);
            const createdAt = new Date().toISOString();
            const records = events.map(({ event, sequenceNumber }, i) => newEventRecord(event, sequenceNumber, createdAt, head + i + 1));
            await this.c.events.insertMany(records.map(r => ({ ...r })), { session });
            for (const r of records) {
                await this.c.streams.updateOne({ _id: streamId(r.aggregate_type, r.aggregate_id) },
                    { $max: { last_sequence: r.sequence_number } }, { upsert: true, session });
            }
            return records;
        });
    }

    async appendEvents(events: CreateEventInput[]): Promise<EventRecord[]> {
        if (events.length === 0) return [];
        return this.c.transaction(async session => {
            const head = await this.advanceLog(session, events.length);
            const last = new Map<string, number>();
            for (const group of groupByStream(events)) {
                const id = streamId(group.aggregateType, group.aggregateId);
                const stream = updatedDocument(await this.c.streams.findOneAndUpdate({ _id: id }, { $inc: { last_sequence: group.events.length } },
                    { upsert: true, returnDocument: 'after', session }));
                last.set(id, stream.last_sequence - group.events.length);
            }
            const records = buildAppend(events, g => last.get(streamId(g.aggregateType, g.aggregateId))!, head);
            // insertMany adds _id to the documents it is given: pass copies
            await this.c.events.insertMany(records.map(r => ({ ...r })), { session });
            return records;
        });
    }

    async findEvents(options: QueryEventsOptions): Promise<EventRecord[]> {
        const filter: Record<string, unknown> = {};
        if (options.aggregate_id !== undefined) filter.aggregate_id = options.aggregate_id;
        if (options.aggregate_type !== undefined) filter.aggregate_type = options.aggregate_type;
        if (options.type !== undefined) filter.type = options.type;
        if (options.from_sequence !== undefined || options.to_sequence !== undefined) {
            filter.sequence_number = {
                ...(options.from_sequence !== undefined ? { $gte: options.from_sequence } : {}),
                ...(options.to_sequence !== undefined ? { $lte: options.to_sequence } : {}),
            };
        }
        const direction = options.order === 'desc' ? -1 : 1;
        const sort = options.aggregate_id !== undefined ? { sequence_number: direction } : { global_position: direction };
        return this.c.events.find(filter, { ...NO_ID, sort, ...(options.limit ? { limit: options.limit } : {}) }).toArray();
    }

    async findEventsByAggregate(aggregateId: string, aggregateType: string, fromSequence?: number): Promise<EventRecord[]> {
        return this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, from_sequence: fromSequence });
    }

    async findEventsByType(type: string, limit?: number): Promise<EventRecord[]> {
        return this.c.events.find({ type }, { ...NO_ID, sort: { global_position: -1 }, ...(limit ? { limit } : {}) }).toArray();
    }

    async findLatestEvent(aggregateId: string, aggregateType: string): Promise<EventRecord | null> {
        return (await this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, order: 'desc', limit: 1 }))[0] ?? null;
    }

    async loadStream(query: StreamQuery): Promise<LoadedStream> {
        const snapshot = query.withSnapshot
            ? withoutId<any>(await this.c.snapshots.findOne(
                { aggregate_type: query.aggregateType, aggregate_id: query.aggregateId, ...(query.toSequence !== undefined ? { sequence_number: { $lte: query.toSequence } } : {}) },
                { sort: { sequence_number: -1, created_at: -1, id: -1 } }))
            : null;
        const events = await this.findEvents({
            aggregate_id: query.aggregateId, aggregate_type: query.aggregateType,
            from_sequence: snapshot ? snapshot.sequence_number + 1 : query.fromSequence, to_sequence: query.toSequence,
        });
        return { snapshot, events };
    }

    async readAll(query: ReadAllQuery): Promise<ReadAllResult> {
        // Every event up to the head is committed: the transaction that raised the head wrote it
        const head = Number((await this.c.log.findOne({ _id: 'log' }))?.head ?? 0);
        const filter: Record<string, unknown> = { global_position: { $gt: query.after.globalPosition, $lte: head } };
        if (query.eventTypes) filter.type = { $in: query.eventTypes };
        if (query.aggregateTypes) filter.aggregate_type = { $in: query.aggregateTypes };
        const events: EventRecord[] = await this.c.events.find(filter, { ...NO_ID, sort: { global_position: 1 }, limit: query.limit }).toArray();
        return events.length === query.limit
            ? { events, next: logPosition(events.at(-1)!.global_position!), done: false }
            : { events, next: logPosition(Math.max(head, query.after.globalPosition)), done: true };
    }

    /** Raise the log's head by `count` and return the previous head */
    private async advanceLog(session: MongoSessionLike, count: number): Promise<number> {
        const log = updatedDocument(await this.c.log.findOneAndUpdate({ _id: 'log' }, { $inc: { head: count } }, { upsert: true, returnDocument: 'after', session }));
        return Number(log.head) - count;
    }
}

export function streamId(aggregateType: string, aggregateId: string): string {
    return JSON.stringify([aggregateType, aggregateId]);
}
