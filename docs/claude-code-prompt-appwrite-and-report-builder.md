# Claude Code Prompt: Appwrite Migration + Report Builder MVP

Paste everything below the line into Claude Code, from the report-engine repo.

---

We're doing two projects in order: (A) migrate report-engine from Vercel + Supabase to **Appwrite Cloud**, then (B) build the **Report Builder MVP** so each customer company can define its own reports (rows, columns, grouping, pivot, totals, calculated columns, charts), save them as templates, and re-run them anytime.

Read CLAUDE.md and docs/report-standard.md first. All existing rules still apply:
- Standard CRM API only, with the customer's own id4 token. Never use OData (it has no tenant isolation yet).
- Every read and write is scoped to one org_id, enforced server-side.
- CRM tokens and server API keys never reach the browser.
- Reports follow docs/report-standard.md unless a report's spec overrides it.

## How to work

- Do the steps **strictly in order**. Each step has an **acceptance check**. Run it, show me the evidence (command output, test results, screenshots, counts), and only move on when it passes. If a check fails, fix it before continuing. If you can't fix it, stop and tell me.
- Steps marked **⏸ JAMIE** need me to do something (console setup, secrets, URLs, approvals). Stop there, tell me exactly what to do, and wait.
- Commit after each step that passes, with a clear message (e.g. "A3: Appwrite repository + tests"). Keep a running log in `docs/progress.md`: step, date, result, notes.
- Never delete the Supabase project, the Vercel project or any production data. Decommissioning is my call, later.
- Never put real customer data in fixtures, tests, logs or commits.

---

# PART A: Migrate to Appwrite Cloud

## A0. Inventory and migration plan
Write `docs/appwrite-migration.md` covering:
- Current architecture: routes, server modules, every Supabase table (columns, indexes, RLS/trigger behavior), env vars, Vercel cron, sync flow, auth flow, session handling.
- The Appwrite mapping for each piece:
  - Next.js app → **Appwrite Sites** (SSR)
  - Vercel cron + "Refresh now" → **Appwrite Functions** (scheduled + on-demand)
  - Supabase tables → **Appwrite Databases** collections
  - RLS → document security with one **Appwrite team per org** (team id derived from the org id), as a second wall. The server still filters by org_id on every query.
  - The Postgres insert-only trigger on report_events → collection permissions with no update/delete for anyone, plus no update/delete code paths, plus a test (see A2).
- Appwrite Cloud limits that affect us, from current Appwrite docs:
  - Function execution timeout and memory
  - Max documents per list request, query limits
  - Attribute/document size limits (for the `raw` JSON we store)
  - Document ID rules (max 36 chars; allowed characters)
  - Rate limits
  - Sites support for our Next.js version
  For each, say how we handle it.
- Risks and the rollback plan (Vercel + Supabase stay live until I cut over).

**Acceptance:** the doc exists and covers every table, route, env var and scheduled job in the current code (include a checklist proving nothing is missed).

## A1. ⏸ JAMIE: Appwrite Cloud setup
Give me a precise checklist to do in the Appwrite Cloud console:
- Create the project and a Database
- Create a server API key with only the scopes we need (list them)
- Create the Site (connected to the GitHub repo) and the Functions
- Domains
- Where to put each env var
Wait for me to confirm it's done and that the env vars are set (I'll set the secrets myself; never ask me to paste them into chat).

**Acceptance:** a connectivity script (`npm run appwrite:check`) lists the database and collections (empty is fine) using the server key.

## A2. Data layer abstraction (still on Supabase)
- Introduce a repository interface (e.g. `src/lib/store/`) for every data operation the app does: orgs, users, super admins, connections, assignments, report events, sync runs, and each cached CRM dataset.
- Move all Supabase calls behind a Supabase implementation of that interface. No behavior change.
- The repository must require an orgId for all customer-data operations; there's no method that reads customer data without one.
- The report_events repository exposes **insert and read only** (no update/delete methods). Add a test that asserts this.

