import type {SnapshotRecord} from "../../domain/index.js";
import {pad} from "../shared/records.js";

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
export const BUCKET = 1000;
export const MAX_ACTIONS = 100; // per DynamoDB transaction
export const MAX_RETRIES = 30;
export const SCAN = 1000;


export function streamKey(aggregateType: string, aggregateId: string): string {
    return `s#${encodeURIComponent(aggregateType)}#${encodeURIComponent(aggregateId)}`;
}

export function logPartition(position: number): string {
    return `l#${Math.floor(position / BUCKET)}`;
}

export function snapshotKey(record: SnapshotRecord): string {
    return `n#${pad(record.sequence_number)}#${record.created_at}#${record.id}`;
}

export function casUpdate(table: string, key: object, attribute: string, expected: number, value: number) {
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

export function toRecord<T>(item: Record<string, any>): T {
    const { pk: _pk, sk: _sk, ...record } = item;
    return record as T;
}

/** Current head of the log (strongly consistent) */
export async function logHead(db: DynamoDbDocumentLike, table: string): Promise<number> {
    return Number((await db.get({ TableName: table, Key: { pk: 'log', sk: 'head' }, ConsistentRead: true })).Item?.head ?? 0);
}

/** Last sequence number of an aggregate (strongly consistent) */
export async function streamHead(db: DynamoDbDocumentLike, table: string, aggregateType: string, aggregateId: string): Promise<number> {
    const item = (await db.get({ TableName: table, Key: { pk: streamKey(aggregateType, aggregateId), sk: 'head' }, ConsistentRead: true })).Item;
    return Number(item?.last_sequence ?? 0);
}

/** All items of a query (consistent read), following pages, at most `limit` */
export async function queryAll(db: DynamoDbDocumentLike, table: string, params: Record<string, unknown>, limit = Infinity): Promise<Record<string, any>[]> {
    const items: Record<string, any>[] = [];
    let start: Record<string, any> | undefined;
    do {
        const page = await db.query({
            TableName: table, ConsistentRead: true, ...params,
            ...(Number.isFinite(limit) ? { Limit: limit - items.length } : {}),
            ...(start ? { ExclusiveStartKey: start } : {}),
        });
        items.push(...(page.Items ?? []));
        start = page.LastEvaluatedKey;
    } while (start && items.length < limit);
    return items;
}
