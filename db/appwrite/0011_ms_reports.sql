-- B6: MeasureSquare reports. Report Builder reports that MeasureSquare Super Admins build once and give to customer
-- companies: either every company (audience 'all') or the companies they're assigned to (audience 'selected', one
-- report_assignments row per company with report_id = 'ms-' || id, the same assign/revoke as the built-in reports).
-- Customers run, export and duplicate them; only Super Admins change them (src/lib/builder/msReports.ts).
-- Drafts are seen only by Super Admins. Appwrite PostgreSQL only (the builder doesn't run on Supabase).

create table if not exists ms_reports (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(btrim(name)) between 1 and 120),
  description     text not null default '' check (length(description) <= 2000),
  definition      jsonb not null,                      -- validated by src/lib/builder/template.ts
  schema_version  integer not null,
  audience        text not null default 'selected' check (audience in ('all', 'selected')),
  status          text not null default 'draft' check (status in ('draft', 'live')),
  created_by      text not null,                       -- id4 `sub` of the Super Admin
  created_by_name text,
  updated_by      text not null,
  updated_by_name text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      text,
  constraint ms_reports_deleted_pair check ((deleted_at is null) = (deleted_by is null))
);

-- Server/config table, like report_assignments: read for every company (homepage, admin), so re_app gets an
-- allow-all policy; the app decides who sees what. No delete grant: soft delete only.
alter table ms_reports enable row level security;
revoke all on ms_reports from public;
grant select, insert, update on ms_reports to re_app;
drop policy if exists ms_reports_server on ms_reports;
create policy ms_reports_server on ms_reports to re_app using (true) with check (true);

-- Activity log: changes to MeasureSquare reports (assign/revoke reuse admin_assign / admin_revoke).
alter table report_events drop constraint if exists report_events_action_check;
alter table report_events add constraint report_events_action_check check (action in (
  'view', 'export_xlsx', 'view_empty',
  'admin_assign', 'admin_revoke', 'admin_config_change', 'admin_export_activity',
  'template_create', 'template_update', 'template_delete', 'template_restore',
  'builder_run', 'builder_export_xlsx', 'builder_export_csv',
  'ms_report_create', 'ms_report_update', 'ms_report_delete'));

-- Admin "Report Builder" view: custom report counts per company. report_templates is org-scoped by RLS for re_app;
-- this view runs as its owner and returns counts only, never names or definitions (those are read per company).
create or replace view admin_template_overview as
select org_id,
       count(*) filter (where deleted_at is null)                            as live,
       count(*) filter (where deleted_at is null and visibility = 'private') as private,
       count(*) filter (where deleted_at is not null)                        as deleted,
       coalesce(sum(run_count), 0)::bigint                                   as runs,
       max(updated_at)                                                       as last_changed_at,
       max(last_run_at)                                                      as last_run_at
from report_templates
group by org_id;
revoke all on admin_template_overview from public;
grant select on admin_template_overview to re_app;
