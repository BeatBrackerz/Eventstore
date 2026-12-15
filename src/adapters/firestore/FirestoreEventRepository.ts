import type {CreateEventInput, CreateSnapshotInput, EventRecord, QueryEventsOptions, SnapshotRecord} from "../../domain/index.js";
import type {IEventRepository, ISequenceRepository, ISnapshotRepository, ReadAllQuery, ReadAllResult} from "../../ports/index.js";
import {groupByStream, newEventRecord, newSnapshotRecord, pad, readAllResult, snapshotsNewestFirst} from "../shared/records.js";

/**
 * Minimal subset of the Firestore server SDK used by the Firestore adapters: a `Firestore`
 * instance from `@google-cloud/firestore` (or `firebase-admin`'s `getFirestore()`) satisfies it.
 */
export interface FirestoreLike {
    collection(path: string): FirestoreQueryLike & { doc(id: string): FirestoreDocRefLike };
    runTransaction<T>(work: (tx: FirestoreTransactionLike) => Promise<T>, options?: { maxAttempts?: number }): Promise<T>;
}

export interface FirestoreDocRefLike {
    get(): Promise<{ exists: boolean; data(): any }>;
    create(data: any): Promise<unknown>;
    update(data: any): Promise<unknown>;
    delete(): Promise<unknown>;
}

export interface FirestoreQueryLike {
    where(field: string, op: string, value: unknown): FirestoreQueryLike;
    orderBy(field: string, direction?: 'asc' | 'desc'): FirestoreQueryLike;
    limit(n: number): FirestoreQueryLike;
    get(): Promise<{ docs: Array<{ data(): any; ref: FirestoreDocRefLike }> }>;
}

export interface FirestoreTransactionLike {
    get(ref: FirestoreDocRefLike): Promise<{ exists: boolean; data(): any }>;
    set(ref: FirestoreDocRefLike, data: object): unknown;
    create(ref: FirestoreDocRefLike, data: object): unknown;
}

/**
 * Options of the Firestore adapters
 */
export interface FirestoreAdapterOptions {
    collectionPrefix?: string; // Prefix of the collections (default: 'es_')
}

/**
 * Composite indexes the adapters' queries need (firestore.indexes.json). The emulator does not
 * require them; production does.
 */
export const firestoreIndexes = (prefix = 'es_') => ({
    indexes: [
        { collectionGroup: `${prefix}events`, queryScope: 'COLLECTION', fields: [
            { fieldPath: 'aggregate_type', order: 'ASCENDING' }, { fieldPath: 'aggregate_id', order: 'ASCENDING' }, { fieldPath: 'sequence_number', order: 'ASCENDING' }] },
        { collectionGroup: `${prefix}events`, queryScope: 'COLLECTION', fields: [
            { fieldPath: 'type', order: 'ASCENDING' }, { fieldPath: 'global_position', order: 'DESCENDING' }] },
        { collectionGroup: `${prefix}snapshots`, queryScope: 'COLLECTION', fields: [
            { fieldPath: 'aggregate_type', order: 'ASCENDING' }, { fieldPath: 'aggregate_id', order: 'ASCENDING' }, { fieldPath: 'sequence_number', order: 'DESCENDING' }] },
    ],
});

const SCAN = 1000;
// Every append contends for the log head: allow more attempts than the SDK's default of 5
const MAX_ATTEMPTS = 30;

class Collections {
    readonly events; readonly streams; readonly log; readonly snapshots;

    constructor(readonly db: FirestoreLike, options: FirestoreAdapterOptions) {
        const prefix = options.collectionPrefix ?? 'es_';
        this.events = db.collection(`${prefix}events`);
        this.streams = db.collection(`${prefix}streams`);
        this.log = db.collection(`${prefix}log`).doc('head');
        this.snapshots = db.collection(`${prefix}snapshots`);
    }

    stream(aggregateType: string, aggregateId: string): FirestoreDocRefLike {
        return this.streams.doc(`${encodeURIComponent(aggregateType)}~${encodeURIComponent(aggregateId)}`);
    }

    streamEvents(aggregateType: string, aggregateId: string): FirestoreQueryLike {
        return this.events.where('aggregate_type', '==', aggregateType).where('aggregate_id', '==', aggregateId);
    }
}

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

/**
 * Sequence numbers of the Firestore adapters (collection es_streams)
 */
export class FirestoreSequenceRepository implements ISequenceRepository {
    private readonly c: Collections;

    constructor(db: FirestoreLike, options: FirestoreAdapterOptions = {}) {
        this.c = new Collections(db, options);
    }

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return Number((await this.c.stream(aggregateType, aggregateId).get()).data()?.last_sequence ?? 0);
    }

    async getNextSequence(aggregateId: string, aggregateType: string, count = 1): Promise<number> {
        const ref = this.c.stream(aggregateType, aggregateId);
        return this.c.db.runTransaction(async tx => {
            const doc = await tx.get(ref);
            const current = Number(doc.exists ? doc.data().last_sequence : 0);
            tx.set(ref, { last_sequence: current + count });
            return current + 1;
        });
    }
}

/**
 * Snapshots of the Firestore adapters (collection es_snapshots)
 */
export class FirestoreSnapshotRepository implements ISnapshotRepository {
    private readonly c: Collections;

    constructor(db: FirestoreLike, options: FirestoreAdapterOptions = {}) {
        this.c = new Collections(db, options);
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        const record = newSnapshotRecord(snapshot, new Date().toISOString());
        await this.c.db.runTransaction(async tx => { tx.create(this.c.snapshots.doc(record.id), { ...record }); });
        return record;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId);
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, ['<=', sequenceNumber]);
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, ['>', afterSequence]);
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const docs = (await this.query(aggregateType, aggregateId).get()).docs;
        const ordered = snapshotsNewestFirst(docs.map(d => d.data()));
        const doomed = new Set(ordered.slice(Math.max(0, keepCount)).map(s => s.id));
        const refs = docs.filter(d => doomed.has(d.data().id)).map(d => d.ref);
        for (const ref of refs) await ref.delete();
        return refs.length;
    }

    private async newest(aggregateType: string, aggregateId: string, condition?: [string, number]): Promise<SnapshotRecord | null> {
        let query = this.query(aggregateType, aggregateId);
        if (condition) query = query.where('sequence_number', condition[0], condition[1]);
        // A few candidates with the highest sequence number, ordered by time here (no extra index needed)
        const docs = (await query.orderBy('sequence_number', 'desc').limit(20).get()).docs.map(d => d.data() as SnapshotRecord);
        return snapshotsNewestFirst(docs)[0] ?? null;
    }

    private query(aggregateType: string, aggregateId: string): FirestoreQueryLike {
        return this.c.snapshots.where('aggregate_type', '==', aggregateType).where('aggregate_id', '==', aggregateId);
    }
}
