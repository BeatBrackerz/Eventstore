import {type CreateEventInput, type CreateSnapshotInput, type EventRecord, EventStoreError, type QueryEventsOptions, type SnapshotRecord} from "../../domain/index.js";
import type {IEventRepository, ISequenceRepository, ISnapshotRepository, ReadAllQuery, ReadAllResult} from "../../ports/index.js";
import {groupByStream, newEventRecord, newSnapshotRecord, pad, readAllResult, selectEvents} from "../shared/records.js";

/**
 * Minimal subset of the DynamoDB document client used by the DynamoDB adapters:
 * `DynamoDBDocument.from(new DynamoDBClient({...}))` from `@aws-sdk/lib-dynamodb` satisfies it.
 */
export interface DynamoDbDocumentLike {
    get(params: object): Promise<{ Item?: Record<string, any> }>;
    query(params: object): Promise<{ Items?: Record<string, any>[]; LastEvaluatedKey?: Record<string, any> }>;
    transactWrite(params: { TransactItems: object[] }): Promise<unknown>;
    put(params: object): Promise<unknown>;
    update(params: object): Promise<{ Attributes?: Record<string, any> }>;
    delete(params: object): Promise<unknown>;
}

/**
 * Options of the DynamoDB adapters. The table needs a string partition key `pk` and a string
 * sort key `sk` (see dynamoDbTableDefinition); all event store items live in it.
 */
export interface DynamoDbAdapterOptions {
    tableName: string;
}

/** Parameters of CreateTable for the event store's table (on-demand capacity) */
export function dynamoDbTableDefinition(tableName: string) {
    return {
        TableName: tableName,
        BillingMode: 'PAY_PER_REQUEST' as const,
        AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' as const }, { AttributeName: 'sk', AttributeType: 'S' as const }],
        KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' as const }, { AttributeName: 'sk', KeyType: 'RANGE' as const }],
    };
}

// Items of the table:
//   log head      pk 'log'                 sk 'head'                  head
//   stream head   pk 's#<type>#<id>'       sk 'head'                  last_sequence
//   event         pk 's#<type>#<id>'       sk 'e#<sequence>'          the event
//   log entry     pk 'l#<position/1000>'   sk '<position>'            the event again, in log order
//   snapshot      pk 's#<type>#<id>'       sk 'n#<sequence>#<time>#<id>'
const BUCKET = 1000;
const MAX_ACTIONS = 100; // per DynamoDB transaction
const MAX_RETRIES = 30;
const SCAN = 1000;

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
            const items = await this.queryAll({
                KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
                ExpressionAttributeValues: { ':pk': streamKey(options.aggregate_type, options.aggregate_id), ':from': from, ':to': to },
                ScanIndexForward: options.order !== 'desc',
            }, options.limit);
            return items.map(toRecord<EventRecord>);
        }
        // Without an aggregate: read the whole log (expensive on large stores)
        const head = await this.logHead();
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
        const head = await this.logHead();
        const scanned = await this.scanLog(query.after.globalPosition, head, SCAN);
        const complete = scanned.length < SCAN || scanned.at(-1)!.global_position === head;
        return readAllResult(query, scanned, head, complete);
    }

    /** Current head of the log (strongly consistent) */
    async logHead(): Promise<number> {
        return Number((await this.db.get({ TableName: this.table, Key: { pk: 'log', sk: 'head' }, ConsistentRead: true })).Item?.head ?? 0);
    }

    async streamHead(aggregateType: string, aggregateId: string): Promise<number> {
        const item = (await this.db.get({ TableName: this.table, Key: { pk: streamKey(aggregateType, aggregateId), sk: 'head' }, ConsistentRead: true })).Item;
        return Number(item?.last_sequence ?? 0);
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
            const head = await this.logHead();
            const last = new Map<string, number>();
            for (const g of groups) last.set(streamKey(g.aggregateType, g.aggregateId), await this.streamHead(g.aggregateType, g.aggregateId));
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
                await new Promise(resolve => setTimeout(resolve, Math.random() * Math.min(200, 5 * 2 ** attempt)));
            }
        }
    }

    /** Events with positions in (after, head], at most `max` */
    private async scanLog(after: number, head: number, max: number): Promise<EventRecord[]> {
        const events: EventRecord[] = [];
        if (after >= head) return events;
        for (let bucket = Math.floor((after + 1) / BUCKET); bucket <= Math.floor(head / BUCKET) && events.length < max; bucket++) {
            const items = await this.queryAll({
                KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
                ExpressionAttributeValues: { ':pk': logPartition(bucket * BUCKET), ':from': pad(after + 1, 16), ':to': pad(head, 16) },
            }, max - events.length);
            events.push(...items.map(toRecord<EventRecord>));
        }
        return events;
    }

    async queryAll(params: Record<string, unknown>, limit = Infinity): Promise<Record<string, any>[]> {
        const items: Record<string, any>[] = [];
        let start: Record<string, any> | undefined;
        do {
            const page = await this.db.query({
                TableName: this.table, ConsistentRead: true, ...params,
                ...(Number.isFinite(limit) ? { Limit: limit - items.length } : {}),
                ...(start ? { ExclusiveStartKey: start } : {}),
            });
            items.push(...(page.Items ?? []));
            start = page.LastEvaluatedKey;
        } while (start && items.length < limit);
        return items;
    }
}

