import type {EventRecord, KeyScopeSource} from "../../domain/index.js";
import type {ICompliance, VerificationResult, IEventRepository, ISnapshotRepository} from "../../ports/index.js";
import {hashScope} from "./KeyManager.js";
import type {ComplianceRuntime} from "./ComplianceRuntime.js";
import type {EncryptedEventRepository} from "./EncryptedEventRepository.js";
import type {EncryptedSnapshotRepository} from "./EncryptedSnapshotRepository.js";

/**
 * Public operations of the compliance layer (`eventStore.compliance`)
 */
export class ComplianceService implements ICompliance {
    constructor(
        private readonly runtime: ComplianceRuntime,
        private readonly events: IEventRepository,
        private readonly snapshots: ISnapshotRepository,
        private readonly clearCache: (target?: { aggregateId: string; aggregateType: string }) => Promise<void>
    ) {}

    /**
     * Erase data by destroying its keys (crypto-shredding, PI-03). With an aggregate: its scope
     * (see keyScope); its snapshots are deleted as well. With `scope`: any scope your keyScope returns.
     * Shredded events keep type, aggregate, sequence number, time and creator; payload and metadata
     * read as `{}` with `metadata.es_shredded = true`.
     */
    async shred(target: { aggregateType: string; aggregateId: string; metadata?: Record<string, any> } | { scope: string }): Promise<number> {
        if ('scope' in target) {
            const deleted = await this.runtime.keys.shred(target.scope);
            await this.clearCache();
            return deleted;
        }
        const source: KeyScopeSource = { aggregate_type: target.aggregateType, aggregate_id: target.aggregateId, metadata: target.metadata };
        const deleted = await this.runtime.keys.shred(this.runtime.scope(source));
        await this.snapshots.deleteOldSnapshots(target.aggregateId, target.aggregateType, 0);
        await this.clearCache({ aggregateId: target.aggregateId, aggregateType: target.aggregateType });
        return deleted;
    }

    /** Re-wrap the data keys with the key provider's current KEK (CRY-07); by default only keys wrapped with another KEK */
    async rotateKeyEncryptionKeys(options: { all?: boolean } = {}): Promise<number> {
        return this.runtime.keys.rewrapAll({ onlyOutdated: !options.all });
    }

    /** Decrypt and verify every event and snapshot of an aggregate (integrity check, e.g. scheduled) */
    async verifyAggregate(aggregateId: string, aggregateType: string): Promise<VerificationResult> {
        const result: VerificationResult = { events: 0, shredded: 0, snapshots: 0, failures: [] };
        const raw = (this.events as EncryptedEventRepository).inner.findEventsByAggregate(aggregateId, aggregateType);
        for (const event of await raw) {
            result.events++;
            try {
                const decrypted = await this.runtime.decryptEvent(event);
                if (decrypted.metadata?.es_shredded) result.shredded++;
            } catch (err) {
                result.failures.push({ kind: 'event', id: event.id, detail: (err as Error).message });
            }
        }
        const snapshot = await (this.snapshots as EncryptedSnapshotRepository).inner.findLatestSnapshot(aggregateId, aggregateType);
        if (snapshot) {
            result.snapshots++;
            try { await this.runtime.decryptSnapshot(snapshot); } catch (err) { result.failures.push({ kind: 'snapshot', id: snapshot.id, detail: (err as Error).message }); }
        }
        return result;
    }

    /** All events of an aggregate, decrypted, in a portable JSON structure (PI-01, data subject access) */
    async exportAggregate(aggregateId: string, aggregateType: string): Promise<{ aggregateType: string; aggregateId: string; exportedAt: string; events: EventRecord[] }> {
        const events = await (this.events as EncryptedEventRepository).inner.findEventsByAggregate(aggregateId, aggregateType);
        const decrypted = await Promise.all(events.map(e => this.runtime.decryptEvent(e)));
        await this.runtime.audit({ action: 'data.export', outcome: 'success', aggregates: [{ type: aggregateType, id: aggregateId }], count: decrypted.length });
        return { aggregateType, aggregateId, exportedAt: new Date().toISOString(), events: decrypted };
    }

    /** Hashed form of a scope, as stored in the key store and the audit trail */
    hashScope(scope: string): string {
        return hashScope(scope);
    }
}
