import type {AuditEntry, IAuditSink} from "../../ports/index.js";
import {sha256Hex} from "./crypto.js";
import {canonicalJson} from "./support.js";

/**
 * Makes an audit trail tamper-evident (OPS-14): every entry carries the SHA-256 hash of the
 * previous one, so a changed, removed or reordered entry breaks the chain (see verifyAuditChain).
 * Entries are passed on one at a time, in order.
 *
 * The chain continues across restarts: from `anchor` if given, otherwise from the last hash the
 * wrapped sink reports (`lastHash`, e.g. SqlAuditSink, SupabaseAuditSink), otherwise from the genesis hash.
 */
export class HashChainedAuditSink implements IAuditSink {
    private queue: Promise<void>;
    private head = GENESIS;
    readonly query?: IAuditSink['query'];
    readonly transport?: IAuditSink['transport'];

    constructor(private readonly inner: IAuditSink, anchor?: string) {
        this.queue = (async () => {
            this.head = anchor ?? await inner.lastHash?.() ?? GENESIS;
        })();
        if (inner.query) this.query = filter => inner.query!(filter);
        if (inner.transport) this.transport = () => inner.transport!();
    }

    record(entry: AuditEntry): Promise<void> {
        const result = this.queue.then(async () => {
            const { prevHash: _p, hash: _h, ...content } = entry;
            const chained: AuditEntry = { ...content, prevHash: this.head, hash: auditHash(this.head, content) };
            await this.inner.record(chained);
            this.head = chained.hash!;
        });
        this.queue = result.catch(() => undefined);
        return result;
    }

    /** Hash of the last entry written (after pending writes) */
    async lastHash(): Promise<string> {
        await this.queue;
        return this.head;
    }
}

export const GENESIS = '0'.repeat(64);

function auditHash(prevHash: string, content: Omit<AuditEntry, 'prevHash' | 'hash'>): string {
    return sha256Hex(prevHash + canonicalJson(content));
}

/**
 * Check a chain written by HashChainedAuditSink; returns the index of the first broken entry, or -1
 */
export function verifyAuditChain(entries: readonly AuditEntry[], firstPrevHash = GENESIS): number {
    let prev = firstPrevHash;
    for (let i = 0; i < entries.length; i++) {
        const { prevHash, hash, ...content } = entries[i];
        if (prevHash !== prev || hash !== auditHash(prev, content)) return i;
        prev = hash;
    }
    return -1;
}
