/**
 * Least-privilege roles (sql/roles.sql, sqlRoles) and tenant row level security (sql/tenant-rls.sql)
 * against a real PostgreSQL: negative tests – each role is refused what it must not do.
 * Needs EVENTSTORE_IT_PG_URL (a superuser, which may create roles and databases).
 */
import {readFileSync} from 'node:fs';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {ensureSqlRoles, ensureSqlSchema, pgExecutor} from '../../src/index.js';

const url = process.env.EVENTSTORE_IT_PG_URL;
const required = process.env.EVENTSTORE_IT_DATABASES_REQUIRED === 'true';

describe.skipIf(!url && !required)('database roles and tenant RLS (PostgreSQL)', { timeout: 60_000 }, () => {
    let admin: import('pg').Pool, db: import('pg').Pool, name: string;

    beforeAll(async () => {
        const {default: pg} = await import('pg');
        admin = new pg.Pool({ connectionString: url });
        name = `es_roles_${Date.now()}`;
        await admin.query(`CREATE DATABASE ${name}`);
        const target = new URL(url!);
        target.pathname = `/${name}`;
        db = new pg.Pool({ connectionString: target.toString(), max: 1 });
        await db.query(readFileSync('sql/eventstore.sql', 'utf8'));
        await db.query(readFileSync('sql/roles.sql', 'utf8'));
        await db.query(readFileSync('sql/roles.sql', 'utf8')); // idempotent
        await db.query(readFileSync('sql/tenant-rls.sql', 'utf8'));
        const executor = pgExecutor(db);
        await ensureSqlSchema(executor);
        await ensureSqlRoles(executor);
        await ensureSqlRoles(executor); // idempotent
    });

    afterAll(async () => {
        await db?.end();
        await admin?.query(`DROP DATABASE IF EXISTS ${name}`);
        await admin?.end();
    });

    /** Run statements as a role in one transaction; resolves to the error message or 'ok' */
    async function as(role: string, sql: string, claims?: object): Promise<string> {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            if (claims) await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
            await client.query(`SET LOCAL ROLE ${role}`);
            const result = await client.query(sql);
            return `ok ${JSON.stringify((Array.isArray(result) ? result.at(-1) : result).rows)}`;
        } catch (err) {
            return (err as Error).message;
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    }

    const append = `SELECT public.es_append_events('[{"type":"Created","aggregate_id":"00000000-0000-4000-8000-000000000001","aggregate_type":"order","payload":{},"metadata":{},"created_by":"00000000-0000-4000-8000-000000000002"}]'::jsonb)`;

    it('es_writer appends and reads, but may not read the log, project or destroy keys', async () => {
        expect(await as('es_writer', append)).toMatch(/^ok/);
        expect(await as('es_writer', `SELECT * FROM public.es_read_all()`)).toMatch(/permission denied/);
        expect(await as('es_writer', `SELECT public.es_reset_projection('p', 1)`)).toMatch(/permission denied/);
        expect(await as('es_writer', `DELETE FROM public.es_keys`)).toMatch(/permission denied/);
        expect(await as('es_writer', `UPDATE public.es_keys SET kek_id = 'x'`)).toMatch(/permission denied/);
    });

    it('es_projector reads the log, but may not append or touch keys', async () => {
        expect(await as('es_projector', `SELECT * FROM public.es_read_all()`)).toMatch(/^ok/);
        expect(await as('es_projector', append)).toMatch(/permission denied/);
        expect(await as('es_projector', `INSERT INTO public.es_keys (key_id, scope, wrapped_key, kek_id) VALUES (gen_random_uuid(), repeat('a', 64), 'w', 'k')`)).toMatch(/permission denied/);
    });

    it('the audit trail is append-only for every role, even the table owner', async () => {
        const insert = `INSERT INTO public.es_audit (at, action, outcome, entry) VALUES (now(), 'event.read', 'success', '{}')`;
        await db.query(insert); // committed, so the row triggers below have a row to fire on
        expect(await as('es_writer', insert)).toMatch(/^ok/);
        expect(await as('es_writer', `DELETE FROM public.es_audit`)).toMatch(/permission denied|append-only/);
        expect(await as('postgres', `UPDATE public.es_audit SET outcome = 'failure'`)).toMatch(/append-only/);
        expect(await as('postgres', `TRUNCATE public.es_audit`)).toMatch(/append-only/);
        expect(await as('es_writer', `INSERT INTO es_audit (at, action, outcome, entry) VALUES (now(), 'x', 'success', '{}')`)).toMatch(/^ok/);
        expect(await as('es_writer', `DELETE FROM es_audit`)).toMatch(/permission denied/);
    });

    it('es_admin may destroy and re-wrap keys', async () => {
        expect(await as('es_admin', `DELETE FROM public.es_keys`)).toMatch(/^ok/);
        expect(await as('es_admin', `UPDATE public.es_keys SET kek_id = 'x'`)).toMatch(/^ok/);
    });

    it('sqlRoles: the same separation for the SQL adapters\' tables', async () => {
        expect(await as('es_writer', `INSERT INTO es_events (id, type, aggregate_id, aggregate_type, sequence_number, version, payload, metadata, created_at, created_by, global_position) VALUES (gen_random_uuid(), 't', 'a', 'o', 1, 1, '{}', '{}', now(), 'u', 1)`)).toMatch(/^ok/);
        expect(await as('es_writer', `DELETE FROM es_keys`)).toMatch(/permission denied/);
        expect(await as('es_writer', `UPDATE es_projections SET version = 2`)).toMatch(/permission denied/);
        expect(await as('es_projector', `INSERT INTO es_events (id, type, aggregate_id, aggregate_type, sequence_number, version, payload, metadata, created_at, created_by, global_position) VALUES (gen_random_uuid(), 't', 'a', 'o', 1, 1, '{}', '{}', now(), 'u', 1)`)).toMatch(/permission denied/);
        expect(await as('es_admin', `DELETE FROM es_keys`)).toMatch(/^ok/);
    });

    it('tenant RLS: a role sees and writes only the rows of the tenant in its JWT claims', async () => {
        await db.query(`CREATE ROLE es_it_reader NOLOGIN`).catch(() => undefined);
        await db.query(`CREATE TABLE public.it_orders (id text PRIMARY KEY, tenant_id text NOT NULL, total int)`);
        await db.query(`INSERT INTO public.it_orders VALUES ('o1', 'acme', 10), ('o2', 'globex', 20)`);
        await db.query(`GRANT SELECT, INSERT ON public.it_orders TO es_it_reader`);
        await db.query(`SELECT public.es_enable_tenant_rls('public.it_orders', 'tenant_id', 'es_it_reader')`);

        expect(await as('es_it_reader', `SELECT id FROM public.it_orders ORDER BY id`, { tenant_id: 'acme' })).toBe('ok [{"id":"o1"}]');
        expect(await as('es_it_reader', `SELECT id FROM public.it_orders`, {})).toBe('ok []');
        expect(await as('es_it_reader', `INSERT INTO public.it_orders VALUES ('o3', 'globex', 1)`, { tenant_id: 'acme' })).toMatch(/row-level security/);
        expect(await as('es_it_reader', `INSERT INTO public.it_orders VALUES ('o3', 'acme', 1)`, { tenant_id: 'acme' })).toMatch(/^ok/);
    });
});
