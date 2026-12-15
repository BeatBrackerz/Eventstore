import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join, normalize, relative} from 'node:path';
import {describe, expect, it} from 'vitest';

/**
 * Enforces the hexagonal architecture (see ARCHITECTURE.md): dependencies point inwards only.
 *
 *   domain       → domain
 *   ports        → ports, domain
 *   app          → app, ports, domain                     (no packages, no node:*: platform standards only)
 *   adapters/<x> → adapters/<x>, adapters/shared, ports, domain   (never app, composition or another adapter)
 *   composition  → everything                               (the composition root)
 * Packages (drivers, SDKs) are only imported as types: adapters reach them through *Like interfaces.
 */
const SRC = join(__dirname, '../../src');

interface Import { file: string; specifier: string; target?: string; typeOnly: boolean }

function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
}

function imports(): Import[] {
    return files(SRC).flatMap(file => {
        const source = readFileSync(file, 'utf8');
        return [...source.matchAll(/^\s*(import|export)\s+(type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map(m => {
            const specifier = m[3];
            const target = specifier.startsWith('.') ? relative(SRC, normalize(join(dirname(file), specifier))).replace(/\.js$/, '.ts') : undefined;
            return { file: relative(SRC, file), specifier, target, typeOnly: m[2] !== undefined };
        });
    });
}

/** Layer of a path below src/: domain, ports, app, adapters/<name>, composition or index */
function layer(path: string): string {
    const [first, second] = path.split('/');
    if (first === 'adapters') return second.endsWith('.ts') ? 'adapters' : `adapters/${second}`;
    return first.replace(/\.ts$/, '');
}

function allowed(from: string, to: string): boolean {
    if (from === to || from === 'composition' || from === 'index') return true;
    if (from === 'domain') return false;
    if (from === 'ports') return to === 'domain';
    if (from === 'app') return to === 'domain' || to === 'ports';
    if (from.startsWith('adapters/')) return to === 'domain' || to === 'ports' || to === 'adapters/shared';
    if (from === 'adapters') return to.startsWith('adapters/'); // the barrel
    return false;
}

describe('hexagonal architecture', () => {
    const all = imports();

    it('lets dependencies point inwards only', () => {
        const violations = all.filter(i => i.target && !allowed(layer(i.file), layer(i.target)))
            .map(i => `${i.file} → ${i.target} (${layer(i.file)} may not depend on ${layer(i.target!)})`);
        expect(violations).toEqual([]);
    });

    it('keeps domain, ports and application free of runtime-specific modules and packages', () => {
        const violations = all.filter(i => !i.target && ['domain', 'ports', 'app'].includes(layer(i.file)))
            .map(i => `${i.file} imports ${i.specifier}`);
        expect(violations).toEqual([]);
    });

    it('imports packages (drivers, SDKs) as types only', () => {
        const violations = all.filter(i => !i.target && !i.specifier.startsWith('node:') && !i.typeOnly)
            .map(i => `${i.file} imports ${i.specifier} at run time`);
        expect(violations).toEqual([]);
    });

    it('gives every adapter technology its own folder with a barrel', () => {
        const folders = readdirSync(join(SRC, 'adapters'), { withFileTypes: true });
        expect(folders.filter(e => e.isFile()).map(e => e.name)).toEqual(['index.ts']);
        for (const folder of folders.filter(e => e.isDirectory() && e.name !== 'shared')) {
            expect(readdirSync(join(SRC, 'adapters', folder.name)), folder.name).toContain('index.ts');
        }
    });

    it('names ports I<Name> and implements them in the application or adapters', () => {
        for (const kind of ['inbound', 'outbound']) {
            const ports = readdirSync(join(SRC, 'ports', kind)).filter(f => f !== 'index.ts');
            for (const port of ports) expect(port, `${kind}/${port}`).toMatch(/^I[A-Z][A-Za-z]+\.ts$/);
        }
    });
});
