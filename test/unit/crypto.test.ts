import {createCipheriv, createDecipheriv, createHash, randomBytes} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {fromBase64, open, seal, sha256Hex, toBase64, utf8} from '../../src/app/compliance/crypto.js';
import {hashScope, IntegrityError} from '../../src/index.js';

// The application core uses Web Crypto and a portable SHA-256; node:crypto is the reference
describe('compliance cryptography (platform standards)', () => {
    it('SHA-256 matches node:crypto for all block boundaries and UTF-8', () => {
        const inputs = ['', 'abc', 'ä€😀 Unicode', ...Array.from({ length: 140 }, (_, n) => 'x'.repeat(n)), 'y'.repeat(10_000)];
        for (const input of inputs) expect(sha256Hex(input)).toBe(createHash('sha256').update(input, 'utf8').digest('hex'));
        expect(hashScope('aggregate:order:1')).toBe(createHash('sha256').update('es-scope:aggregate:order:1', 'utf8').digest('hex'));
    });

    it('base64 round-trips like Buffer', () => {
        const bytes = new Uint8Array(randomBytes(100_000));
        expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
        expect([...fromBase64(Buffer.from(bytes).toString('base64'))]).toEqual([...bytes]);
    });

    it('AES-256-GCM is interchangeable with node:crypto (data written by 1.5.0 stays readable)', async () => {
        const key = new Uint8Array(randomBytes(32)), aad = '["es:1:event","k"]', plaintext = '{"p":{"name":"Erika"}}';

        // Written by node:crypto as in 1.5.0: ciphertext followed by the tag
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
        cipher.setAAD(Buffer.from(aad, 'utf8'));
        const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
        expect(new TextDecoder().decode(await open(key, iv.toString('base64'), ct, aad))).toBe(plaintext);

        // Written now, read by node:crypto
        const sealed = await seal(key, utf8(plaintext), aad);
        const data = Buffer.from(sealed.ct, 'base64');
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'), { authTagLength: 16 });
        decipher.setAAD(Buffer.from(aad, 'utf8'));
        decipher.setAuthTag(data.subarray(data.length - 16));
        expect(Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8')).toBe(plaintext);

        await expect(open(key, sealed.iv, sealed.ct, `${aad}x`)).rejects.toThrow(IntegrityError);
        expect(fromBase64(sealed.iv)).toHaveLength(12);
    });
});
