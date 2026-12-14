# Appwrite Migration Plan (step A0)

Inventory of the current Vercel + Supabase app and how each piece maps to Appwrite Cloud.
Source of truth for the inventory: the code on branch `appwrite-migration` at the commit that adds this file.
Nothing here changes behavior; it is the plan that steps A1–A9 follow.

Contents: 1. Current architecture · 2. Appwrite mapping · 3. Appwrite Cloud limits · 4. Risks and rollback · 5. Completeness checklist

---

## 1. Current architecture

### 1.1 Platform and runtime

| Piece | Today |
|---|---|
| App | Next.js **15.5.29** App Router (`next ^15.0.0`), React 19, TypeScript. No `middleware.ts`. `experimental.authInterrupts: true` (for `forbidden()` → `src/app/forbidden.tsx`). |
| Hosting | Vercel (`vercel.json`: `framework: nextjs`). Node runtime; `/api/sync` has `maxDuration = 300`. |
| Database | Supabase Postgres, accessed **only server-side** with the service-role key through `@supabase/supabase-js` (`src/lib/db.ts`). No browser Supabase client, no Supabase Auth. |
| Scheduled job | Vercel cron `17 9 * * *` (09:17 UTC daily) → `GET /api/sync` with `Authorization: Bearer CRON_SECRET`. |
| Auth | MeasureSquare id4 (OIDC, PKCE) → app session cookie. |
| Other deps | `exceljs` (Excel export), `jose` (session JWT). |

### 1.2 Routes

**Pages** (all server-rendered, `force-dynamic` where they read data):

| Route | File | Reads |
|---|---|---|
| `/` | `src/app/page.tsx` | session, `visibleReports` (report_assignments), `dataStatus` (sync_runs), `logViewEmpty` (report_events read + insert), Super Admin check (super_admins) |
| `/reports/[report]` | `src/app/reports/[report]/page.tsx` | `checkReportAccess`, `runReport` (cache tables via `forOrg`, organizations, org_users, sync_runs), `logEvent` (report_events) |
| `/admin` | `src/app/admin/page.tsx` | `orgOverview` (admin_org_overview view), `usersByOrg` (org_users) |
| `/admin/orgs/[orgId]` | `src/app/admin/orgs/[orgId]/page.tsx` | `orgDetail` (view, report_assignments, org_users, report_events), `userLabels`, CRM org search (`searchOrgsForAdmin`) |
| `/admin/reports` | `src/app/admin/reports/page.tsx` | `activeAssignmentsWithOrgs` (report_assignments, organizations), `userLabels` |
| `/admin/activity` | `src/app/admin/activity/page.tsx` | `activity` (report_events with exact count, paged), `orgOverview` |
| (layout) | `src/app/admin/layout.tsx` | `requireSuperAdminPage` (super_admins) |
| (all pages) | `src/app/components/AppHeader.tsx` | `listUserOrgs` (connections.user_orgs), Super Admin check |
| 403 page | `src/app/forbidden.tsx` | – |

**API route handlers:**

| Route | Method | Auth | Touches |
|---|---|---|---|
| `/api/auth/login` | GET | none | sets `pkce_verifier` + `oauth_state` cookies (path `/api/auth`, 10 min), redirects to id4 |
| `/api/auth/callback` | GET | PKCE + state | id4 token exchange, userinfo, CRM `/ups/api/users/{id}`; writes connections, organizations, org_users; reads super_admins; sets session |
| `/api/auth/logout` | GET | – | clears session cookie |
| `/api/auth/switch-org` | POST (form) | session | connections (read/insert/update), CRM `switch_organization`; organizations, org_users |
| `/api/reports/[report]` | GET | session + `checkReportAccess` | JSON or `?format=xlsx`; cache tables; report_events insert |
| `/api/sync` | GET | `Bearer CRON_SECRET` | nightly: all orgs with a non-revoked connection and ≥1 active live report, sequentially, in one request |
| `/api/sync` | POST | session (+ assigned report or Super Admin) | "Refresh now": 1 per org per 15 min (sync_runs check), synchronous sync of the user's org |
| `/api/admin/activity` | GET | Super Admin | report_events CSV (≤10,000 rows); logs `admin_export_activity` |
| `/api/admin/orgs/[orgId]/assign` | POST (form) | Super Admin | org lookup (organizations, else CRM), organizations upsert, report_assignments insert, report_events |
| `/api/admin/orgs/[orgId]/reports/[reportId]` | POST (form `op`) | Super Admin | assign / revoke / config on report_assignments; report_events |

Browser → API calls: `RefreshPanel.tsx` and `SyncControls.tsx` `POST /api/sync`; `UserMenu.tsx` form-posts `/api/auth/switch-org` and links `/api/auth/logout`; home links `/api/auth/login`.

### 1.3 Server modules that touch the database

Every Supabase call in the code (from `grep "db()\|forOrg("`):

| Module | Tables | Operations |
|---|---|---|
| `src/lib/db.ts` | any | `db()` service client; `forOrg(orgId)`: `select`, `upsert` (forces org_id), `deleteIds` (chunks of 200), `selectAll` (paged 1,000, ordered by `id`) |
| `src/lib/access/store.ts` (`supabaseStore: AccessStore`) | report_assignments, super_admins, organizations, org_users, report_events | active assignments for org; is listed super admin; upsert org (3 statements, incl. "first sign-in" fill); upsert org user; insert event; "has event since" (exact count) |
| `src/lib/access/memoryStore.ts` | – | in-memory `AccessStore` for tests |
| `src/lib/admin/data.ts` | admin_org_overview (view), org_users, organizations, report_assignments, report_events | overview, users by org, known-org search (`ilike` on name, `eq` on id), ensure org, assign (insert; unique violation `23505` → "Already assigned"), revoke (update … returning), update config, activity page (exact count, range) + export (≤10k), `in()` lookups |
| `src/lib/admin/orgLookup.ts` | organizations | org by id, else CRM |
| `src/lib/crm/connection.ts` | connections | upsert sign-in row; insert/update switched row; read/rotate encrypted refresh token; pick most recently updated connection for an org |
| `src/lib/orgs.ts` | connections, sync_runs | user's org list; `dataStatus` (last ok sync, latest run) |
| `src/lib/reports/runner.ts` | organizations, org_users | company + reporter names for the header |
| `src/lib/reports/ar-aging/data.ts` | invoices, deals | `forOrg().selectAll` |
| `src/lib/reports/financial-summary/data.ts` | invoices, purchase_orders, work_orders, deals | `forOrg().selectAll` |
| `src/lib/sync.ts` | deals, invoices, purchase_orders, work_orders, sync_runs | upsert in chunks of 500; prune deleted ids; sync_runs insert/update; last ok run for incremental deals |
| `src/app/api/sync/route.ts` | connections, sync_runs | org list for cron; 15-min rate limit |

