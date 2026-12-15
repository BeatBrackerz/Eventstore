import {EventStoreError} from "../../domain/index.js";
import type {IKeyStore, StoredDataKey, TransportInfo} from "../../ports/index.js";
import {type AnySupabaseClient, supabaseTransport} from "./SupabaseClient.js";

/**
 * Wrapped data keys in public.es_keys (sql/eventstore.sql: row level security, service role only)
 */
export class SupabaseKeyStore implements IKeyStore {
    constructor(private readonly client: AnySupabaseClient) {}

    async get(keyId: string): Promise<StoredDataKey | null> {
        const { data, error } = await this.client.from('es_keys').select('*').eq('key_id', keyId).maybeSingle();
        if (error) throw new EventStoreError(`Failed to read data key: ${error.message}`, error);
        return data ? toKey(data) : null;
    }

    transport(): TransportInfo {
        return supabaseTransport(this.client);
    }

    async findLatest(scope: string): Promise<StoredDataKey | null> {
        const { data, error } = await this.client.from('es_keys').select('*').eq('scope', scope)
            .order('created_at', { ascending: false }).order('key_id', { ascending: false }).limit(1);
        if (error) throw new EventStoreError(`Failed to read data key: ${error.message}`, error);
        return data?.[0] ? toKey(data[0]) : null;
    }

    async create(key: StoredDataKey): Promise<void> {
        const { error } = await this.client.from('es_keys').insert(toRow(key));
        if (error) throw new EventStoreError(`Failed to store data key: ${error.message}`, error);
    }

    async update(key: StoredDataKey): Promise<void> {
        const { error } = await this.client.from('es_keys').update({ wrapped_key: key.wrappedKey, kek_id: key.kekId }).eq('key_id', key.keyId);
        if (error) throw new EventStoreError(`Failed to update data key: ${error.message}`, error);
    }

    async deleteScope(scope: string): Promise<number> {
        const { data, error } = await this.client.from('es_keys').delete().eq('scope', scope).select('key_id');
        if (error) throw new EventStoreError(`Failed to delete data keys: ${error.message}`, error);
        return data?.length ?? 0;
    }

    async list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]> {
        let query = this.client.from('es_keys').select('*').order('key_id').limit(limit);
        if (afterKeyId) query = query.gt('key_id', afterKeyId);
        const { data, error } = await query;
        if (error) throw new EventStoreError(`Failed to list data keys: ${error.message}`, error);
        return (data ?? []).map(toKey);
    }
}

function toRow(key: StoredDataKey) {
    return { key_id: key.keyId, scope: key.scope, wrapped_key: key.wrappedKey, kek_id: key.kekId, created_at: key.createdAt };
}

function toKey(row: any): StoredDataKey {
    return { keyId: row.key_id, scope: String(row.scope).trim(), wrappedKey: row.wrapped_key, kekId: row.kek_id, createdAt: new Date(row.created_at).toISOString() };
}
