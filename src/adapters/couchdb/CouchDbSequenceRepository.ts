import type {ISequenceRepository, TransportInfo} from "../../ports/index.js";
import type {CouchDbLike} from "./CouchDbClient.js";
import {CouchDbEventRepository} from "./CouchDbEventRepository.js";

/**
 * Sequence numbers of the CouchDB adapters: read from the aggregate's last events document.
 * CouchDB cannot reserve numbers; appends allocate them themselves (CouchDbEventRepository.appendEvents).
 */
export class CouchDbSequenceRepository implements ISequenceRepository {
    private readonly events: CouchDbEventRepository;

    constructor(db: CouchDbLike) {
        this.events = new CouchDbEventRepository(db);
    }

    transport(): TransportInfo {
        return this.events.transport();
    }

    async getCurrentSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return this.events.head(aggregateType, aggregateId);
    }

    async getNextSequence(aggregateId: string, aggregateType: string): Promise<number> {
        return (await this.events.head(aggregateType, aggregateId)) + 1;
    }
}