Modules with no database access (portable as-is): `auth/id4.ts`, `auth/session.ts`, `crm/client.ts`, `crm/orgs.ts`, `crm/adminOrgs.ts`, `crm/types.ts`, `access/index.ts` (logic over `AccessStore`), `admin/guard.ts`, all of `src/lib/reports/*` except `data.ts` files and `runner.ts`, `env.ts`.

### 1.4 Supabase tables

Migrations `0001`–`0007` (applied by hand). Types: `text`, `timestamptz` (ts), `date`, `numeric` (num), `boolean` (bool), `jsonb`.

**organizations** (0004, 0005) — PK `org_id`.
`org_id text`, `name text not null`, `first_seen_at ts null` (first sign-in), `last_seen_at ts null`, `added_by text`, `added_at ts`. RLS on, no policies.

**org_users** (0004) — PK `(org_id, user_id)`, FK org_id → organizations.
`org_id`, `user_id` (id4 `sub`), `email`, `name`, `first_seen_at ts not null default now()`, `last_seen_at ts not null default now()`. RLS on, no policies.

**super_admins** (0004) — PK `user_id`.
`user_id`, `email`, `added_by not null`, `added_at ts default now()`. RLS on, no policies. Seeded by hand (`supabase/seed/super_admin_jamie.sql`).

**connections** (0001, 0002, 0003) — PK `(org_id, user_id)`.
`org_id`, `user_id`, `email`, `refresh_token_enc text null` (AES-256-GCM, key `TOKEN_ENCRYPTION_KEY`), `revoked bool default false`, `created_at`, `updated_at`, `user_name`, `org_name`, `source_org_id text`, `user_orgs jsonb` (`[{id,name}]`).
Check `connections_token_or_source`: `refresh_token_enc is not null or source_org_id is not null`.
Index `connections_user (user_id) where not revoked`. RLS on, **no policies** (tokens never readable outside the service role).

**report_assignments** (0004) — PK `id bigint identity`, FK org_id → organizations.
`org_id`, `report_id`, `config jsonb default {}`, `assigned_by not null`, `assigned_at ts default now()`, `revoked_at ts`, `revoked_by text`.
Check: `revoked_at` and `revoked_by` both null or both set. **Partial unique index** `report_assignments_active_uniq (org_id, report_id) where revoked_at is null`; partial index `report_assignments_org_active (org_id) where revoked_at is null`. Rows are never deleted. RLS on, no policies.

**report_events** (0004) — PK `id bigint identity`. Insert-only activity log.
`org_id text null` (null for console-wide actions), `user_id not null`, `user_email`, `report_id`, `action text not null` with check in (`view`, `export_xlsx`, `view_empty`, `admin_assign`, `admin_revoke`, `admin_config_change`, `admin_export_activity`), `params jsonb default {}`, `row_count int`, `created_at ts default now()`.
Indexes: `(org_id, created_at desc)`, `(report_id, created_at desc)`, `(created_at desc)`.
Triggers `report_events_no_update_delete` (before update/delete, per row) and `report_events_no_truncate` raise `insufficient_privilege`; **the service role cannot bypass them**. Verified by `supabase/tests/report_events_immutable.sql`. RLS on, no policies.

**sync_runs** (0001, 0002) — PK `id bigserial`.
`org_id not null`, `started_at ts default now()`, `finished_at ts`, `status text default 'running'` (running | ok | error), `counts jsonb`, `error text`.
Index `sync_runs_org_started (org_id, started_at desc)`. RLS select policy `org_id = jwt.org_id`.

**deals** (0001, 0007) — PK `(org_id, id)`.
`name`, `job_number`, `pipeline_name`, `stage_name`, `owner_name`, `estimator_name`, `account_name`, `created_on ts`, `bid_due_at ts`, `closing_date ts`, `expected_win_date ts`, `won_date ts`, `lost_date ts`, `closed_date ts`, `is_closed bool`, `win_probability num`, `contract_total num`, `contract_total_with_co num`, `material_cost num`, `labor_cost num`, `other_cost num`, `raw jsonb not null`, `synced_at ts`.
Index `deals_org_won (org_id, won_date)`. RLS select policy by `org_id` claim.

**invoices** (0001, 0006, 0007) — PK `(org_id, id)`.
`deal_id`, `number`, `deal_name`, `job_number`, `account_name`, `status`, `invoice_date ts`, `due_date ts`, `amount num`, `pre_tax_total num`, `tax_amount num`, `paid_amount num`, `credit_applied num`, `retainage_amount num`, `retainage_due_date ts`, `is_deposit bool`, `payment_term text`, `last_updated_on ts`, `tax_name`, `tax_rate num`, `deposit_invoiced_amount num`, `sov_id`, `bid_id`, `change_order_id`, `raw jsonb not null`, `synced_at ts`.
Indexes `invoices_org_due (org_id, due_date)`, `invoices_org_date (org_id, invoice_date)`. RLS select policy by `org_id` claim.

