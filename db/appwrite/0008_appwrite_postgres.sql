-- Appwrite Postgres only (applied by `npm run db:migrate` after supabase/migrations/0001–0007).
-- Replaces Supabase's access model with the one in docs/appwrite-migration.md §2.0b:
--   * The app connects as re_app: not the owner, not a superuser, cannot bypass RLS, cannot change the schema.
--   * Customer data (deals, invoices, purchase_orders, work_orders): RLS policy org_id = app.org_id. The app sets
--     app.org_id per transaction, so Postgres itself returns and accepts only that org's rows (the second wall,
--     on top of the server's own `where org_id = ...`). With app.org_id unset, re_app sees no rows at all.
--   * Server/config tables (organizations, org_users, report_assignments, super_admins, connections, sync_runs,
--     report_events): read across orgs by the admin console and the nightly sync, so re_app gets an allow-all
--     policy there. They are reachable only with the server's credentials, as on Supabase (service role).
--   * report_events stays insert-only twice over: re_app has no UPDATE/DELETE/TRUNCATE grant, and the 0004
--     triggers block those for every role, including the owner.
--   * The owner (admin) is used only for migrations and keeps full access, so later data migrations
--     (backfills like 0006/0007) still work.

-- ---------- 1. Drop the Supabase-only policies and the auth.jwt() shim from 0000 ----------
drop policy if exists deals_same_org on deals;
drop policy if exists invoices_same_org on invoices;
drop policy if exists sync_runs_same_org on sync_runs;
drop policy if exists purchase_orders_same_org on purchase_orders;
drop policy if exists work_orders_same_org on work_orders;
drop function if exists auth.jwt();
drop schema if exists auth;

-- ---------- 2. The app role (login + password are set by `npm run db:app-role`, never in SQL files) ----------
do $$
begin
  if not exists (select from pg_roles where rolname = 're_app') then
    create role re_app nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
  end if;
end
$$;
alter role re_app set statement_timeout = '25s';   -- under the Site's 30 s request cap
alter role re_app set idle_in_transaction_session_timeout = '30s';

revoke all on schema public from public;
grant usage on schema public to re_app;             -- no CREATE: re_app cannot add, alter or drop anything
revoke all on all tables in schema public from public;
revoke all on all sequences in schema public from public;
revoke all on all functions in schema public from public;

-- ---------- 3. Customer data: org-scoped ----------
grant select, insert, update, delete on deals, invoices, purchase_orders, work_orders to re_app;

do $$
declare t text;
begin
  foreach t in array array['deals', 'invoices', 'purchase_orders', 'work_orders'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_org', t);
    execute format(
      'create policy %I on %I to re_app
         using (org_id = current_setting(''app.org_id'', true))
         with check (org_id = current_setting(''app.org_id'', true))', t || '_org', t);
  end loop;
end
$$;

-- ---------- 4. Server/config tables: server-only, read across orgs by admin + sync ----------
grant select, insert, update on organizations, org_users, report_assignments, connections, sync_runs to re_app;
grant select on super_admins to re_app;             -- Super Admins are added by hand, never by the app
grant select, insert on report_events to re_app;    -- insert-only: no update/delete/truncate grant
grant usage, select on sequence sync_runs_id_seq to re_app;
grant select on admin_org_overview to re_app;

do $$
declare t text;
begin
  foreach t in array array['organizations', 'org_users', 'report_assignments', 'super_admins', 'connections', 'sync_runs', 'report_events'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_server', t);
    execute format('create policy %I on %I to re_app using (true) with check (true)', t || '_server', t);
  end loop;
end
$$;
