import type {IKeyStore, StoredDataKey} from "../../ports/index.js";

/**
 * Wrapped data keys in this process (tests, development). Keys are lost on restart, and with
 * them every record they encrypted.
 */
export class MemoryKeyStore implements IKeyStore {
    private readonly keys = new Map<string, StoredDataKey>();

    async get(keyId: string): Promise<StoredDataKey | null> {
        return structuredClone(this.keys.get(keyId) ?? null);
    }

    async findLatest(scope: string): Promise<StoredDataKey | null> {
        const matching = [...this.keys.values()].filter(k => k.scope === scope)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.keyId.localeCompare(a.keyId));
        return structuredClone(matching[0] ?? null);
    }

    async create(key: StoredDataKey): Promise<void> {
        this.keys.set(key.keyId, structuredClone(key));
    }

    async update(key: StoredDataKey): Promise<void> {
        if (this.keys.has(key.keyId)) this.keys.set(key.keyId, structuredClone(key));
    }

    async deleteScope(scope: string): Promise<number> {
        let deleted = 0;
        for (const [id, key] of this.keys) if (key.scope === scope) { this.keys.delete(id); deleted++; }
        return deleted;
    }

    async list(afterKeyId: string | undefined, limit: number): Promise<StoredDataKey[]> {
        return [...this.keys.values()].filter(k => !afterKeyId || k.keyId > afterKeyId)
            .sort((a, b) => a.keyId.localeCompare(b.keyId)).slice(0, limit).map(k => structuredClone(k));
    }
}
