-- Built-in reports given to every company (Jamie, 2026-12-16): the built-in counterpart of ms_reports.audience = 'all'.
-- A row here = every company sees that built-in report (src/lib/reports/registry.ts id), live ones only, with its
-- default settings, or a company's own settings when it also has a report_assignments row (kept, so switching back to
-- "only assigned companies" restores exactly who had it). No row = only companies with an assignment.
-- Appwrite PostgreSQL only.

create table if not exists every_company_reports (
  report_id text primary key check (report_id ~ '^[a-z0-9-]{1,60}$' and report_id !~ '^ms-'),
  set_by    text not null,                     -- id4 `sub` of the Super Admin
  set_at    timestamptz not null default now()
);

-- Server/config table like report_assignments and ms_reports: read for every company, so re_app gets an allow-all
-- policy; the app decides who sees what (Super Admin only changes it).
alter table every_company_reports enable row level security;
revoke all on every_company_reports from public;
grant select, insert, delete on every_company_reports to re_app;
drop policy if exists every_company_reports_server on every_company_reports;
create policy every_company_reports_server on every_company_reports to re_app using (true) with check (true);

-- Activity log: giving a built-in report to every company / back to assigned companies only.
alter table report_events drop constraint if exists report_events_action_check;
alter table report_events add constraint report_events_action_check check (action in (
  'view', 'export_xlsx', 'view_empty',
  'admin_assign', 'admin_revoke', 'admin_config_change', 'admin_export_activity', 'admin_audience_change',
  'template_create', 'template_update', 'template_delete', 'template_restore',
  'builder_run', 'builder_export_xlsx', 'builder_export_csv',
  'ms_report_create', 'ms_report_update', 'ms_report_delete'));