**Acceptance:** all existing tests pass; typecheck and build pass; the app works unchanged on Vercel (deploy a preview and run A/R Aging + Financial Summary for my test org: same totals as before).

## A3. Appwrite schema
Create an idempotent setup script (`npm run appwrite:setup`) that creates or updates all collections, attributes and indexes in code. No manual console clicking.
- One collection per current table: organizations, org_users, super_admins, connections, report_assignments, report_events, sync_runs, deals, invoices, purchase_orders, work_orders, deal_events, plus any others in the code.
- Document IDs: deterministic and valid. Use a short hash of `${orgId}:${crmId}`, with orgId and crmId stored as attributes and a unique index on (org_id, crm_id).
- Indexes on org_id plus the main date fields used by reports and filters (e.g. invoice date, due date, order date, won date, created date, last updated).
- `raw` CRM JSON stored as a string attribute sized for our largest records (check real sizes from my test org). Keep the typed columns reports filter on as real attributes.
- Permissions:
  - Customer-data collections: document security ON, read permission for team:{orgId} only. No client write permissions.
  - connections, super_admins: no client permissions at all.
  - report_events: create only via server; no update/delete permissions for anyone.
- Create teams for existing orgs as part of setup; create a team automatically when a new org signs in.

**Acceptance:** running setup twice makes no changes the second time (idempotent); a schema diff report shows every Supabase table/column/index has an Appwrite equivalent.

## A4. Appwrite repository implementation
- Implement the repository interface for Appwrite, including pagination over large result sets (cursor-based) and batched writes for sync.
- Switch implementations by env var (`STORE=supabase|appwrite`).
- Run the **same test suite** against both implementations (Appwrite tests use a separate test database or prefixed collections).

**Acceptance:** all repository tests pass on both; tenant-isolation tests pass on Appwrite:
- org A can never read org B's documents through any repository method
- a missing orgId throws
- report_events can't be updated or deleted

## A5. Migrate config data; resync CRM data
- Write `npm run migrate:supabase-to-appwrite` to copy organizations, org_users, super_admins, report_assignments (with configs), report_events (full history, preserving timestamps), sync_runs (last 90 days), and connections (encrypted refresh tokens copied as-is; the encryption key is unchanged).
- Do NOT copy cached CRM data (deals, invoices, POs, WOs, deal_events). Resync it from the CRM into Appwrite instead.
- The script is idempotent and prints per-collection counts: source vs destination.

**Acceptance:** counts match for every config collection; a spot-check of 5 assignments and 10 activity events matches field-for-field; a full sync for my test org completes on Appwrite and the record counts per dataset match Supabase's within the sync window.

## A6. Sync on Appwrite Functions
- Scheduled function: nightly sync for orgs with at least one active assignment (same rule as today). Process orgs one at a time and in batches, so each execution stays within the function timeout; resume from a saved cursor if a run is cut off.
- On-demand function: "Refresh now" (keep the 1-per-15-minutes limit per org), triggered asynchronously; the UI shows "Refreshing…" and then the new "Data as of" time.
- A per-org lock so two syncs never run at once for the same org.

**Acceptance:** the nightly run completes for all assigned orgs (show the sync_runs entries); a forced timeout mid-run resumes correctly on the next execution; "Refresh now" updates "Data as of" for my test org.

## A7. Fix unrecognized statuses (Financial Summary)
The activity log shows statuses Monthly Financial Summary doesn't recognize, which may be understating M&P's numbers:
- invoices: "Billed" (1), "Partial Paid" (18)
- POs: "Paid" (3), "Viewed" (2)
- WOs: "Sent" (6), "Viewed" (3)
- Map them:
  - Invoices "Billed" and "Partial Paid" → counted (approved and later)
  - POs "Paid" and "Viewed" → committed
  - WOs "Sent" and "Viewed" → committed
