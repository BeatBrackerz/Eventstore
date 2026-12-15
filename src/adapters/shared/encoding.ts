/** Base64 of bytes */
export function toBase64(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString('base64');
}

/** Bytes of base64 */
export function fromBase64(base64: string): Uint8Array {
    return new Uint8Array(Buffer.from(base64, 'base64'));
}
