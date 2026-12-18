-- 0016: per-user settings (first: the Reports homepage welcome panel, dismissed or not).
-- One row per company, user and key. Org-scoped like the other customer tables: the app role (re_app) only sees and
-- writes rows of the org set on the transaction (app.org_id); the app also filters by the session's user.
create table if not exists user_prefs (
  org_id     text not null,
  user_id    text not null,                                   -- id4 `sub`
  key        text not null check (key ~ '^[a-z][a-z0-9_.]{0,39}$'),
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, user_id, key)
);

alter table user_prefs enable row level security;
revoke all on user_prefs from public;
grant select, insert, update, delete on user_prefs to re_app;

drop policy if exists user_prefs_org on user_prefs;
create policy user_prefs_org on user_prefs to re_app
  using (org_id = current_setting('app.org_id', true))
  with check (org_id = current_setting('app.org_id', true));
