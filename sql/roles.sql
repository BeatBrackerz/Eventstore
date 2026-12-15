-- =============================================================================
-- Least-privilege database roles for the event store (PostgreSQL / Supabase)
--
-- Run after sql/eventstore.sql, as the table owner (e.g. postgres in the Supabase SQL editor).
-- Idempotent. Use these roles instead of the Supabase service role, which bypasses row level
-- security (C5 IAM-01, IAM-06):
--
--   es_writer     the application: append and read events, snapshots and data keys
--   es_projector  the projection worker: read the log, write read models and checkpoints
--   es_admin      compliance operations: crypto-shredding (delete data keys), KEK rotation
--                 (re-wrap data keys), plus everything the other roles may do
--
-- Supabase/PostgREST: the roles are granted to `authenticator`, so a server-side JWT with
-- `"role": "es_writer"` (signed with the project's JWT secret, never sent to browsers) selects one.
-- Plain PostgreSQL: create login users and `grant es_writer to <user>`.
-- Read model tables are yours: grant them to es_projector (write) and to whoever reads them.
-- =============================================================================

do $$
declare
  v_role text;
begin
  foreach v_role in array array['es_writer', 'es_projector', 'es_admin'] loop
    if not exists (select 1 from pg_catalog.pg_roles where rolname = v_role) then
      execute format('create role %I nologin', v_role);
    end if;
    execute format('grant usage on schema public to %I', v_role);
    -- Revoke first, so that running the script again also removes privileges dropped from it
    execute format('revoke all on all tables in schema public from %I', v_role);
    execute format('revoke all on all functions in schema public from %I', v_role);
  end loop;
end;
$$;

-- es_writer: appends and aggregate reads (functions run as the caller: SECURITY INVOKER)
grant select, insert on public.events to es_writer;
grant select, insert, update on public.aggregate_sequences to es_writer;
grant select, insert, delete on public.snapshots to es_writer;
grant select, insert on public.es_keys to es_writer;
grant select, insert on public.es_audit to es_writer;
grant usage, select on all sequences in schema public to es_writer;
grant execute on function public.es_append_events, public.es_load_stream, public.es_aggregate_stats,
  public.es_aggregate_since, public.es_uuid_v7 to es_writer;

-- es_projector: the log in commit order, checkpoints; read models are granted by you
grant select on public.events to es_projector;
grant select, insert, update on public.es_projections to es_projector;
grant select on public.es_projection_status to es_projector;
grant select on public.es_keys to es_projector; -- decrypts events in the compliance mode
grant select, insert on public.es_audit to es_projector; -- log reads are audited
grant execute on function public.es_read_all, public.es_project, public.es_reset_projection to es_projector;

-- es_admin: everything above, plus data key rotation and destruction
grant es_writer, es_projector to es_admin;
grant select, insert, update, delete on public.es_keys to es_admin;
grant select, insert, update, delete on public.snapshots to es_admin;

-- Row level security (enabled on these tables by sql/eventstore.sql): the roles see all rows
do $$
declare
  v_grant record;
begin
  for v_grant in
    select * from (values
      ('events', 'es_writer', 'all'), ('aggregate_sequences', 'es_writer', 'all'), ('snapshots', 'es_writer', 'all'),
      ('es_keys', 'es_writer', 'all'), ('events', 'es_projector', 'select'), ('es_projections', 'es_projector', 'all'),
      ('es_keys', 'es_projector', 'select'), ('es_keys', 'es_admin', 'all'), ('snapshots', 'es_admin', 'all'),
      ('es_audit', 'es_writer', 'all'), ('es_audit', 'es_projector', 'all')
    ) as g(table_name, role_name, command)
  loop
    execute format('drop policy if exists %I on public.%I', 'es_role_' || v_grant.role_name, v_grant.table_name);
    execute format('create policy %I on public.%I for %s to %I using (true)%s',
      'es_role_' || v_grant.role_name, v_grant.table_name, v_grant.command, v_grant.role_name,
      case when v_grant.command = 'all' then ' with check (true)' else '' end);
  end loop;
end;
$$;

-- PostgREST (Supabase) switches to these roles from the JWT's role claim
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticator') then
    grant es_writer, es_projector, es_admin to authenticator;
  end if;
end;
$$;

notify pgrst, 'reload schema';
