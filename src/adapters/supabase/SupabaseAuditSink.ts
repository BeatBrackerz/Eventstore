import {EventStoreError} from "../../domain/index.js";
import type {AuditEntry, AuditQuery, IAuditSink, TransportInfo} from "../../ports/index.js";
import {type AnySupabaseClient, supabaseTransport} from "./SupabaseClient.js";

/**
 * Audit trail in public.es_audit (sql/eventstore.sql: append-only by trigger, row level security,
 * server roles only). Wrap it in HashChainedAuditSink; the chain continues from the newest entry.
 */
export class SupabaseAuditSink implements IAuditSink {
    constructor(private readonly client: AnySupabaseClient) {}

    transport(): TransportInfo {
        return supabaseTransport(this.client);
    }

    async record(entry: AuditEntry): Promise<void> {
        const { error } = await this.client.from('es_audit').insert({
            at: entry.at, action: entry.action, outcome: entry.outcome, tenant: entry.tenant ?? null,
            aggregates: entry.aggregates?.length ? `|${entry.aggregates.map(marker).join('|')}|` : null,
            hash: entry.hash ?? null, entry,
        });
        if (error) throw new EventStoreError(`Failed to write the audit trail: ${error.code ?? error.message}`, error);
    }

    async query(filter: AuditQuery): Promise<AuditEntry[]> {
        let query = this.client.from('es_audit').select('seq, entry').order('seq').limit(filter.limit ?? 1000);
        if (filter.tenant !== undefined) query = query.eq('tenant', filter.tenant);
        if (filter.action !== undefined) query = query.eq('action', filter.action);
        if (filter.from !== undefined) query = query.gte('at', filter.from);
        if (filter.to !== undefined) query = query.lt('at', filter.to);
        if (filter.aggregate) query = query.like('aggregates', `%|${marker(filter.aggregate).replace(/[\\%_]/g, c => `\\${c}`)}|%`);
        if (filter.after !== undefined) {
            const { data } = await this.client.from('es_audit').select('seq').or(`hash.eq.${JSON.stringify(filter.after)},seq.eq.${/^\d+$/.test(filter.after) ? filter.after : -1}`).limit(1);
            if (data?.[0]) query = query.gt('seq', data[0].seq);
        }
        const { data, error } = await query;
        if (error) throw new EventStoreError(`Failed to read the audit trail: ${error.code ?? error.message}`, error);
        return (data ?? []).map(row => row.entry as AuditEntry);
    }

    async lastHash(): Promise<string | undefined> {
        const { data, error } = await this.client.from('es_audit').select('hash').not('hash', 'is', null).order('seq', { ascending: false }).limit(1);
        if (error) throw new EventStoreError(`Failed to read the audit trail: ${error.code ?? error.message}`, error);
        return data?.[0]?.hash ?? undefined;
    }
}

function marker(aggregate: { type: string; id: string }): string {
    return `${encodeURIComponent(aggregate.type)}:${encodeURIComponent(aggregate.id)}`;
}
