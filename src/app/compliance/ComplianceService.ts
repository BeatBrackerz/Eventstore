import type {
    AggregateExport,
    AuditEntry,
    AuditQuery,
    AuditTrailVerification,
    ErasureProof,
    ICompliance,
    IEventRepository,
    ISnapshotRepository,
    ShredTarget,
    VerificationResult,
} from "../../ports/index.js";
import {EventStoreError} from "../../domain/index.js";
import {constantTimeEqual, hmacSha256} from "./crypto.js";
import {GENESIS, verifyAuditChain} from "./HashChainedAuditSink.js";
import {canonicalJson} from "./support.js";
import {hashScope} from "./KeyManager.js";
import type {ComplianceRuntime} from "./ComplianceRuntime.js";
import type {EncryptedEventRepository} from "./EncryptedEventRepository.js";
import type {EncryptedSnapshotRepository} from "./EncryptedSnapshotRepository.js";

/**
 * Public operations of the compliance layer (`eventStore.compliance`)
 */
const EXPORT_SCOPE = 'es:export';

export class ComplianceService implements ICompliance {
    constructor(
        private readonly runtime: ComplianceRuntime,
        private readonly events: IEventRepository,
        private readonly snapshots: ISnapshotRepository,
        private readonly clearCache: (target?: { aggregateId: string; aggregateType: string }) => Promise<void>,
        private readonly eraseReadModels: (target: ShredTarget) => Promise<ErasureProof['readModels']> = async () => []
    ) {}

    /**
     * Erase data by destroying its keys (crypto-shredding, PI-03). With an aggregate: its scope
     * (see keyScope); its snapshots are deleted as well. With `scope`: any scope your keyScope returns.
     * Shredded events keep type, aggregate, sequence number, time and creator; payload and metadata
     * read as `{}` with `metadata.es_shredded = true`.
     */
    async shred(target: ShredTarget): Promise<number> {
        return (await this.erase(target)).keysDestroyed;
    }

    /**
     * Erase data and return the evidence (PI-03): destroys the scope's data keys, deletes the
     * aggregate's snapshots, clears caches and removes the rows of the erased data from every
     * projection's read models (see `onShred`). Recorded in the audit trail as `data.erasure`.
     */
    async erase(target: ShredTarget): Promise<ErasureProof> {
        const scope = 'scope' in target ? target.scope
            : this.runtime.scope({ aggregate_type: target.aggregateType, aggregate_id: target.aggregateId, metadata: target.metadata });
        const keysDestroyed = await this.runtime.keys.shred(scope);
        const snapshotsDeleted = 'scope' in target ? 0 : await this.snapshots.deleteOldSnapshots(target.aggregateId, target.aggregateType, 0);
        await this.clearCache('scope' in target ? undefined : { aggregateId: target.aggregateId, aggregateType: target.aggregateType });
        const readModels = await this.eraseReadModels(target);

        const proof: ErasureProof = { at: new Date().toISOString(), scope: hashScope(scope), keysDestroyed, snapshotsDeleted, readModels, cachesCleared: true };
        await this.runtime.audit({
            action: 'data.erasure', outcome: 'success', scope: proof.scope, count: keysDestroyed,
            ...('scope' in target ? {} : { aggregates: [{ type: target.aggregateType, id: target.aggregateId }] }),
            detail: JSON.stringify({ snapshotsDeleted, readModels }),
        });
        return proof;
    }

    async rotateDataKey(target: ShredTarget, reason: string): Promise<string> {
        const scope = 'scope' in target ? target.scope
            : this.runtime.scope({ aggregate_type: target.aggregateType, aggregate_id: target.aggregateId, metadata: target.metadata });
        return this.runtime.keys.rotate(scope, reason);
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

    /** All events of an aggregate, decrypted, in a portable JSON structure with a MAC (PI-01, data subject access) */
    async exportAggregate(aggregateId: string, aggregateType: string): Promise<AggregateExport> {
        const events = await (this.events as EncryptedEventRepository).inner.findEventsByAggregate(aggregateId, aggregateType);
        const decrypted = await Promise.all(events.map(e => this.runtime.decryptEvent(e)));
        const content = { aggregateType, aggregateId, exportedAt: new Date().toISOString(), events: decrypted };
        const { keyId, key } = await this.runtime.keys.keyForWriting(EXPORT_SCOPE);
        await this.runtime.audit({ action: 'data.export', outcome: 'success', aggregates: [{ type: aggregateType, id: aggregateId }], count: decrypted.length });
        return { ...content, integrity: { algorithm: 'HMAC-SHA-256', keyId, mac: await hmacSha256(key, canonicalJson(content)) } };
    }

    async verifyExport(exported: AggregateExport): Promise<boolean> {
        if (exported?.integrity?.algorithm !== 'HMAC-SHA-256') return false;
        const key = await this.runtime.keys.keyForReading(exported.integrity.keyId);
        if (!key) return false;
        const { integrity, ...content } = exported;
        return constantTimeEqual(await hmacSha256(key, canonicalJson(content)), integrity.mac);
    }

    async queryAudit(filter: AuditQuery = {}): Promise<AuditEntry[]> {
        const sink = this.runtime.config.audit;
        if (!sink.query) throw new EventStoreError('The audit sink cannot be queried: use SqlAuditSink, SupabaseAuditSink or MemoryAuditSink');
        // With tenant separation callers only see their own tenant's entries
        const tenant = this.runtime.config.tenant ? this.runtime.requireTenant('reading the audit trail') : filter.tenant;
        return sink.query({ ...filter, ...(tenant !== undefined ? { tenant } : {}) });
    }

    async verifyAuditTrail(): Promise<AuditTrailVerification> {
        const sink = this.runtime.config.audit;
        if (!sink.query) throw new EventStoreError('The audit sink cannot be queried: use SqlAuditSink, SupabaseAuditSink or MemoryAuditSink');
        if (this.runtime.config.tenant?.()) throw new EventStoreError('Access denied: verifying the whole audit trail is an administrative operation (no tenant)');
        let entries = 0, previous = GENESIS;
        for (let after: string | undefined; ;) {
            const page = await sink.query({ after, limit: 1000 });
            const broken = verifyAuditChain(page, previous);
            if (broken >= 0) return { entries: entries + page.length, brokenAt: entries + broken };
            entries += page.length;
            if (page.length < 1000) return { entries, brokenAt: -1 };
            previous = page.at(-1)!.hash!;
            after = previous;
        }
    }

    /** Hashed form of a scope, as stored in the key store and the audit trail */
    hashScope(scope: string): string {
        return hashScope(scope);
    }
}
