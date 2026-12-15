import {readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {describe, expect, it} from 'vitest';

/**
 * Project rules of docs/SECURE-CODING.md that the linter does not cover (T-008, DEV-01)
 */
const SRC = join(__dirname, '../../src');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
const sources = files(SRC).map(file => ({ file: relative(SRC, file), lines: readFileSync(file, 'utf8').split('\n') }));

function findings(pattern: RegExp, allowed: (file: string) => boolean = () => false): string[] {
    return sources.flatMap(({ file, lines }) => allowed(file) ? [] : lines
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => pattern.test(line) && !/^\s*(\/\/|\*)/.test(line))
        .map(({ line, i }) => `${file}:${i + 1}: ${line.trim()}`));
}

describe('secure coding rules', () => {
    it('uses the CSPRNG only (no Math.random)', () => {
        expect(findings(/Math\.random\s*\(/)).toEqual([]);
    });

    it('never evaluates code or spawns processes', () => {
        expect(findings(/\beval\s*\(|new Function\s*\(|from ["']node:(child_process|vm|worker_threads)["']/)).toEqual([]);
    });

    it('logs only through the logger (ILogger), whose context is redacted in the compliance mode', () => {
        expect(findings(/\bconsole\.(log|info|warn|error|debug)\s*\(/, file => /(^|\/)logging\.ts$/.test(file))).toEqual([]);
    });

    it('keeps cryptography in the compliance layer and the key/audit adapters', () => {
        const crypto = /createCipheriv|createDecipheriv|subtle\.(encrypt|decrypt)/;
        expect(findings(crypto, file => file.startsWith('app/compliance/') || file.startsWith('adapters/kms/'))).toEqual([]);
    });
});
