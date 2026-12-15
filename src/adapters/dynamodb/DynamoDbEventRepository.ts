import {randomInt} from "node:crypto";
import {type CreateEventInput, type EventRecord, EventStoreError, type QueryEventsOptions} from "../../domain/index.js";
import type {IEventRepository, ReadAllQuery, ReadAllResult} from "../../ports/index.js";
import {groupByStream, newEventRecord, pad, readAllResult, selectEvents} from "../shared/records.js";
import {
    casUpdate,
    type DynamoDbAdapterOptions,
    type DynamoDbDocumentLike,
    logHead,
    logPartition,
    queryAll,
    streamHead,
    streamKey,
    toRecord,
    BUCKET,
    MAX_ACTIONS,
    MAX_RETRIES,
    SCAN,
} from "./DynamoDbClient.js";

/**
 * Event repository for DynamoDB.
 *
 * An append is one transaction: it moves the log head from the value it read (a condition), the
 * heads of the aggregates' streams, and writes each event twice – into its stream and into the
 * log. Concurrent appends fail the condition and are retried, so positions follow commit order.
 * One append holds at most 49 events (DynamoDB allows 100 actions per transaction).
 */
export class DynamoDbEventRepository implements IEventRepository {
    private readonly table: string;

    constructor(private readonly db: DynamoDbDocumentLike, options: DynamoDbAdapterOptions) {
        this.table = options.tableName;
    }

    async saveEvent(event: CreateEventInput, sequenceNumber: number): Promise<EventRecord> {
        return (await this.saveEvents([{ event, sequenceNumber }]))[0];
    }

    async saveEvents(events: Array<{ event: CreateEventInput; sequenceNumber: number }>): Promise<EventRecord[]> {
        return this.write(events.map(e => e.event), (head, _, createdAt) =>
            events.map(({ event, sequenceNumber }, i) => newEventRecord(event, sequenceNumber, createdAt, head + i + 1)), false);
    }

    async appendEvents(events: CreateEventInput[]): Promise<EventRecord[]> {
        return this.write(events, (head, last, createdAt) => {
            const next = new Map(last);
            let position = head;
            return events.map(event => {
                const key = streamKey(event.aggregate_type, event.aggregate_id);
                const sequence = next.get(key)! + 1;
                next.set(key, sequence);
                return newEventRecord(event, sequence, createdAt, ++position);
            });
        }, true);
    }

    async findEvents(options: QueryEventsOptions): Promise<EventRecord[]> {
        if (options.aggregate_id !== undefined && options.aggregate_type !== undefined) {
            const from = `e#${pad(options.from_sequence ?? 0)}`, to = `e#${pad(options.to_sequence ?? 9_999_999_999)}`;
            const items = await queryAll(this.db, this.table, {
                KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
                ExpressionAttributeValues: { ':pk': streamKey(options.aggregate_type, options.aggregate_id), ':from': from, ':to': to },
                ScanIndexForward: options.order !== 'desc',
            }, options.limit);
            return items.map(toRecord<EventRecord>);
        }
        // Without an aggregate: read the whole log (expensive on large stores)
        const head = await logHead(this.db, this.table);
        return selectEvents(await this.scanLog(0, head, Infinity), options);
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
        const head = await logHead(this.db, this.table);
        const scanned = await this.scanLog(query.after.globalPosition, head, SCAN);
        const complete = scanned.length < SCAN || scanned.at(-1)!.global_position === head;
        return readAllResult(query, scanned, head, complete);
    }

    private async write(
        events: CreateEventInput[],
        build: (head: number, last: Map<string, number>, createdAt: string) => EventRecord[],
        conditionalStreams: boolean
    ): Promise<EventRecord[]> {
        if (events.length === 0) return [];
        const groups = groupByStream(events);
        if (1 + groups.length + 2 * events.length > MAX_ACTIONS) {
            throw new EventStoreError(`DynamoDB appends at most ${Math.floor((MAX_ACTIONS - 2) / 2)} events at once (${events.length} given)`);
        }

        for (let attempt = 0; ; attempt++) {
            const head = await logHead(this.db, this.table);
            const last = new Map<string, number>();
            for (const g of groups) last.set(streamKey(g.aggregateType, g.aggregateId), await streamHead(this.db, this.table, g.aggregateType, g.aggregateId));
            const records = build(head, last, new Date().toISOString());

            const highest = new Map<string, number>();
            for (const r of records) {
                const key = streamKey(r.aggregate_type, r.aggregate_id);
                highest.set(key, Math.max(highest.get(key) ?? 0, r.sequence_number));
            }

            try {
                await this.db.transactWrite({
                    TransactItems: [
                        casUpdate(this.table, { pk: 'log', sk: 'head' }, 'head', head, head + records.length),
                        ...[...highest].map(([pk, sequence]) => conditionalStreams
                            ? casUpdate(this.table, { pk, sk: 'head' }, 'last_sequence', last.get(pk)!, sequence)
                            : { Update: {
                                TableName: this.table, Key: { pk, sk: 'head' },
                                UpdateExpression: 'SET last_sequence = :s',
                                ConditionExpression: 'attribute_not_exists(last_sequence) OR last_sequence < :s',
                                ExpressionAttributeValues: { ':s': sequence },
                            } }),
                        ...records.flatMap(r => [
                            { Put: { TableName: this.table, Item: { ...r, pk: streamKey(r.aggregate_type, r.aggregate_id), sk: `e#${pad(r.sequence_number)}` }, ConditionExpression: 'attribute_not_exists(pk)' } },
                            { Put: { TableName: this.table, Item: { ...r, pk: logPartition(r.global_position!), sk: pad(r.global_position!, 16) }, ConditionExpression: 'attribute_not_exists(pk)' } },
                        ]),
                    ],
                });
                return records;
            } catch (err) {
                const name = (err as { name?: string })?.name;
                const retryable = name === 'TransactionCanceledException' || name === 'TransactionConflictException' || name === 'ConditionalCheckFailedException';
                if (!retryable || attempt >= MAX_RETRIES) {
                    throw new EventStoreError(`Failed to append events to DynamoDB: ${(err as Error)?.message ?? err}`, err);
                }
                await new Promise(resolve => setTimeout(resolve, randomInt(1 + Math.min(200, 5 * 2 ** attempt))));
            }
        }
    }

    /** Events with positions in (after, head], at most `max` */
    private async scanLog(after: number, head: number, max: number): Promise<EventRecord[]> {
        const events: EventRecord[] = [];
        if (after >= head) return events;
        for (let bucket = Math.floor((after + 1) / BUCKET); bucket <= Math.floor(head / BUCKET) && events.length < max; bucket++) {
            const items = await queryAll(this.db, this.table, {
                KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
                ExpressionAttributeValues: { ':pk': logPartition(bucket * BUCKET), ':from': pad(after + 1, 16), ':to': pad(head, 16) },
            }, max - events.length);
            events.push(...items.map(toRecord<EventRecord>));
        }
        return events;
    }
}
