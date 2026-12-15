import type {CreateSnapshotInput, SnapshotRecord} from "../../domain/index.js";
import type {ISnapshotRepository} from "../../ports/index.js";
import type {ComplianceRuntime} from "./ComplianceRuntime.js";
import {ref, refs} from "./support.js";

/**
 * Decorator: encrypts snapshot state and decrypts (and verifies) it when read
 */
export class EncryptedSnapshotRepository implements ISnapshotRepository {
    saveSnapshots?: ISnapshotRepository['saveSnapshots'];
    findLatestSnapshotAfter?: ISnapshotRepository['findLatestSnapshotAfter'];

    constructor(readonly inner: ISnapshotRepository, private readonly c: ComplianceRuntime) {
        if (inner.saveSnapshots) {
            this.saveSnapshots = async snapshots => {
                const saved = await inner.saveSnapshots!(await Promise.all(snapshots.map(s => c.encryptSnapshot(s))));
                await c.audit({ action: 'snapshot.write', outcome: 'success', aggregates: refs(saved), count: saved.length });
                return saved.map((s, i) => ({ ...s, state: snapshots[i].state }));
            };
        }
        if (inner.findLatestSnapshotAfter) {
            this.findLatestSnapshotAfter = async (id, type, after) => this.read(await inner.findLatestSnapshotAfter!(id, type, after));
        }
    }

    async saveSnapshot(snapshot: CreateSnapshotInput): Promise<SnapshotRecord> {
        const saved = await this.inner.saveSnapshot(await this.c.encryptSnapshot(snapshot));
        await this.c.audit({ action: 'snapshot.write', outcome: 'success', aggregates: [ref(saved)], count: 1 });
        return { ...saved, state: snapshot.state };
    }

    async findLatestSnapshot(aggregateId: string, aggregateType: string): Promise<SnapshotRecord | null> {
        return this.read(await this.inner.findLatestSnapshot(aggregateId, aggregateType));
    }

    async findSnapshotAtSequence(aggregateId: string, aggregateType: string, sequenceNumber: number): Promise<SnapshotRecord | null> {
        return this.read(await this.inner.findSnapshotAtSequence(aggregateId, aggregateType, sequenceNumber));
    }

    async deleteOldSnapshots(aggregateId: string, aggregateType: string, keepCount: number): Promise<number> {
        const deleted = await this.inner.deleteOldSnapshots(aggregateId, aggregateType, keepCount);
        await this.c.audit({ action: 'snapshot.delete', outcome: 'success', aggregates: [{ type: aggregateType, id: aggregateId }], count: deleted });
        return deleted;
    }

    private async read(snapshot: SnapshotRecord | null): Promise<SnapshotRecord | null> {
        const decrypted = await this.c.decryptSnapshot(snapshot);
        if (decrypted && this.c.auditsReads('aggregate')) {
            await this.c.audit({ action: 'snapshot.read', outcome: 'success', aggregates: [ref(decrypted)], count: 1 });
        }
        return decrypted;
    }
}