/**
 * Sequence numbers of the DynamoDB adapters (stream head items)
 */
export class DynamoDbSequenceRepository implements ISequenceRepository {
    private readonly events: DynamoDbEventRepository;

    constructor(private readonly db: DynamoDbDocumentLike, private readonly options: DynamoDbAdapterOptions) {
        this.events = new DynamoDbEventRepository(db, options);
    }

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return this.events.streamHead(aggregateType, aggregateId);
    }

    /** Reserve `count` numbers with an atomic counter update */
    async getNextSequence(aggregateId: string, aggregateType: string, count = 1): Promise<number> {
        const result = await this.db.update({
            TableName: this.options.tableName,
            Key: { pk: streamKey(aggregateType, aggregateId), sk: 'head' },
            UpdateExpression: 'ADD last_sequence :n',
            ExpressionAttributeValues: { ':n': count },
            ReturnValues: 'UPDATED_NEW',
        });
        return Number(result.Attributes?.last_sequence) - count + 1;
    }
}

/**
 * Snapshots of the DynamoDB adapters (items in the aggregate's partition)
 */
export class DynamoDbSnapshotRepository implements ISnapshotRepository {
    private readonly table: string;
    private readonly events: DynamoDbEventRepository;

    constructor(private readonly db: DynamoDbDocumentLike, options: DynamoDbAdapterOptions) {
        this.table = options.tableName;
        this.events = new DynamoDbEventRepository(db, options);
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        const record = newSnapshotRecord(snapshot, new Date().toISOString());
        await this.db.put({ TableName: this.table, Item: { ...record, pk: streamKey(record.aggregate_type, record.aggregate_id), sk: snapshotKey(record) } });
        return record;
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.newest(aggregateType, aggregateId, 'n#￿');
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return sequenceNumber < 0 ? null : this.newest(aggregateType, aggregateId, `n#${pad(sequenceNumber)}#￿`);
    }

    async findLatestSnapshotAfter(aggregateId: string, aggregateType: string, afterSequence: number): Promise<SnapshotRecord | null> {
        const latest = await this.findLatestSnapshot(aggregateId, aggregateType);
        return latest && latest.sequence_number > afterSequence ? latest : null;
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const items = await this.events.queryAll({
            KeyConditionExpression: 'pk = :pk AND begins_with(sk, :n)',
            ExpressionAttributeValues: { ':pk': streamKey(aggregateType, aggregateId), ':n': 'n#' },
            ScanIndexForward: false,
        });
        const doomed = items.slice(Math.max(0, keepCount));
        for (const item of doomed) await this.db.delete({ TableName: this.table, Key: { pk: item.pk, sk: item.sk } });
        return doomed.length;
    }

    private async newest(aggregateType: string, aggregateId: string, below: string): Promise<SnapshotRecord | null> {
        const [item] = await this.events.queryAll({
            KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
            ExpressionAttributeValues: { ':pk': streamKey(aggregateType, aggregateId), ':from': 'n#', ':to': below },
            ScanIndexForward: false,
        }, 1);
        return item ? toRecord<SnapshotRecord>(item) : null;
    }
}

function streamKey(aggregateType: string, aggregateId: string): string {
    return `s#${encodeURIComponent(aggregateType)}#${encodeURIComponent(aggregateId)}`;
}

function logPartition(position: number): string {
    return `l#${Math.floor(position / BUCKET)}`;
}

function snapshotKey(record: SnapshotRecord): string {
    return `n#${pad(record.sequence_number)}#${record.created_at}#${record.id}`;
}

function casUpdate(table: string, key: object, attribute: string, expected: number, value: number) {
    return {
        Update: {
            TableName: table, Key: key,
            UpdateExpression: 'SET #a = :new',
            ConditionExpression: expected === 0 ? 'attribute_not_exists(#a) OR #a = :old' : '#a = :old',
            ExpressionAttributeNames: { '#a': attribute },
            ExpressionAttributeValues: { ':new': value, ':old': expected },
        },
    };
}

function toRecord<T>(item: Record<string, any>): T {
    const { pk, sk, ...record } = item;
    return record as T;
}