**purchase_orders** (0007) — PK `(org_id, id)`.
`number`, `status`, `category`, `vendor_id`, `vendor_name`, `vendor_ref_number`, `deal_id`, `deal_name`, `job_number`, `account_name`, `owner_name`, `order_date ts`, `ship_date date`, `po_date date`, `amount num`, `pre_tax_total num`, `created_on ts`, `last_updated_on ts`, `raw jsonb not null`, `synced_at ts`.
Index `purchase_orders_org_order_date (org_id, order_date)`. RLS select policy by `org_id` claim.

**work_orders** (0007) — PK `(org_id, id)`.
`number`, `status`, `type`, `contractor_id`, `contractor_name`, `installer_type`, `deal_id`, `deal_name`, `job_number`, `account_name`, `owner_name`, `order_date date`, `start_date_time ts`, `end_date_time ts`, `amount num`, `pre_tax_total num`, `created_on ts`, `last_updated_on ts`, `raw jsonb not null`, `synced_at ts`.
Index `work_orders_org_order_date (org_id, order_date)`. RLS select policy by `org_id` claim.

**View `admin_org_overview`** (0004, recreated 0005, `security_invoker`, revoked from anon/authenticated): one row per organization with `active_reports` (count), `last_sync_at` (max ok `sync_runs.finished_at`), `last_export_at` (max `export_xlsx` event), `user_count`.

Note: the prompt lists a `deal_events` table. **It does not exist in the code or migrations**; nothing to migrate. (If Bid Timing later needs stage history, it is new work.)

Other SQL files: `supabase/checks/financial_summary_verify.sql` (read-only verification queries), `supabase/tests/report_events_immutable.sql` (trigger test), `supabase/seed/super_admin_jamie.sql`.

### 1.5 Environment variables

From `src/lib/env.ts` (the only place the app reads env, apart from tests/scripts):

| Var | Used for | Secret |
|---|---|---|
| `APP_URL` | redirects, id4 `redirect_uri` = `${APP_URL}/api/auth/callback` | no |
| `SESSION_SECRET` | HS256 key for the `re_session` cookie | yes |
| `TOKEN_ENCRYPTION_KEY` | AES-256-GCM key (base64) for `connections.refresh_token_enc` | yes |
| `CRON_SECRET` | Bearer for `GET /api/sync` | yes |
| `ID4_ISSUER` | OIDC discovery | no |
| `ID4_CLIENT_ID` | OIDC client | no |
| `ID4_CLIENT_SECRET` | OIDC client | yes |
| `ID4_SCOPES` | optional; default `openid profile email crm-api offline_access` | no |
| `CRM_API_BASE` | crm11api base URL (`/api/*`, `/ups/api/*`, `/connect/token`) | no |
| `SUPABASE_URL` | Supabase | no |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role | yes |

Scripts only: `CRM_ACCESS_TOKEN`, `CRM_API_BASE` (`scripts/probe.ts`). Tests set `APP_URL` / `CRM_API_BASE` themselves.

### 1.6 Scheduled jobs

One: Vercel cron `17 9 * * *` → `GET /api/sync`. It loads every org with a non-revoked connection, skips orgs without an active live report, and runs `syncOrg` for each **sequentially inside a single 300 s request**. There is no per-org lock and no resume: if the request times out, the remaining orgs are skipped until the next night, and the interrupted org's `sync_runs` row stays `running`.

### 1.7 Sync flow (`src/lib/sync.ts`)

1. Read the org's last `ok` run → `since` (for deals).
2. Insert a `sync_runs` row (`running`).
3. `clientForOrg(orgId)`: newest non-revoked connection → access token (refresh the sign-in row's token, store the rotated refresh token; for switched rows, refresh the source org's token then `switch_organization`). Tokens cached in memory per instance.
4. **Deals**: `GET /api/Deals?IsViewAll=true&UpdatedStart=since` (paged by `CrmClient.all`), then `GET /api/Deals/{id}` per deal (concurrency 4); upsert in chunks of 500.
5. **Invoices**: full list `GET /api/Invoices` (no updated-since filter); detail only for new / open / payment-changed / edited / retainage invoices; upsert; **prune** cached ids not in a non-empty list.
6. **POs / WOs** (only if an assigned report lists them in `dataSources.tables`, or drafts for a Super Admin): full list, upsert, prune.
7. Update `sync_runs` → `ok` + `counts`, or `error` + message.

CRM money is integer cents → dollars via `money()`. Reports read the cache only.

### 1.8 Auth flow and sessions

1. `/api/auth/login`: PKCE verifier + state in httpOnly cookies → id4 authorize URL (`?prompt=login` forces the login screen).
2. id4 → `/api/auth/callback?code&state`: verify state, exchange code (with client secret), fetch userinfo + CRM user profile (org list, full name), derive identity (`identityFromTokens`), save the connection (encrypted refresh token, `user_orgs`), record sign-in (organizations + org_users), compute Super Admin, set the session.
3. **Session** = `re_session` cookie, HS256 JWT (`jose`, `SESSION_SECRET`), 12 h, httpOnly, secure, sameSite=lax. Payload: `userId, orgId, orgName, homeOrgId, email, name, superClaim, timeZone, isSuperAdmin` (display hint only). No server-side session store. CRM tokens never go to the browser.
4. **Org switch**: `POST /api/auth/switch-org` → must be in the user's org list → CRM `switch_organization` token proves membership → switched connection row (no token) + sign-in bookkeeping → new session cookie.
5. **Super Admin**: `@measuresquare.com` email AND (`isSuper` claim at sign-in OR `super_admins` row), re-checked on every admin request.
6. **Report access**: `checkReportAccess` on every report page/API/export: live + active assignment for the session org (drafts: Super Admin preview only).

None of this depends on Supabase except the tables it reads/writes, so it moves unchanged.

---

## 2. Appwrite mapping

### 2.0 Project placement (decision, 2026-12-08)

