-- =============================================================================
-- Tenant separation of read model tables in the database (C5 OPS-30/31)
--
-- Complements the application's checks (compliance.tenant, collection.tenantColumn): row level
-- security makes every role you name see and write only the rows of the tenant in its JWT claim
-- `tenant_id` (Supabase/PostgREST put the verified claims into request.jwt.claims), also when
-- the table is queried directly, e.g. with supabase-js from a browser.
--
--   select public.es_enable_tenant_rls('public.order_summaries');                   -- column tenant_id, role authenticated
--   select public.es_enable_tenant_rls('public.order_summaries', 'org_id', 'es_reader');
--
-- The projection worker writes all tenants: give it a role without this policy (es_projector).
-- =============================================================================

create or replace function public.es_enable_tenant_rls(
  p_table regclass,
  p_column name default 'tenant_id',
  p_role name default 'authenticated'
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_policy name := 'es_tenant_' || p_role;
begin
  execute format('alter table %s enable row level security', p_table);
  execute format('drop policy if exists %I on %s', v_policy, p_table);
  execute format(
    'create policy %I on %s for all to %I '
    'using (%I = (pg_catalog.current_setting(''request.jwt.claims'', true)::json ->> ''tenant_id'')) '
    'with check (%I = (pg_catalog.current_setting(''request.jwt.claims'', true)::json ->> ''tenant_id''))',
    v_policy, p_table, p_role, p_column, p_column);
end;
$$;

revoke execute on function public.es_enable_tenant_rls from public;