- Then build a shared status-mapping module used by every report, which logs any unknown status it sees.
- Show me the before/after totals for my test org for the affected months.

**Acceptance:** zero unrecognized statuses in a fresh run for my test org; before/after comparison shown; tests updated.

## A8. Deploy on Appwrite Sites and run in parallel
- Deploy the app to Appwrite Sites with STORE=appwrite.
- ⏸ JAMIE: tell me the Appwrite site URL so I can add `<appwrite-url>/api/auth/callback` as a redirect URI on the id4 "report-engine" app. Wait for me.
- Then verify on the Appwrite deployment:
  - sign-in
  - org switcher
  - empty state for an org with no reports
  - A/R Aging and Monthly Financial Summary totals identical to the Vercel deployment for my test org (same as-of date)
  - Excel exports open and match
  - the admin console (orgs, assignments, settings, activity log with CSV export)
  - activity events written for views/exports
  - super admin detection
  - org B can't see org A's report (403)

**Acceptance:** a side-by-side comparison table (Vercel vs Appwrite) for every check above, all passing.

## A9. ⏸ JAMIE: Cutover
Give me a cutover checklist:
- Point users to the new URL / move the domain
- Disable the Vercel cron
- Set Supabase read-only (don't delete)
- Monitor for 7 days
Wait for my go-ahead before any of it. After cutover, update CLAUDE.md and docs to reflect Appwrite as the platform.

**Acceptance:** I confirm the cutover; production runs on Appwrite; the first nightly sync after cutover succeeds.

---

# PART B: Report Builder MVP

## MVP spec

### Who and access
- The builder is a catalog entry (`report-builder`) that Super Admins assign to an org, like any report. Orgs without it don't see the builder.
- In an org with the builder assigned, **any signed-in user** can create, edit, duplicate and delete templates and run them.
- Templates have a visibility setting:
  - **Shared with my company** (default): everyone in the org can see and run it
  - **Only me**
  Only the creator can edit or delete their own template; others can duplicate a shared one.
- Every run is scoped server-side to the user's current org. Super Admins can see each org's template definitions (not their data) in the admin console for support.

### Datasets (MVP)
Each dataset has a **field catalog**: field id, label, type (text, number, money, percent, date, boolean, tag list), which CRM field it comes from, and whether it's filterable, groupable, pivotable and aggregatable. Only catalog fields can be used (whitelist).

| Dataset | Rows | Key fields |
|---|---|---|
| Jobs | One per job | Job #, name, customer/GC, pipeline, stage, owner, estimator, created, bid due, closing date, expected win date, won date, lost date, closed (Y/N), closed date, amount, contract total incl. COs, est. material/labor/other cost, win probability, tags, **org custom fields (discovered per org)** |
| Invoices | One per invoice | Invoice #, date, due date, status, deposit (Y/N), pre-tax, tax, total, paid, credits, open balance, retainage, retainage due date, days past due, terms |
| Purchase Orders | One per PO | PO #, vendor, vendor ref #, category, status, order date, ship date, pre-tax, total |
| Work Orders | One per WO | WO #, subcontractor/installer, type, status, order date, start, end, pre-tax, total |
| Bids | One per bid | Bid #, title, status, owner, estimate date, expired date, pre-tax, total, profit, margin %, material, labor |
| Quotes | One per quote | Quote #, title, status, owner, estimate date, expired date, pre-tax, total |
| Change Orders | One per CO | CO #, title, status, date, pre-tax, total |

**Job fields on other records:** every non-Job dataset can add any Job field (e.g. an invoice's job pipeline, owner, estimator, customer, tags, custom fields) through the record's job link. Records with no linked job show blanks.

**Not in the MVP** (not available from the CRM API): bills, expenses, payment records by date, inventory/stock levels. The builder's dataset picker shows them as "Coming soon" with a one-line reason, so customers know they're planned.

### Building a report (UI steps, with a live preview throughout)
1. **Dataset**: pick one.
2. **Columns**: add, remove, reorder, rename the label, set the format (money / number / percent / date / text).
3. **Filters**: field + operator by type:
   - text: is / is not / is any of / contains / is empty
   - number/money: = ≠ > ≥ < ≤ between / is empty
   - date: on / before / after / between / is empty, plus relative presets (Today, This week, This month, Last month, This quarter, Last quarter, Year to date, Last year, Last N days, Next N days)
   - boolean
   - tags: has any of / has all of
   Filters combine with AND in the MVP. Any filter can be marked **"Ask when running"** (a runtime prompt, e.g. date range).
4. **Rows (grouping)**: up to 2 levels. Date fields can group by day / week / month / quarter / year.
5. **Columns (pivot, optional)**: one field across the top. Dates bucket by month / quarter / year; text fields are allowed if they have ≤ 24 distinct values (otherwise show a message). Row and column totals.
6. **Values (aggregates)**: sum, count, count distinct, average, min, max, on any aggregatable field, plus **conditional** sum/count ("count of bids where Status is any of [Open, Sent]"). See Customer requests: Simeone Floors.
7. **Calculated columns**:
   - **Row formulas** over numeric fields: + − × ÷, parentheses, numeric constants, e.g. `Total − Paid`
   - **Summary formulas** over aggregates, e.g. `SUM(Profit) / SUM(Pre-tax)` as a percent, so margin % totals correctly at every group level
   A safe expression parser (no eval). Division by zero shows "–".
8. **Sort**: by any column or aggregate; optional "Top N" rows.
9. **Chart (optional)**: bar or line from the grouped/pivoted result (x = first grouping level or the pivot field, y = one or two values). Shown above the table; included in Excel as a chart if exceljs supports it, otherwise as the chart's data table plus a note.
10. **Links**: record number columns (Job #, Invoice #, PO #, WO #, Bid #, Quote #, CO #) link to the record in MeasureSquare CRM in a new tab. Job URL: `https://crm.measuresquare.com/crm/sales/deals/{dealId}`. ⏸ JAMIE: ask me for one sample URL of each other record type and use those patterns.
11. **Save as template** (no separate step; Jamie, 2026-12-14): the title sits at the top of the builder and names itself from the choices: "{Record} Report" plus the date filter, e.g. "Job Report", "Job Report This Year" (a new report opens on step 1 with Jobs selected, so it starts as "Job Report"). The user can type over it at any time; once typed, it stays. Description (optional, used in the header and Excel) and visibility sit under the title. **Save report** sits next to **Update preview**; saving also builds the report. **Excel** and **CSV** buttons sit there too and download what the builder shows, saved or not, titled with the current title. Also: Duplicate, Edit, Delete (soft delete; restorable by Super Admin).

### Customer homepage (Jamie, 2026-12-14)
One page after sign-in, for every customer:
- **Data card**: "Last synced {date time}" plus a **Sync CRM data** button (manual sync, 1 per 15 minutes per org) and a note that data also syncs **nightly**. Shown even before any report exists.
- **Reports** (system, read-only): the starter templates (every org) and the built-in reports assigned to the org. Click to open and run. A starter can be saved as the user's own copy.
- **Build a report** button → the builder.
- **My reports**: templates the user created plus ones colleagues shared, with search and last-run time. For each: **Open** (run), **Export** (Excel / CSV), and, for the creator, **Rename**, **Edit** (opens the builder), **Duplicate**, **Delete**. Others' shared reports: Open, Export, Duplicate.
- Every export carries the report's title and header block (Excel per the standard; CSV file named after the report).
- Nightly sync on the Appwrite Site is A6; until then the Vercel cron / manual button keeps data current.
- **Layout** (Jamie, from a reference design, 2026-12-14): page title "Reports" with a subtitle and **+ Build a report** top right; the data card as a slim bar under it; one row with search, a type filter (Jobs / Invoices / Purchase Orders / Work Orders / Summary) and a "who made it" filter (All / Created by me / Shared with me), and a cards / list toggle (remembered per browser; list by default past 15 reports). Two sections: **Ready-made reports** ("Default library": built-in + starters) and **Custom reports** ("Your workspace": the builder reports, in place of "My reports"). Each card: an icon and colour per type with the type also written out (never colour alone), title, two-line description, "Created by MeasureSquare" or "Created by {name} · {date}" with initials (no photos), **Open report →**, and a **⋯** menu with the other actions (downloads, Rename, Edit in builder, Duplicate, Delete) so the cards stay uncluttered. Not taken from the reference: a left icon sidebar, avatars with photos, random icon colours.

### Running a template
- The homepage's "My reports" section lists templates (shared + mine) beside the system reports, with search and the last-run time.
- Running shows the standard report page: header block (title = template name, description, Company, Reporter, Report date, Filters + data as of), runtime prompts ("Ask when running" filters), optional chart, and the grouped/pivoted table with subtotals and grand total. Then Notes: the definition summary (dataset, filters, groupings, formulas) plus data limitations.
- **Excel export** per the standard: Report sheet with the header block + chart/data + table (typed values, SUBTOTAL totals, frozen header, autofilter, hyperlinks on record numbers); Detail sheet with the underlying rows when grouped; Notes sheet.
- Also offer **CSV** of the underlying rows (cheap and useful for customers who pivot in Excel themselves).

### Engine
- Template definition = versioned JSON (`schemaVersion: 1`), validated with zod against the dataset's field catalog. Store definitions in a `report_templates` collection: id, org_id, created_by, name, description, visibility, definition, schema_version, created_at, updated_at, deleted_at, last_run_at, run_count.
- Execution:
  1. Validate.
  2. Push supported filters down to Appwrite queries (always with org_id).
  3. Page through results.
  4. Join job fields from the org's deals (in memory, keyed by deal id).
  5. Apply the remaining filters.
  6. Row formulas.
  7. Group/pivot.
  8. Aggregates and summary formulas.
  9. Sort / Top N.
  10. Build a ReportResult that reuses the existing format/grouping/excel modules.
- Limits:
  - Preview up to 500 detail rows (aggregates always use all matching rows)
  - Max 50,000 source rows per run: above that, show "Narrow your filters"
  - Max 2 grouping levels + 1 pivot; max 30 columns
  - Show the run time
- Cache a run's result for 5 minutes per (template, runtime params, data-as-of) to avoid recomputing on Excel export.

### Logging
Write to report_events: template_create, template_update, template_delete, builder_run, builder_export_xlsx, builder_export_csv. Each includes the template id/name, definition version, runtime params and row count.

### Admin (Super Admin)
- In each org's page: builder assigned (Y/N), # templates, recent template activity, and the ability to open a template's definition (read-only, no data).
- On the Reports page: the report-builder entry and which orgs have it.

### Starter templates
Ship 3 read-only starter templates every org sees on its homepage (as "Reports"), which users can open, export and save as their own copy:
1. Open invoices by company, aged (Invoices; group Company; pivot an "Aging" bucket field: Current, 1–30, 31–60, 61–90, Over 90 days past due)
2. Jobs won by month by owner (Jobs; filter won date this year; group Owner; pivot won month; sum Contract total)
3. Purchase orders by vendor by month (POs; group Vendor; pivot order month; sum Pre-tax)

### Customer requests the MVP must cover
Each request below must be buildable in the builder UI by the customer, without custom code.

**Simeone Floors, Inc.: open bids vs total bids** (added 2026-12-10)
- They want a report showing **open bids / total bids**, which they can filter, group and sort different ways. For example:
  - by owner/estimator, customer/GC, pipeline or month
  - filtered by bid date range, status or tags
  - sorted by count, amount or ratio
- Dataset: **Bids** (plus Job fields through the job link).
- Values: number of open bids, total number of bids, open bid amount, total bid amount, and **open % = open / total** (by count and by amount). The % must total correctly at every group level, so it is a summary formula, not an average of row percents.
- **Engine requirement this adds: conditional aggregates.** Summary formulas need `COUNT IF` / `SUM IF`, e.g. `COUNT(Bid # WHERE Status is any of [open statuses]) / COUNT(Bid #)`. Without them, an "open vs total" ratio can't be expressed in one report.
- Add it to the B2 engine tests (conditional count/sum, the ratio at each group level, divide-by-zero → "–") and to the B4 acceptance list (report 4).
- **Open questions for Simeone:**
  - Which bid statuses count as "open"? E.g. not Won/Lost/Expired, or only Draft/Sent.
  - Is "total bids" all bids in the date range, or only those decided plus open?
  - Do they mean counts, amounts, or both?
  - Which date filters the period: estimate date or created date?
- Requested by: Simeone Floors, Inc. Not assigned anywhere until the builder ships (B7).

### Later (not MVP; keep the design open for these)
OR filter groups, more than 2 grouping levels, multiple datasets in one report (beyond job fields), scheduled email delivery, dashboards, templates shared across orgs/promoted to the catalog, field-level permissions, bills/expenses/payments/inventory datasets, OData-backed sync.

---

## Build steps

## B0. Datasets and sync expansion
- Add sync for Bids, Quotes and Change Orders (list endpoints, paged, incremental where the API supports it). Make sure Jobs include all catalog fields, including custom fields and tags. Add the Appwrite collections + indexes via the setup script.
- Sync these only for orgs with the builder assigned (or a report that needs them).
- Custom fields: discover each org's Job custom fields (name, type) from synced data and store them as a per-org field list, so they appear in the Jobs field catalog.

**Acceptance:** a full sync for my test org; per-dataset counts vs the CRM's own list totals (show both); the custom fields discovered for my test org are listed.

## B1. Field catalogs + template schema
- Field catalog per dataset (static fields + per-org custom fields), including formatting and which operations each field supports.
- Template JSON schema (zod), versioned, with clear validation errors.
- The report_templates collection + repository methods (org-scoped, visibility rules, soft delete).

**Acceptance:** unit tests for schema validation (valid and invalid definitions), visibility rules (shared/private, creator-only edit), and org scoping.

## B2. Query engine
Implement execution as specified (pushdown filters, pagination, job-field join, filters, row formulas, group/pivot, aggregates, summary formulas, sort/Top N, limits, caching) with a safe formula parser.

**Acceptance:** engine tests on synthetic fixtures with hand-calculated results:
- every filter operator and relative date preset (with the org time zone)
- grouping by date buckets
- pivot with row/column/grand totals
- each aggregate
- row and summary formulas, including divide-by-zero and the margin % total being correct at each level
- job-field join, including records with no job
- the 50k row limit message
- org isolation (another org's rows never appear)
- performance: 20,000 synthetic invoices grouped + pivoted in under 3 seconds

## B3. API routes
Routes to list/get/create/update/duplicate/delete templates, run a template (with runtime params), preview an unsaved definition, and export xlsx/csv. Every route checks: signed in → org has report-builder assigned → visibility/ownership rules → org scoping. Logging as specified.

**Acceptance:** route tests for each permission case (no builder assigned → 403; another org's template → 404; editing someone else's template → 403; private template hidden from colleagues), plus logging assertions.

## B4. Builder UI
The step-by-step builder from the spec (Dataset → Columns → Filters → Rows → Pivot → Values → Calculated → Sort → Chart; title, Save report and Excel/CSV in the header, see item 11). Layout (Jamie, from a reference design, kept simpler on purpose): a sticky top bar (← back to Reports, editable title, sharing, description, Reset, Excel, CSV, **Save report**); the steps as one list with an icon, number, summary and chevron each; Columns as a searchable checklist; the preview card with **Preview / Data** tabs (summary vs. the matching records, when a report has both), a **date control** (date field + range, All time … Last year; drives the first date filter and re-runs), total tiles, then the chart, then the table. Not taken: a 3-stage wizard, Save Draft, device-size previews, change-vs-last-period badges (would need period comparisons; later), with the live preview, clear empty states, and validation messages. Keep it simple and consistent with the existing report pages.

**Acceptance:** using my test org, build these three reports in the UI and screenshot each preview:
1. Invoices this year by month (pivot) by customer (rows), sum Total
2. Jobs by pipeline → stage with count and sum Amount, filtered to open jobs
3. Bids by owner with Summary formula margin % = SUM(Profit)/SUM(Pre-tax)
4. (Simeone Floors) Bids by owner → customer: open bids, total bids and open % = COUNT IF(open)/COUNT(all), by count and by amount. Then regroup it by month and re-sort it by open %, without rebuilding the report.
Show that each matches a hand check on a small subset of the data.

## B5. Customer homepage, running templates, exports, links
- Customer homepage (see "Customer homepage"): data card with last synced + Sync CRM data, system Reports, Build a report, My reports with Open / Export / Rename / Edit / Duplicate / Delete
- Starter templates on every org's homepage (moved forward from B6)
- Report page, runtime prompts, standard report page rendering, chart
- Excel per the standard (with hyperlinks + chart or chart data) and CSV
- CRM links (⏸ JAMIE for the sample URLs of other record types)

**Acceptance:** the homepage shows last synced, Sync CRM data, the starters and My reports; rename a report from the homepage; save the 3 reports from B4; run each; export Excel and CSV; open the Excel and confirm the header block, typed values, SUBTOTAL totals, hyperlinks and Notes sheet; confirm the links open the right CRM records.

## B6. Admin views + MeasureSquare reports
(Starters moved to B5.) Add the admin views (builder assignment, template counts, read-only definitions, template activity).
Builder assignment: on for every company (decision 2026-12-14), so the view shows that rather than a per-company switch.

**Added 2026-12-15 (Jamie): MeasureSquare reports.** Super Admins build a report in the Report Builder once and give it to
customers: to **every company** or to **selected companies** (assigned on each company's admin page, like built-in
reports). One copy: an edit reaches every company it's given to. Customers see live ones under Ready-made reports
("Created by MeasureSquare"), run and export them on their own data, and duplicate them to change them; they can never
edit or delete them. Drafts are seen only by Super Admins (preview on their current company). Every change is logged.
Stored in `ms_reports` (db/appwrite/0011_ms_reports.sql); assignments reuse `report_assignments` with `report_id = 'ms-' || id`.

**Acceptance:** the admin views show my test org's templates. A Super Admin builds a MeasureSquare report, publishes it for
selected companies and assigns it to one: only that company sees it, and its run shows only its own data; switched to
every company, all companies see it; customers can't edit it but can duplicate it; an edit reaches every company; a
draft is invisible to customers; deleting it removes it everywhere. (Starter checks are in B5.)

## B7. Full verification + release
Run the full test suite, typecheck and build, then an end-to-end walkthrough on the Appwrite deployment:
- Super Admin assigns report-builder to my test org
- A user builds, saves, runs and exports a template
- A second user in the same org sees the shared template but can't edit it
- A user in another org can't see it
- The activity log shows every step
Write `docs/report-builder.md` (user-facing help: how to build a report, with the field list per dataset) and update CLAUDE.md.

**Acceptance:** every walkthrough check passes (table with evidence). Keep report-builder in **draft**; don't assign it to any customer org. I'll review and roll it out.

---

When everything is done, give me a short summary: what changed, links to the docs, anything you couldn't do, and open questions.