Jamie decided report-engine runs as a **Site in the existing Pro project `Jamie-projects`**, not in a dedicated project.

**Trade-off accepted:** Appwrite API keys and teams are project-wide, and a key can't be limited to one database. Any key in `Jamie-projects` with `rows.read` / `rows.write` can read or change report-engine's data, including the cached CRM data and the encrypted refresh tokens. The tokens stay unusable without `TOKEN_ENCRYPTION_KEY`, which lives only in the Site/Function env. Report-engine's key can also reach the other apps' data.

**Mitigations:**
- report-engine has its own API key, used only by report-engine.
- Other apps' keys in the project get only the scopes they need. Review them once before customer data is synced (A5).
- Every report-engine resource is namespaced with an `re` prefix:
  - database `report_engine`
  - team ids `re` + 32 hex
  - functions `re-sync-nightly` and `re-sync-org`
  - Site `report-engine`
  
  This prevents collisions and lets `appwrite:setup` touch only its own resources.
- The setup and migration scripts refuse to modify anything outside these ids.
- Moving to a dedicated project later is possible: rerun `appwrite:setup` there, run A5 again and resync.

### 2.0b Database decision: Appwrite managed PostgreSQL (2026-12-10)

**Decision (Jamie, 2026-12-10):** the cache and config database is an **Appwrite managed PostgreSQL** database, not TablesDB.
- Database: id `report_engine`, PostgreSQL 17 (same major as Supabase), Starter spec `s-1vcpu-1gb`.
  - Starter is $10/mo: 1 vCPU, 1 GB RAM, 10 GB storage, 100 connections. Pro's database credit likely covers it.
  - PITR (point-in-time recovery) is on: 7 days, +20%.
  - Storage autoscales to 30 GB.
  - Scale-to-zero after 60 idle minutes.
  - Host `db-2f330985248d.sfo.appwrite.center`.
- The Appwrite SQL-over-API is **disabled**. The app connects only over the Postgres protocol.

**This supersedes the TablesDB-specific parts of this plan.** Specifically:
- §2.3 collection, document-ID and `active_key` design
- §2.4 teams as the second wall
- the TablesDB row, ID, bulk and permission rows in §3
- the §2.5 gap

| Area | With Postgres |
|---|---|
| Schema (A3) | Apply `supabase/migrations/0001–0007` to the new database over the **direct** port 5432, in an idempotent runner (`npm run db:migrate`, with a `schema_migrations` table). Supabase-specific bits are adapted in a new `0008_appwrite_postgres.sql`. The `auth.jwt()` RLS policies become `current_setting('app.org_id', true)` policies, and `revoke ... from anon, authenticated` is guarded because those roles don't exist. |
| Second wall (was RLS) | RLS stays on. The app connects as **`re_app`** (login, not the owner, `nobypassrls`, no DDL), not `admin`. Customer tables (`deals`, `invoices`, `purchase_orders`, `work_orders`) have a policy `org_id = current_setting('app.org_id', true)`; with no org set, nothing is visible. The repository sets `app.org_id` per transaction (`set_config(..., true)`), so the database itself enforces the org filter, on top of the server's `WHERE org_id`. Server tables (organizations, org_users, report_assignments, super_admins, connections, sync_runs, report_events) get an explicit allow policy for `re_app`, with table grants limiting what it can do (super_admins read-only, report_events select+insert only). **Deviations (A3, 2026-12-14):** no `FORCE ROW LEVEL SECURITY` (it only affects the owner, which the app never uses, and would block admin backfills like 0006/0007); `sync_runs` is a server table, not org-scoped, because the admin overview reads it across orgs and it holds no customer data. |
| report_events insert-only | **The Postgres triggers work as today**, and the `readwrite` role can't drop or alter them. `supabase/tests/report_events_immutable.sql` runs unchanged. The §2.5 gap is closed. |
| Data access (A2/A4) | Repository interface as planned. Implementations: `supabase` (today) and `postgres` (`pg` driver through the **pooler, port 6432, transaction mode**, so no session-level prepared statements). `STORE=supabase\|postgres`. One test suite runs against both. |
| IDs, upserts, paging | Unchanged SQL: `(org_id, id)` primary keys, `on conflict` upserts, keyset paging. |
| Sync write volume | No per-write quota (we pay for the instance), so skip-unchanged upserts are optional. |
| Env | `DATABASE_URL` (pooled 6432, runtime, `readwrite` role) and `DATABASE_URL_DIRECT` (5432, `admin`, migrations only, never on the Site). Both are secret; copy them from the database's Credentials dialog. |
| Still applies | Sites 30 s SSR cap, async functions for sync, per-org lock (Postgres advisory lock via the direct port or a lock table; transaction-mode pooling breaks session advisory locks), Next.js 15.5 smoke test, rollback plan. |

### 2.1 Overview

| Today | Appwrite | Notes |
|---|---|---|
| Next.js on Vercel | **Appwrite Sites** (SSR, Node) | Same app, same routes. See §3 for Next.js 15.5 support. `APP_URL` changes → new id4 redirect URI (step A8, ⏸ JAMIE). |
| Vercel cron → `GET /api/sync` | **Appwrite Function `re-sync-nightly`** (schedule `17 9 * * *`) | Runs the shared `src/lib/sync.ts` code, bundled for the function. No HTTP route, so `CRON_SECRET` is no longer needed for the nightly path. |
| `POST /api/sync` ("Refresh now") | Site route keeps the auth + 15-min check, then starts **Appwrite Function `re-sync-org`** as an **async execution** and returns 202 | UI polls `dataStatus` (already shows "running" / "Data as of"). |
| Supabase tables | **Appwrite Databases**, one database `report_engine`, one collection per table (§2.3) | Created by `npm run appwrite:setup` (A3). |
| `forOrg()` / service role | **Repository interface** (`src/lib/store/`, A2) with Supabase and Appwrite implementations, `STORE=supabase\|appwrite` | Every customer-data method takes `orgId`; no method reads customer data without it. |
| RLS (second wall) | **Document security + one Appwrite team per org** (§2.4) | The server still filters by `org_id` on every query. |
| report_events triggers | Collection permissions with **no update/delete for anyone**, a repository with insert + read only, and a test (§2.5) | See the gap noted in §2.5. |
| `admin_org_overview` view | Computed in the repository (parallel queries per org) | No views in Appwrite. |
| Encrypted refresh tokens | Same ciphertext, copied as-is (A5) | `TOKEN_ENCRYPTION_KEY` unchanged. |
| Session cookie, id4, CRM client, Excel, reports | Unchanged | Pure Node code. |

