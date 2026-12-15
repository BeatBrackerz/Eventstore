import type {IKeyStore, StoredDataKey} from "../../ports/index.js";
import {type DynamoDbAdapterOptions, type DynamoDbDocumentLike, DynamoDbEventRepository} from "./DynamoDbEventRepository.js";

// Items (in the event store's table):
//   key            pk 'k#<keyId>'     sk 'key'
//   scope entry    pk 'ks#<scope>'    sk '<createdAt>#<keyId>'
//   listing entry  pk 'kl'            sk '<keyId>'
/**
 * Wrapped data keys in the event store's DynamoDB table
 */
export class DynamoDbKeyStore implements IKeyStore {
    private readonly table: string;
    private readonly query: DynamoDbEventRepository;

    constructor(private readonly db: DynamoDbDocumentLike, options: DynamoDbAdapterOptions) {
        this.table = options.tableName;
        this.query = new DynamoDbEventRepository(db, options);
    }

    async get(keyId: string): Promise<StoredDataKey | null> {
        const item = (await this.db.get({ TableName: this.table, Key: { pk: `k#${keyId}`, sk: 'key' }, ConsistentRead: true })).Item;
        return item ? toKey(item) : null;
    }

    async findLatest(scope: string): Promise<StoredDataKey | null> {
        const [entry] = await this.query.queryAll({
            KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': `ks#${scope}` }, ScanIndexForward: false,
        }, 1);
        return entry ? this.get(entry.keyId) : null;
    }

    async create(key: StoredDataKey): Promise<void> {
        await this.db.transactWrite({
            TransactItems: [
                { Put: { TableName: this.table, Item: { pk: `k#${key.keyId}`, sk: 'key', ...key }, ConditionExpression: 'attribute_not_exists(pk)' } },
                { Put: { TableName: this.table, Item: { pk: `ks#${key.scope}`, sk: `${key.createdAt}#${key.keyId}`, keyId: key.keyId } } },
                { Put: { TableName: this.table, Item: { pk: 'kl', sk: key.keyId } } },
            ],
        });
    }

    async update(key: StoredDataKey): Promise<void> {
        await this.db.update({
            TableName: this.table, Key: { pk: `k#${key.keyId}`, sk: 'key' },
            UpdateExpression: 'SET wrappedKey = :w, kekId = :k', ConditionExpression: 'attribute_exists(pk)',
            ExpressionAttributeValues: { ':w': key.wrappedKey, ':k': key.kekId },
        });
    }

    async deleteScope(scope: string): Promise<number> {
        const entries = await this.query.queryAll({ KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': `ks#${scope}` } });
        for (const entry of entries) {
            await this.db.transactWrite({
                TransactItems: [
                    { Delete: { TableName: this.table, Key: { pk: `k#${entry.keyId}`, sk: 'key' } } },
                    { Delete: { TableName: this.table, Key: { pk: 'kl', sk: entry.keyId } } },
                    { Delete: { TableName: this.table, Key: { pk: entry.pk, sk: entry.sk } } },
                ],
            });
        }
        return entries.length;
    }

    async list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]> {
        const entries = await this.query.queryAll({
            KeyConditionExpression: afterKeyId ? 'pk = :pk AND sk > :after' : 'pk = :pk',
            ExpressionAttributeValues: { ':pk': 'kl', ...(afterKeyId ? { ':after': afterKeyId } : {}) },
        }, limit);
        const keys = await Promise.all(entries.map(e => this.get(e.sk)));
        return keys.filter((k): k is StoredDataKey => k !== null);
    }
}

function toKey(item: Record<string, any>): StoredDataKey {
    return { keyId: item.keyId, scope: item.scope, wrappedKey: item.wrappedKey, kekId: item.kekId, createdAt: item.createdAt };
}
