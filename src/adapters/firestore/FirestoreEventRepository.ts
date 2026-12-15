import type {CreateEventInput, EventRecord, QueryEventsOptions} from "../../domain/index.js";
import type {IEventRepository, ReadAllQuery, ReadAllResult} from "../../ports/index.js";
import {groupByStream, newEventRecord, pad, readAllResult} from "../shared/records.js";
import {
    Collections,
    type FirestoreAdapterOptions,
    type FirestoreDocRefLike,
    type FirestoreLike,
    type FirestoreQueryLike,
    MAX_ATTEMPTS,
    SCAN,
} from "./FirestoreClient.js";

/**
 * Event repository for Firestore. An append is one transaction that reads and moves the log's head
 * document; Firestore serializes transactions on it, so positions follow commit order.
 * One append holds at most 498 events (500 writes per transaction).
 */
export class FirestoreEventRepository implements IEventRepository {
    private readonly c: Collections;

    constructor(db: FirestoreLike, options: FirestoreAdapterOptions = {}) {
        this.c = new Collections(db, options);
    }

    async saveEvent(event: CreateEventInput, sequenceNumber: number): Promise<EventRecord> {
        return (await this.saveEvents([{ event, sequenceNumber }]))[0];
    }

    async saveEvents(events: Array<{ event: CreateEventInput; sequenceNumber: number }>): Promise<EventRecord[]> {
        return this.write(events.map(e => e.event), (head, _, createdAt) =>
            events.map(({ event, sequenceNumber }, i) => newEventRecord(event, sequenceNumber, createdAt, head + i + 1)));
    }

    async appendEvents(events: CreateEventInput[]): Promise<EventRecord[]> {
        return this.write(events, (head, last, createdAt) => {
            const next = new Map(last);
            return events.map((event, i) => {
                const key = JSON.stringify([event.aggregate_type, event.aggregate_id]);
                next.set(key, next.get(key)! + 1);
                return newEventRecord(event, next.get(key)!, createdAt, head + i + 1);
            });
        });
    }

    async findEvents(options: QueryEventsOptions): Promise<EventRecord[]> {
        let query: FirestoreQueryLike = this.c.events;
        if (options.aggregate_type !== undefined) query = query.where('aggregate_type', '==', options.aggregate_type);
        if (options.aggregate_id !== undefined) query = query.where('aggregate_id', '==', options.aggregate_id);
        if (options.type !== undefined) query = query.where('type', '==', options.type);
        if (options.from_sequence !== undefined) query = query.where('sequence_number', '>=', options.from_sequence);
        if (options.to_sequence !== undefined) query = query.where('sequence_number', '<=', options.to_sequence);
        const byStream = options.aggregate_id !== undefined || options.from_sequence !== undefined || options.to_sequence !== undefined;
        query = query.orderBy(byStream ? 'sequence_number' : 'global_position', options.order === 'desc' ? 'desc' : 'asc');
        if (options.limit) query = query.limit(options.limit);
        return (await query.get()).docs.map(d => d.data());
    }

    async findEventsByAggregate(aggregateId: string, aggregateType: string, fromSequence?: number): Promise<EventRecord[]> {
        return this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, from_sequence: fromSequence });
    }

    async findEventsByType(type: string, limit?: number): Promise<EventRecord[]> {
        return this.findEvents({ type, limit, order: 'desc' });
    }

    async findLatestEvent(aggregateId: string, aggregateType: string): Promise<EventRecord | null> {
        return (await this.findEvents({ aggregate_id: aggregateId, aggregate_type: aggregateType, order: 'desc', limit: 1 }))[0] ?? null;
    }

    async readAll(query: ReadAllQuery): Promise<ReadAllResult> {
        const head = Number((await this.c.log.get()).data()?.head ?? 0);
        const scanned: EventRecord[] = (await this.c.events
            .where('global_position', '>', query.after.globalPosition)
            .where('global_position', '<=', head)
            .orderBy('global_position')
            .limit(SCAN)
            .get()).docs.map(d => d.data());
        return readAllResult(query, scanned, head, scanned.length < SCAN);
    }

    private write(events: CreateEventInput[], build: (head: number, last: Map<string, number>, createdAt: string) => EventRecord[]): Promise<EventRecord[]> {
        if (events.length === 0) return Promise.resolve([]);
        const groups = groupByStream(events);
        // The callback may run several times (contention): it builds everything from what it reads
        return this.c.db.runTransaction(async tx => {
            const log = await tx.get(this.c.log);
            const head = Number(log.exists ? log.data().head : 0);
            const last = new Map<string, number>();
            const refs = new Map<string, FirestoreDocRefLike>();
            for (const g of groups) {
                const key = JSON.stringify([g.aggregateType, g.aggregateId]);
                const ref = this.c.stream(g.aggregateType, g.aggregateId);
                const stream = await tx.get(ref);
                refs.set(key, ref);
                last.set(key, Number(stream.exists ? stream.data().last_sequence : 0));
            }
            const records = build(head, last, new Date().toISOString());

            const highest = new Map(last);
            for (const r of records) {
                const key = JSON.stringify([r.aggregate_type, r.aggregate_id]);
                highest.set(key, Math.max(highest.get(key)!, r.sequence_number));
            }
            tx.set(this.c.log, { head: head + records.length });
            for (const [key, sequence] of highest) tx.set(refs.get(key)!, { last_sequence: sequence });
            // One document per aggregate and sequence number: create() fails if the number is taken
            for (const r of records) tx.create(this.c.events.doc(`${encodeURIComponent(r.aggregate_type)}~${encodeURIComponent(r.aggregate_id)}~${pad(r.sequence_number)}`), { ...r });
            return records;
        }, { maxAttempts: MAX_ATTEMPTS });
    }
}
