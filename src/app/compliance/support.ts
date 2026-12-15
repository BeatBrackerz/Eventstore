import type {CreateEventInput, CreateSnapshotInput} from "../../domain/index.js";

export function eventAad(event: Pick<CreateEventInput, 'type' | 'aggregate_type' | 'aggregate_id' | 'created_by' | 'version'>, keyId: string, tenant?: string): string {
    return JSON.stringify(['es:1:event', keyId, event.aggregate_type, event.aggregate_id, event.type, event.version ?? 1, event.created_by, ...(tenant ? [tenant] : [])]);
}

export function snapshotAad(snapshot: Pick<CreateSnapshotInput, 'aggregate_type' | 'aggregate_id' | 'sequence_number' | 'version'>, keyId: string, tenant?: string): string {
    return JSON.stringify(['es:1:snapshot', keyId, snapshot.aggregate_type, snapshot.aggregate_id, snapshot.sequence_number, snapshot.version ?? 1, ...(tenant ? [tenant] : [])]);
}

export function ref(record: { aggregate_type: string; aggregate_id: string }): { type: string; id: string } {
    return { type: record.aggregate_type, id: record.aggregate_id };
}

export function refs(records: Array<{ aggregate_type: string; aggregate_id: string }>): Array<{ type: string; id: string }> {
    const seen = new Map<string, { type: string; id: string }>();
    for (const r of records) seen.set(JSON.stringify([r.aggregate_type, r.aggregate_id]), ref(r));
    return [...seen.values()];
}

export function distinct(values: string[]): string[] {
    return [...new Set(values)];
}

/** Whether a host is this machine: connections that never cross a network */
export function isLocalHost(host: string | undefined): boolean {
    return host !== undefined && (/^(localhost|127(\.\d+){3}|::1|\[::1\])$/i.test(host) || host.startsWith('/'));
}

/** JSON with sorted keys and without undefined values, so hashes do not depend on property order */
export function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record).sort().filter(k => record[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}
