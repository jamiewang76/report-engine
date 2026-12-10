# Progress: Appwrite migration + Report Builder MVP

Running log for `docs/claude-code-prompt-appwrite-and-report-builder.md`. Work is on branch `appwrite-migration`.

| Step | Date | Result | Notes |
|---|---|---|---|
| A0 Inventory and migration plan | 2026-12-08 | PASS | `docs/appwrite-migration.md`. Checklist verified by grep against the code: 11 tables + 1 view, 12 indexes, 5 constraints/triggers/FKs, 7 pages, 10 route handlers (9 files), 11 app env vars + 1 script var, 1 cron. `deal_events` (named in the prompt) does not exist. Findings that need decisions: **Pro plan required**; report_events can't be immutable against the server API key (§2.5, options a/b/c); Sites' SSR cap is 30 s, so "Refresh now" becomes an async function; write quota (750K/mo) needs skip-unchanged upserts; Next.js 15.5 on Sites isn't explicitly documented, so do a smoke deploy early. |
| A1 ⏸ JAMIE Appwrite Cloud setup | 2026-12-10 | PASS | Site in `Jamie-projects` (sfo). Jamie created API key `report-engine-server` in the console (MCP/CLI cannot create stored keys). **Decision: Appwrite managed PostgreSQL 17** (`report_engine`, Starter, PITR on, SQL API disabled), see appwrite-migration.md §2.0b. `npm run appwrite:check`: database `report_engine` (postgresql 17, s-1vcpu-1gb) status=ready; connected as admin to PostgreSQL 17.12; Tables: 0; OK. |
