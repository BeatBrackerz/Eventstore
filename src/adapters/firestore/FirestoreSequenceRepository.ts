import type {ISequenceRepository} from "../../ports/index.js";
import {Collections, type FirestoreAdapterOptions, type FirestoreLike} from "./FirestoreClient.js";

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
