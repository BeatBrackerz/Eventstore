import type {ISequenceRepository} from "../../ports/index.js";
import {type DynamoDbAdapterOptions, type DynamoDbDocumentLike, streamHead, streamKey} from "./DynamoDbClient.js";

/**
 * Sequence numbers of the DynamoDB adapters (stream head items)
 */
export class DynamoDbSequenceRepository implements ISequenceRepository {

    constructor(private readonly db: DynamoDbDocumentLike, private readonly options: DynamoDbAdapterOptions) {
    }

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return streamHead(this.db, this.options.tableName, aggregateType, aggregateId);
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
