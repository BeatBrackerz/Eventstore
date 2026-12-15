import {EventStoreError} from "../../domain/index.js";
import type {IKeyProvider, TransportInfo} from "../../ports/index.js";
import {urlTransport} from "../shared/transport.js";
import {fromBase64, toBase64} from "../shared/encoding.js";

/**
 * HashiCorp Vault / OpenBao Transit engine (self-hosted, e.g. in your own data centres): data keys
 * are encrypted by a transit key (type aes256-gcm96) with the context as associated data.
 * Vault rotates transit keys itself; `rotateKeyEncryptionKeys({ all: true })` re-wraps with the newest version.
 */
export class VaultTransitKeyProvider implements IKeyProvider {
    readonly keyId: string;
    private readonly fetch: typeof globalThis.fetch;

    constructor(private readonly options: {
        address: string; // e.g. https://vault.example.com:8200
        token: string | (() => string | Promise<string>); // Use short-lived tokens (AppRole, Kubernetes auth)
        keyName: string;
        mount?: string; // default: 'transit'
        namespace?: string; // Vault Enterprise / HCP namespace
        fetch?: typeof globalThis.fetch;
    }) {
        if (!options.address.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(options.address)) {
            throw new EventStoreError('Vault must be reached over HTTPS');
        }
        this.keyId = options.keyName;
        this.fetch = options.fetch ?? globalThis.fetch;
    }

    transport(): TransportInfo {
        return urlTransport(this.options.address, 'Vault Transit');
    }

    async wrap(dataKey: Uint8Array, context: string): Promise<{ wrappedKey: string; keyId: string }> {
        const data = await this.call('encrypt', { plaintext: toBase64(dataKey), associated_data: Buffer.from(context).toString('base64') });
        return { wrappedKey: data.ciphertext, keyId: this.keyId };
    }

    async unwrap(wrappedKey: string, keyId: string, context: string): Promise<Uint8Array> {
        const data = await this.call('decrypt', { ciphertext: wrappedKey, associated_data: Buffer.from(context).toString('base64') }, keyId);
        return fromBase64(data.plaintext);
    }

    private async call(operation: 'encrypt' | 'decrypt', body: object, keyName = this.keyId): Promise<any> {
        const token = typeof this.options.token === 'function' ? await this.options.token() : this.options.token;
        const url = `${this.options.address.replace(/\/$/, '')}/v1/${encodeURIComponent(this.options.mount ?? 'transit')}/${operation}/${encodeURIComponent(keyName)}`;
        const response = await this.fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vault-token': token, ...(this.options.namespace ? { 'x-vault-namespace': this.options.namespace } : {}) },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw new EventStoreError(`Vault transit ${operation} failed with HTTP ${response.status}`);
        return ((await response.json()) as { data: any }).data;
    }
}
