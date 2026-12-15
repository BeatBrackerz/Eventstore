import type {TransportInfo} from "../../ports/index.js";

const LOCAL = /^(localhost|127(\.\d+){3}|::1|\[::1\])$/i;

/** Whether a host is this machine (connections that never cross a network) */
export function isLocalHost(host: string | undefined): boolean {
    return host !== undefined && (LOCAL.test(host) || host.startsWith('/'));
}

/** Transport of a URL: https/wss/rediss/mongodb+srv are encrypted */
export function urlTransport(url: string | undefined, description: string): TransportInfo {
    if (!url) return { encrypted: 'unknown', description };
    try {
        const parsed = new URL(url);
        const secure = ['https:', 'wss:', 'rediss:', 'mongodb+srv:'].includes(parsed.protocol)
            || /^(require|verify-ca|verify-full)$/.test(parsed.searchParams.get('sslmode') ?? '')
            || /^(true|1)$/i.test(parsed.searchParams.get('ssl') ?? parsed.searchParams.get('tls') ?? '');
        return { encrypted: secure, host: parsed.hostname, description };
    } catch {
        return { encrypted: 'unknown', description };
    }
}

/** A TLS option object or flag: encrypted unless absent or certificate verification is turned off */
export function tlsOption(option: unknown): boolean {
    if (!option) return false;
    return !(typeof option === 'object' && (option as { rejectUnauthorized?: boolean }).rejectUnauthorized === false);
}
