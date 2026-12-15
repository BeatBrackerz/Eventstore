import type {ISequenceRepository, TransportInfo} from "../../ports/index.js";
import {type MongoAdapterOptions, type MongoClientLike, MongoCollections, updatedDocument} from "./MongoClient.js";
import {streamId} from "./MongoEventRepository.js";

/**
 * Sequence numbers of the MongoDB adapters (collection es_streams)
 */
export class MongoSequenceRepository implements ISequenceRepository {
    private readonly c: MongoCollections;

    constructor(client: MongoClientLike, options: MongoAdapterOptions = {}) {
        this.c = new MongoCollections(client, options);
    }

    transport(): TransportInfo {
        return this.c.transport;
    }

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return Number((await this.c.streams.findOne({ _id: streamId(aggregateType, aggregateId) }))?.last_sequence ?? 0);
    }

    async getNextSequence(aggregateId: string, aggregateType: string, count = 1): Promise<number> {
        const stream = updatedDocument(await this.c.streams.findOneAndUpdate({ _id: streamId(aggregateType, aggregateId) },
            { $inc: { last_sequence: count } }, { upsert: true, returnDocument: 'after' }));
        return Number(stream.last_sequence) - count + 1;
    }
}
