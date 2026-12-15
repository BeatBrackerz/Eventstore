import type {IKeyStore, StoredDataKey, TransportInfo} from "../../ports/index.js";
import {isoTimestamp} from "../shared/records.js";
import {limitClause, type SqlExecutor} from "./SqlClient.js";

const COLUMNS = 'key_id, scope, wrapped_key, kek_id, created_at';

/**
 * Wrapped data keys in es_keys (PostgreSQL, MySQL/MariaDB, SQLite, SQL Server; see sqlSchema).
 * Restrict the table to the application's database role.
 */
export class SqlKeyStore implements IKeyStore {
    constructor(private readonly db: SqlExecutor) {}

    async get(keyId: string): Promise<StoredDataKey | null> {
        return this.one(' WHERE key_id = ?', [keyId]);
    }

    transport(): TransportInfo {
        return this.db.transport ?? { encrypted: 'unknown', description: `SQL (${this.db.dialect})` };
    }

    async findLatest(scope: string): Promise<StoredDataKey | null> {
        return this.one(` WHERE scope = ? ORDER BY created_at DESC, key_id DESC${limitClause(this.db.dialect, 1)}`, [scope]);
    }

    async create(key: StoredDataKey): Promise<void> {
        await this.db.query(`INSERT INTO es_keys (${COLUMNS}) VALUES (?, ?, ?, ?, ?)`, [key.keyId, key.scope, key.wrappedKey, key.kekId, new Date(key.createdAt)]);
    }

    async update(key: StoredDataKey): Promise<void> {
        await this.db.query('UPDATE es_keys SET wrapped_key = ?, kek_id = ? WHERE key_id = ?', [key.wrappedKey, key.kekId, key.keyId]);
    }

    async deleteScope(scope: string): Promise<number> {
        const rows = await this.db.query<{ n: unknown }>('SELECT COUNT(*) AS n FROM es_keys WHERE scope = ?', [scope]);
        await this.db.query('DELETE FROM es_keys WHERE scope = ?', [scope]);
        return Number(rows[0]?.n ?? 0);
    }

    async list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]> {
        const rows = await this.db.query(`SELECT ${COLUMNS} FROM es_keys${afterKeyId ? ' WHERE key_id > ?' : ''} ORDER BY key_id${limitClause(this.db.dialect, limit)}`, afterKeyId ? [afterKeyId] : []);
        return rows.map(toKey);
    }

    private async one(rest: string, params: unknown[]): Promise<StoredDataKey | null> {
        const rows = await this.db.query(`SELECT ${COLUMNS} FROM es_keys${rest}`, params);
        return rows[0] ? toKey(rows[0]) : null;
    }
}

function toKey(row: Record<string, unknown>): StoredDataKey {
    return {
        keyId: String(row.key_id).toLowerCase(),
        scope: String(row.scope).trim(),
        wrappedKey: String(row.wrapped_key),
        kekId: String(row.kek_id),
        createdAt: isoTimestamp(row.created_at),
    };
}
