-- B1: Report Builder templates (Appwrite PostgreSQL only; the builder never runs on Supabase).
--
-- One row per saved template. Org-scoped like the CRM cache: the app role (re_app) only sees and writes rows of the
-- org set on the transaction (app.org_id). No hard deletes for the app: delete = set deleted_at (restorable by a
-- Super Admin). Visibility ('org' = shared with the company, 'private' = only the creator) and creator-only editing
-- are enforced by the app's queries (src/lib/store/postgres.ts) and tested.

create table if not exists report_templates (
  id              uuid primary key default gen_random_uuid(),
  org_id          text not null references organizations (org_id),
  created_by      text not null,                       -- id4 `sub`
  created_by_name text,
  name            text not null check (length(btrim(name)) between 1 and 120),
  description     text not null default '' check (length(description) <= 2000),
  visibility      text not null default 'org' check (visibility in ('org', 'private')),
  definition      jsonb not null,                      -- validated by src/lib/builder/template.ts
  schema_version  integer not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      text,
  last_run_at     timestamptz,
  run_count       integer not null default 0,
  constraint report_templates_deleted_pair check ((deleted_at is null) = (deleted_by is null))
);

create index if not exists report_templates_org_live on report_templates (org_id, updated_at desc) where deleted_at is null;

alter table report_templates enable row level security;
revoke all on report_templates from public;
grant select, insert, update on report_templates to re_app;   -- no delete: soft delete only

drop policy if exists report_templates_org on report_templates;
create policy report_templates_org on report_templates to re_app
  using (org_id = current_setting('app.org_id', true))
  with check (org_id = current_setting('app.org_id', true));

-- Activity log: the builder's actions (spec "Logging").
alter table report_events drop constraint if exists report_events_action_check;
alter table report_events add constraint report_events_action_check check (action in (
  'view', 'export_xlsx', 'view_empty',
  'admin_assign', 'admin_revoke', 'admin_config_change', 'admin_export_activity',
  'template_create', 'template_update', 'template_delete', 'template_restore',
  'builder_run', 'builder_export_xlsx', 'builder_export_csv'));
