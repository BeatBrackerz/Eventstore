/**
 * How an adapter reaches its service: lets the compliance mode refuse unencrypted connections
 * to other hosts (C5 CRY-04, COS-08)
 */
export interface TransportInfo {
    /** true: TLS with certificate verification (or no network, e.g. SQLite); false: plaintext or unverified; 'unknown' */
    encrypted: boolean | 'unknown';
    host?: string;
    /** Short description, e.g. 'PostgreSQL (pg)' */
    description: string;
}

/**
 * Optional capability of every outbound port: describe the connection the adapter uses
 */
export interface ITransportAware {
    transport?(): TransportInfo;
}
