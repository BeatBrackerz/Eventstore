import {createHash} from "node:crypto";
import type {AuditEntry, IAuditSink} from "../../ports/index.js";

/**
 * Writes each audit entry as one JSON line (stdout by default), the format log shippers and SIEMs
 * (Splunk, Elastic, Sentinel, Loki, ...) ingest directly
 */
export class JsonLinesAuditSink implements IAuditSink {
    constructor(private readonly write: (line: string) => void = line => { process.stdout.write(line); }) {}

    record(entry: AuditEntry): void {
        this.write(`${JSON.stringify({ type: 'eventstore.audit', ...entry })}\n`);
    }
}

/**
 * Keeps audit entries in memory (tests, development)
 */
export class MemoryAuditSink implements IAuditSink {
    readonly entries: AuditEntry[] = [];

    record(entry: AuditEntry): void {
        this.entries.push(structuredClone(entry));
    }
}

/**
 * Makes an audit trail tamper-evident (OPS-14): every entry carries the SHA-256 hash of the
 * previous one, so a changed, removed or reordered entry breaks the chain (see verifyAuditChain).
 * Entries are passed on one at a time, in order. Pass the last stored hash to continue a chain.
 */
export class HashChainedAuditSink implements IAuditSink {
    private queue: Promise<void> = Promise.resolve();

    constructor(private readonly inner: IAuditSink, private lastHash = GENESIS) {}

    record(entry: AuditEntry): Promise<void> {
        const result = this.queue.then(async () => {
            const { prevHash: _p, hash: _h, ...content } = entry;
            const chained: AuditEntry = { ...content, prevHash: this.lastHash, hash: auditHash(this.lastHash, content) };
            await this.inner.record(chained);
            this.lastHash = chained.hash!;
        });
        this.queue = result.catch(() => undefined);
        return result;
    }
}

const GENESIS = '0'.repeat(64);

function auditHash(prevHash: string, content: Omit<AuditEntry, 'prevHash' | 'hash'>): string {
    return createHash('sha256').update(prevHash).update(canonical(content)).digest('hex');
}

/** JSON with sorted keys, so the hash does not depend on property order */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().filter(k => (value as any)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical((value as any)[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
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
