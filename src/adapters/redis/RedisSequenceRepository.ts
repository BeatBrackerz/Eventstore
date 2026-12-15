import type {ISequenceRepository, TransportInfo} from "../../ports/index.js";
import {type RedisCommandClientLike, type RedisEventStoreOptions, redisTransport} from "./RedisClient.js";

/**
 * Sequence numbers of the Redis adapters (hash <prefix>streams)
 */
export class RedisSequenceRepository implements ISequenceRepository {
    private readonly prefix: string;

    constructor(private readonly redis: RedisCommandClientLike, options: RedisEventStoreOptions = {}) {
        this.prefix = options.keyPrefix ?? '{es}:';
    }

    transport(): TransportInfo {
        return redisTransport(this.redis);
    }

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return Number(await this.redis.call('HGET', `${this.prefix}streams`, JSON.stringify([aggregateType, aggregateId])) ?? 0);
    }

    async getNextSequence(aggregateId: string, aggregateType: string, count = 1): Promise<number> {
        return Number(await this.redis.call('HINCRBY', `${this.prefix}streams`, JSON.stringify([aggregateType, aggregateId]), count)) - count + 1;
    }
}
