-- A6: sync on Appwrite Functions (Appwrite PostgreSQL only).
--
-- sync_locks: one row per org while a sync runs for it. Taken with one atomic insert ... on conflict ... where expired,
--   so two syncs (nightly tick, "Sync CRM data", a script) never run at once for one org. A lock past expires_at
--   (its holder was killed by the function timeout) is taken over by the next sync.
-- sync_state: small server-side cursors: 'nightly' = which orgs tonight's run has finished (a cut-off run resumes from
--   there on the next tick); 'org:<orgId>' = which datasets an interrupted org sync already finished (resumes at the
--   next dataset).
-- sync_runs.cursor_at: when this run's deal list was requested. The next incremental deal sync starts there (falls back
--   to started_at). A resumed run starts later than the deal fetch it reuses, so started_at alone would skip the deals
--   changed in between.
-- sync_runs.status gains 'partial' (stopped at the time limit; the next run resumes it). Not an error for the UI.
--
-- Both new tables are server tables like sync_runs: no customer data, read/written only by the server's re_app.

create table if not exists sync_locks (
  org_id     text primary key,
  holder     text not null,                -- execution id / script name, for diagnosis
  locked_at  timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists sync_state (
  key        text primary key check (length(key) between 1 and 200),
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

alter table sync_runs add column if not exists cursor_at timestamptz;

revoke all on sync_locks, sync_state from public;
grant select, insert, update, delete on sync_locks to re_app;
grant select, insert, update, delete on sync_state to re_app;

alter table sync_locks enable row level security;
alter table sync_state enable row level security;
drop policy if exists sync_locks_server on sync_locks;
drop policy if exists sync_state_server on sync_state;
create policy sync_locks_server on sync_locks to re_app using (true) with check (true);
create policy sync_state_server on sync_state to re_app using (true) with check (true);