### 2.2 Functions design (A6)

- **`re-sync-nightly`** (scheduled): lists orgs with a non-revoked connection and ≥1 active live report; for each org, acquires the per-org lock and syncs it. It processes orgs one at a time and stops starting new orgs when its time budget is near the function timeout, saving a cursor (last completed org id + run date) in a `sync_state` document. The next execution (re-triggered by itself asynchronously, or the next schedule tick) resumes from the cursor.
- **`re-sync-org`** (on demand, async): syncs one org (`{ orgId, tables }` in the body). Called by the Site's `POST /api/sync` after the session/assignment/rate-limit checks. Never callable from the browser (execute permission: none for users; the Site calls it with the server API key).
- **Per-org lock**: a `sync_locks` document with ID derived from the org id, created with `createDocument` (fails if it exists = lock held) and deleted at the end; a lock older than the function timeout + margin is treated as stale and taken over. Two syncs can then never run at once for one org, which also protects refresh-token rotation.
- **Large orgs**: if one org's sync can exceed the timeout, the sync is split per dataset (deals → invoices → POs → WOs), with the dataset cursor stored in `sync_state` so a cut-off run resumes from the next dataset. Stale `running` rows are closed as `error: "timed out"`.
- New collections for this: `sync_state`, `sync_locks` (server-only, no client permissions).

### 2.3 Collections

Conventions for every collection:
- **Document ID**: deterministic and valid for Appwrite's ID rules (§3). Composite keys use `h(...)` = first 32 hex chars of SHA-256 of the key string, prefixed so it never starts with a special character: e.g. `d` + `h(orgId:crmId)` → 33 chars. Natural keys are stored as attributes, with a unique index.
- **Types** (TablesDB column types, §3): `text` → `varchar` sized to the data; `timestamptz` → datetime; `date` → `varchar(10)` `YYYY-MM-DD` (avoids time-zone shifts from storing a date as midnight UTC); `numeric` → float (double); money stays dollars as today; `boolean` → boolean; `raw` jsonb → `mediumtext` (JSON-encoded, off-page); other jsonb → `text`; sync tables also get `content_hash varchar(64)` so unchanged rows are not rewritten (§3, write quota); identity ids → Appwrite `$id` (`ID.unique()`), so `ActiveAssignment.id` becomes a string.
- `org_id` is a required attribute on every customer-data collection, and the first attribute of every index.

| Collection | Document ID | Attributes (beyond the table's columns) | Indexes | Permissions |
|---|---|---|---|---|
| organizations | `o` + h(orgId) | as table | unique(org_id); name (search) | none for clients |
| org_users | `u` + h(orgId:userId) | as table | unique(org_id,user_id); user_id; (org_id,last_seen_at) | none |
| super_admins | `s` + h(userId) | as table | unique(user_id) | none |
| connections | `c` + h(orgId:userId) | `user_orgs` JSON string | unique(org_id,user_id); (user_id,revoked); (org_id,revoked,updated_at) | **none** |
| report_assignments | `ID.unique()` | `active_key` string: `${org_id}:${report_id}` while active, `${org_id}:${report_id}:revoked:${$id}` once revoked | **unique(active_key)** (replaces the partial unique index); (org_id,revoked_at); (revoked_at,assigned_at) | none |
| report_events | `ID.unique()` | `params` JSON string | (org_id,created_at); (report_id,created_at); (created_at); (action,created_at); (user_id,created_at) | create: server only; **no update/delete** |
| sync_runs | `ID.unique()` | `counts` JSON string | (org_id,started_at); (org_id,status,finished_at) | read team:{org} |
| deals | `d` + h(orgId:id) | `crm_id` (= table `id`), `raw` JSON string | unique(org_id,crm_id); (org_id,won_date); (org_id,created_on); (org_id,closed_date); (org_id,synced_at) | read team:{org} |
| invoices | `i` + h(orgId:id) | `crm_id`, `raw` | unique(org_id,crm_id); (org_id,invoice_date); (org_id,due_date); (org_id,last_updated_on); (org_id,deal_id) | read team:{org} |
| purchase_orders | `p` + h(orgId:id) | `crm_id`, `raw` | unique(org_id,crm_id); (org_id,order_date); (org_id,last_updated_on) | read team:{org} |
| work_orders | `w` + h(orgId:id) | `crm_id`, `raw` | unique(org_id,crm_id); (org_id,order_date); (org_id,last_updated_on) | read team:{org} |
| sync_state (new) | `t` + h(orgId) / `nightly` | cursor JSON | – | none |
| sync_locks (new) | `l` + h(orgId) | `acquired_at`, `holder` | – | none |

Checks that move into code (Appwrite has no CHECK constraints or FKs), each covered by a repository test in A4:
- connections: `refresh_token_enc` or `source_org_id` must be set.
- report_assignments: `revoked_at`/`revoked_by` set together; org must exist before assigning (already checked in `assignReport`).
- report_events: `action` must be one of the allowed values.
- org_users / report_assignments FK to organizations: the repository checks the org exists (sign-in creates the org before the user, as today).

### 2.4 Tenant isolation: teams as the second wall

- One Appwrite **team per org**, team ID = `re` + first 32 hex of SHA-256(orgId) (deterministic, 34 chars, valid characters; the `re` prefix keeps them apart from other apps' teams in the shared project, §2.0). Created by `appwrite:setup` for existing orgs and by the repository when a new org is first recorded (sign-in or admin add).
- Customer-data documents (deals, invoices, purchase_orders, work_orders, sync_runs) get `read("team:{teamId}")` only, with document security on and **no** collection-level read for any role. No client write permissions anywhere.
- **What this wall actually protects**: users don't sign in to Appwrite (they sign in through id4, and the browser never gets an Appwrite session or key), so no client can read any document today. The team permission makes sure that if a client-side Appwrite session is ever introduced, it can only read its own org's documents. Server requests use the API key, which bypasses permissions (as the Supabase service role bypasses RLS). **The primary wall stays the server-side `org_id` filter in every repository method**, plus the tenant-isolation tests in A4.

### 2.5 report_events: insert-only

Today the Postgres trigger blocks update/delete **even for the service role**. Appwrite equivalent:
1. Collection permissions: `create` for no client role (server creates); **no `update` or `delete` permission for any role**; document security off.
2. The repository (`src/lib/store/`) exposes only `insertEvent`, `listEvents`/`hasEventSince`, and no update/delete methods. A test asserts the interface has no such methods and that no code path calls `updateDocument`/`deleteDocument` on `report_events` (grep test).
3. A4 test: an attempt to update/delete an event with a client (non-API-key) role is rejected.

**Gap (needs Jamie's decision, see §4):** Appwrite API keys with `documents.write` (or `rows.write`) can update and delete any document, and scopes can't be limited per collection. So, unlike the Postgres trigger, Appwrite cannot stop the server key itself from changing events. Options: (a) accept: code + tests + permissions (recommended for now); (b) add a hash chain (`prev_hash`, `hash` per event) so any edit or deletion is detectable by a verification script; (c) mirror events nightly to an append-only store (e.g. a Storage bucket file per day without update permission). (a) + (b) gives tamper evidence cheaply.

### 2.6 Query translation notes (A4)

| Supabase usage | Appwrite |
|---|---|
| `selectAll` paged by offset (1,000) | cursor pagination (`Query.cursorAfter($id)`, `Query.orderAsc('$id')`, `Query.limit(n)`); offset paging is slow at depth |
| `.eq/.in/.is(null)/.gte/.lt/.order/.limit` | `Query.equal` (array = IN), `Query.isNull`, `Query.greaterThanEqual`, `Query.lessThan`, `Query.orderDesc/Asc`, `Query.limit` |
| `upsert(..., onConflict)` | deterministic `$id` + upsert (bulk upsert where available, §3) |
| `select('id', {count:'exact', head:true})` | `listDocuments` with `Query.limit(1)` and `total` (note total-count cap, §3), or `Query.select(['$id'])` |
| `ilike` search (`name`, `user_email`) | `Query.contains` (substring) or `Query.search` with a fulltext index; case-insensitivity to verify in A4 |
| `or(...)` | `Query.or([...])` |
| unique violation `23505` | Appwrite `409 document_already_exists` → "Already assigned" |
| `update().eq().is(null).select()` (revoke) | read active (by `active_key`), then `updateDocument`; unique `active_key` prevents double-active |
| `admin_org_overview` | per-org parallel queries (count assignments, last ok sync, last export, user count) — fine for tens of orgs; revisit beyond ~200 |
| date-only `date` columns | stored as `YYYY-MM-DD` strings, compared lexically (same as ISO) |
| timestamptz output format | Appwrite returns `...T..:..:..sss+00:00`; code uses `Date.parse` / first 10 chars; A4 tests compare report totals on both stores |

---

## 3. Appwrite Cloud limits that affect us

Researched 2026-12-08. **[src]** = not stated in the docs; taken from Appwrite's open-source code (`appwrite/appwrite` constants, `utopia-php/database`, `sdk-for-node`). Self-hosted defaults that Cloud most likely shares; A3/A4 tests confirm the ones we depend on. **UNVERIFIED** = no source found.

**API naming.** Appwrite's current database API is **TablesDB** (tables / rows / columns). The old Databases API (collections / documents / attributes) has been deprecated since 1.8.0. It still gets security fixes, but new features (bulk ops, transactions, new string types) ship only in TablesDB. **We use TablesDB.** In this plan "collection" = table, "document" = row, "attribute" = column. ([changelog 2025-08-26](https://appwrite.io/changelog/entry/2025-08-26-2))

**Plan: Pro is required.** On Free: 2 functions per project, cron at most hourly, 100 teams, 100 rows per bulk op, 1-hour logs, no backups, and the project freezes when it hits a limit. ([pricing](https://appwrite.io/pricing.md))

| Limit | Value (Pro) | How we handle it |
|---|---|---|
| **Function timeout** | Async executions run up to the function's `timeout`, max **900 s**. **Synchronous** `createExecution` is capped at **30 s**. ([execute](https://appwrite.io/docs/products/functions/execute)) | Sync functions run **async only** (`async: true`), with timeout 900 s (3× today's 300 s). Per-dataset resume cursor for orgs that still don't fit (§2.2). |
| **Function memory / CPU** | Default 0.5 CPU / 512 MB; Pro up to 4 CPU / 4 GB. ([compute](https://appwrite.io/docs/advanced/platform/compute)) | Start at 1 CPU / 1 GB (sync holds one org's lists in memory). Measure peak memory on the test org in A6. |
| **Function runtime** | Node 22 / 24 / 26 supported; older versions are end of life. ([changelog 2026-10-23](https://appwrite.io/changelog/entry/2026-10-23)) | `node-22` for Functions and the Site (matches `@types/node` 22). |
| **Cron** | Standard 5-field cron, UTC, any frequency on Pro. | `17 9 * * *`, same as today. |
| **Function request/response body** | UNVERIFIED. | Bodies stay tiny (`{orgId, tables}`); results go to `sync_runs`, not the response. |
| **Sites SSR request timeout** | **30 s, the max on Cloud**; streams are cut at 30 s. ([sites/develop](https://appwrite.io/docs/products/sites/develop)) | Today `POST /api/sync` runs the whole sync inside the request (up to 300 s). It becomes an async function call that returns 202 (§2.2). Report pages and Excel export target < 2 s (standard §8). A4 adds a timing test on 5,000 synthetic invoices; anything near 30 s moves to a function. |
| **Sites + Next.js 15.5** | Next.js SSR is supported, and Next 16 support was announced 2025-10-30. **Next 15 support, route handlers and `experimental.authInterrupts` are not documented (UNVERIFIED).** Sites run Next in a Node container. ([sites/nextjs](https://appwrite.io/docs/products/sites/frameworks/nextjs)) | Deploy a smoke build early (after A1) to check route handlers, cookies, redirects, `forbidden()` and the xlsx download. If something fails, add `output: 'standalone'` or replace `forbidden()` with an explicit 403 render. Upgrading to Next 16 is a separate decision, not part of this migration. |
| **Rows per list request** | No hard cap; the default is 25. Big pages are slower. ([pagination](https://appwrite.io/docs/products/databases/pagination)) | Cursor paging with pages of 1,000 (`Query.cursorAfter`), plus `total: false` where no count is needed. |
| **Queries per request** | 100 queries, each ≤ 4,096 chars [src]. | Our largest query uses about 6. |
| **Values in one `Query.equal` (IN)** | 500 [src]. | Chunk `in()` lookups (`usersByOrg`, `userLabels`, prune deletes) at 200, as today. |
| **Bulk create / upsert / delete** | **1,000 rows per request on Pro**, atomic, server key only. `deleteRows` with no query deletes **every row**. ([bulk](https://appwrite.io/docs/products/databases/bulk-operations)) | Sync uses `upsertRows` in batches of ≤ 1,000. Prune uses `deleteRows` always with `org_id` plus an explicit id list, never an empty query. A guard throws if the query list is empty, and a test covers it. |
| **Transactions** | Supported, up to 1,000 operations on Pro. ([transactions](https://appwrite.io/docs/products/databases/transactions)) | Used for assignment revoke and re-assign, and for lock takeover. Not used for sync batches, which are already atomic per batch. |
| **DB writes / reads per month** | **750K writes and 1.75M reads included on Pro**, then $0.10 per 100K writes and $0.06 per 100K reads. ([pricing](https://appwrite.io/pricing.md)) | **Cost risk:** today's sync re-upserts every listed invoice, PO and WO each night. A4 changes this: the sync stores a `content_hash` per row and upserts only new or changed rows, and prunes only removed ones. Reports read every row of the org on each view. A6 measures reads and writes per sync and per report view on the test org and estimates monthly use. |
| **Row size** | A **64 KB** row width shared by inline columns. `varchar` counts in full; `text` / `mediumtext` / `longtext` are stored off-page (a 20-byte pointer). `varchar` max is 16,381–16,383 (the sources conflict). ([new string types](https://appwrite.io/blog/post/new-string-types)) | `raw` → **`mediumtext`** (up to 4 MB, off-page). The other JSON columns (`params`, `config`, `counts`, `user_orgs`) → `text`. Short strings → `varchar` sized to the data (ids 64, names 255, `refresh_token_enc` 2,048). A3 checks the sum of inline widths per table stays well under 64 KB, and measures real `raw` sizes on the test org. |
| **Columns / indexes per table** | About 1,017 columns incl. internals [src]; **64 indexes per table** [src]; index length max **768** bytes [src]; only `varchar` < 768 is fully indexable. | Largest table (invoices) has about 32 columns and about 6 indexes. Indexed strings are `varchar(64)` (org_id, crm_id) or ≤ 255. Name search uses a fulltext index. |
| **IDs** (row, table, team) | ≤ **36 chars**; `a-z A-Z 0-9 . - _`; can't start with a special character. ([tablesDB ref](https://appwrite.io/docs/references/cloud/server-nodejs/tablesDB)) | Deterministic ids = 1 letter + 32 hex chars of SHA-256 = 33 chars (§2.3). Team id = `re` + 32 hex = 34. |
| **Rate limits** | Apply to **Client SDKs only**, not to Server SDK requests with an API key. Abuse limits can still apply to aggressive concurrency. ([rate limits](https://appwrite.io/docs/advanced/platform/rate-limits)) | All access is server-side with the API key. Sync writes go one org at a time, bulk and sequential. |
| **Permissions / teams** | `Permission.read(Role.team(id))`; row security is a per-table setting; teams are unlimited on Pro; about 100 permissions per row [src]. ([permissions](https://appwrite.io/docs/advanced/platform/permissions)) | Exactly 1 permission per customer-data row (§2.4). |
| **Site / function API keys** | Sites and Functions can receive an automatic per-execution key (`x-appwrite-key`) with configured scopes. | The app uses one project API key (`APPWRITE_API_KEY`) with the minimum scopes listed in A1. The automatic keys are unused, to keep one auditable key. |
| **Domains, bandwidth, logs, backups** | 50 domains/org, 2 TB bandwidth, 7-day logs, daily backups kept 7 days (Pro). | Enough. Backups cover config tables; cached CRM data can always be resynced. |

---

## 4. Risks and rollback

### Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | Function timeout shorter than a large org's sync | Per-dataset resume cursor, stale-run cleanup, timing logged per dataset in `sync_runs.counts` (A6 forced-timeout test). |
| R2 | report_events can't be made immutable against the server key | §2.5 options; decision needed. |
| R3 | `raw` JSON too large for a string attribute for some records | Measure real max sizes on the test org in A3; size the attribute with headroom; on overflow, store a trimmed `raw` (drop large arrays the reports don't use) and log it. Typed columns carry everything reports filter on. |
| R4 | Subtle data differences (float vs numeric, date strings, timestamp format) change report totals | A2/A4 run the same tests on both stores; A8 side-by-side totals for the test org (same as-of date). |
| R5 | Sites' Next.js support gaps (e.g. `experimental.authInterrupts`, streaming, route handler body sizes, Excel download size) | Verified on the Appwrite deployment in A8 (403 page, xlsx download). Fallback: replace `forbidden()` with an explicit 403 page render. |
| R6 | Total counts capped / slow for the activity log as it grows | Cursor paging; show "5,000+" when capped. |
| R7 | Partial unique index replaced by `active_key` | Unit test: second active assignment → 409; revoke + re-assign works. |
| R8 | Two syncs of one org in parallel rotating the same refresh token (one fails, connection could break) | Per-org lock (A6). |
| R9 | id4 redirect URI / `APP_URL` change breaks sign-in | Add the Appwrite callback URL in id4 before testing (A8 ⏸ JAMIE); keep the Vercel URL registered until cutover. |
| R10 | Appwrite rate limits during a full resync | Server key requests (§3); upsert in batches; sync orgs one at a time. |
| R11 | Region / data residency or latency to crm11api | Choose the Appwrite region closest to crm11api in A1. |
| R12 | Sites' 30 s SSR cap | Sync moves to async functions; reports are measured in A4/A8. |
| R13 | Monthly write quota (750K on Pro) exceeded by nightly full-list upserts | `content_hash` skip-unchanged (§3); usage measured in A6. |
| R14 | Next.js 15.5 on Sites is not explicitly documented | Smoke deploy right after A1, before A2–A7 depend on it. |

### Rollback plan

- **Until A9 cutover**: production stays on Vercel + Supabase. Appwrite runs in parallel on its own URL; nothing customer-facing changes. Rollback = stop using the Appwrite URL.
- **A2 (repository abstraction)** ships to Vercel with `STORE=supabase`, no behavior change; revert the commit if A/R Aging or Financial Summary totals change.
- **At cutover**: Supabase is set read-only, **not deleted**; Vercel project and cron are disabled, **not deleted**. Rollback within the 7-day monitoring window = re-enable the Vercel cron, set `STORE=supabase`, point users back to the Vercel URL, and copy any report_events / assignments created on Appwrite back to Supabase (the A5 script run in reverse for config collections). Cached CRM data needs no copy: the next sync refreshes it.
- Decommissioning Supabase/Vercel is Jamie's call, later.

---

## 5. Completeness checklist

Every item found in the current code, with where it is handled in this plan.

**Tables (11 + 1 view)** — `grep "create table\|create view" supabase/migrations`:
- [x] organizations — §1.4, §2.3
- [x] org_users — §1.4, §2.3
- [x] super_admins — §1.4, §2.3
- [x] connections — §1.4, §2.3 (no client permissions)
- [x] report_assignments — §1.4, §2.3 (`active_key` replaces the partial unique index)
- [x] report_events — §1.4, §2.3, §2.5
- [x] sync_runs — §1.4, §2.3
- [x] deals — §1.4, §2.3
- [x] invoices — §1.4, §2.3
- [x] purchase_orders — §1.4, §2.3
- [x] work_orders — §1.4, §2.3
- [x] view admin_org_overview — §1.4, §2.6
- [x] `deal_events` (named in the prompt) — does not exist; nothing to migrate (§1.4)

**Indexes (12)**: deals_org_won, invoices_org_due, invoices_org_date, purchase_orders_org_order_date, work_orders_org_order_date, connections_user, sync_runs_org_started, report_assignments_active_uniq, report_assignments_org_active, report_events_org_created, report_events_report_created, report_events_created — [x] all mapped in §2.3.

**Constraints/triggers**: connections_token_or_source, report_assignments_revoked_pair, report_events action check, FKs org_users/report_assignments → organizations, report_events immutability triggers — [x] §2.3, §2.5.

**Pages (7)**: `/`, `/reports/[report]`, `/admin`, `/admin/orgs/[orgId]`, `/admin/reports`, `/admin/activity`, forbidden — [x] §1.2 (move unchanged to Sites; data via repository).

**API routes (10 handlers)**: auth login GET, callback GET, logout GET, switch-org POST, reports GET, sync GET, sync POST, admin activity GET, admin assign POST, admin report op POST — [x] §1.2; sync GET → `re-sync-nightly` function, sync POST → `re-sync-org` async execution (§2.2).

**Env vars (11 + script vars)**: APP_URL, SESSION_SECRET, TOKEN_ENCRYPTION_KEY, CRON_SECRET, ID4_ISSUER, ID4_CLIENT_ID, ID4_CLIENT_SECRET, ID4_SCOPES, CRM_API_BASE, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY; scripts: CRM_ACCESS_TOKEN — [x] §1.5. New for Appwrite (set in A1): `APPWRITE_ENDPOINT`, `APPWRITE_PROJECT_ID`, `APPWRITE_API_KEY` (secret), `APPWRITE_DATABASE_ID`, `STORE`, function IDs `APPWRITE_FN_SYNC_ORG`. `CRON_SECRET` stays only while the Vercel cron runs. `SUPABASE_*` stay until decommissioning (needed by the A5 migration script and rollback).

**Scheduled jobs (1)**: Vercel cron `17 9 * * *` → `/api/sync` — [x] §1.6, §2.2.

**Flows**: sync (§1.7 → §2.2), auth + org switch (§1.8, unchanged), sessions (cookie JWT, unchanged), Super Admin and report access checks (unchanged, data via repository).

How this checklist was produced (re-runnable):
```
grep -n "create table\|create view\|create .*index\|create trigger\|constraint" supabase/migrations/*.sql
grep -rn "export async function \(GET\|POST\|PUT\|PATCH\|DELETE\)" src/app
find src/app -name page.tsx -o -name forbidden.tsx
grep -rn "process.env\.\|req(\"" src
grep -rn "db()\|forOrg(" src --include=*.ts
cat vercel.json
```
