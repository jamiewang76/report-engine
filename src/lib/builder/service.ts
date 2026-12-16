import { dateInTimeZone } from "@/lib/reports/format";
import type { Session } from "@/lib/auth/session";
import type { EventAction } from "@/lib/access/store";
import type { Store, TemplateRow, TemplateVisibility } from "@/lib/store/types";
import { canEdit } from "./access";
import { COMBINABLE, COMING_SOON, DATASETS, CAPABILITIES, aggregatesFor, canGroup, canPivot, catalogFor, combinedCatalogFor, datasetsLabel, datasetsOf, DOCUMENT_NAME, type CombinedField, type CustomField, type DatasetId, type Field } from "./catalog";
import { runTemplate, type EngineResult } from "./engine";
import { loadTemplateData, type LoadedData } from "./load";
import { resolveFilters, SCHEMA_VERSION, validateTemplate, type TemplateDefinition } from "./template";
import { builderFileName, builderWorkbook } from "./excel";
import { isStarterId, STARTERS, starterRow } from "./starters";
import { isMsId, msForCompany, msVisible } from "./msReports";
import { fieldMap } from "./catalog";

/**
 * Report Builder service: everything the /api/builder routes do, as plain functions over an injected store, so the
 * permission rules are tested without HTTP. Every call:
 *   1. signed in (401)            2. builder available on this deployment (404: needs STORE=postgres)
 *   3. template visible to the user in the session's org (404), and for edits/deletes created by them (403)
 *   4. org scoping: the org always comes from the session, never from the request.
 * Every customer org may use the builder (decision 2026-12-14: no per-org assignment).
 */

export const BUILDER_REPORT_ID = "report-builder";
const DEFAULT_TIME_ZONE = "America/Los_Angeles";
const RESULT_TTL_MS = 5 * 60_000;

export type Reply<T = unknown> = { status: number; body: T };
export type Deps = {
  store: Store;
  now?: () => Date;
  /** Injected for tests; defaults to the real cache loader. */
  load?: (store: Store, orgId: string, def: TemplateDefinition, fields: ReturnType<typeof catalogFor>, filters: Parameters<typeof loadTemplateData>[4], asOf: string) => Promise<LoadedData>;
  /** Org's Job custom fields (B0); none until then. */
  customFields?: (orgId: string) => Promise<CustomField[]>;
};

/**
 * The company's Job custom fields (B0): from `deps.customFields` when given (tests), else the list the sync keeps in
 * job_custom_fields (Appwrite store). None on the Supabase store; an unreadable list never blocks a report.
 */
export async function customFieldsFor(d: Deps, orgId: string): Promise<CustomField[]> {
  if (d.customFields) return d.customFields(orgId);
  if (d.store.kind !== "postgres") return [];
  try {
    const rows = await d.store.cache(orgId).selectAll<{ id: string; label: string; type: CustomField["type"] }>("job_custom_fields", "id, label, type");
    return rows.map((r) => ({ key: r.id, label: r.label, type: r.type }));
  } catch (e) {
    console.error("[builder] job custom fields", orgId, e);
    return [];
  }
}

const err = (status: number, error: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error, ...extra } });
const now = (d: Deps) => (d.now ? d.now() : new Date());

function gate(d: Deps, s: Session | null): Reply | null {
  if (!s) return err(401, "Not signed in");
  if (d.store.kind !== "postgres") return err(404, "The Report Builder isn't available here yet.");
  return null;
}

async function log(d: Deps, s: Session, action: EventAction, t: { id: string; name: string } | null, params: Record<string, unknown>, rowCount: number | null = null) {
  await d.store.insertEvent({
    orgId: s.orgId, userId: s.userId, userEmail: s.email, reportId: BUILDER_REPORT_ID, action,
    params: { ...(t ? { templateId: t.id, templateName: t.name } : {}), schemaVersion: SCHEMA_VERSION, ...params }, rowCount,
  });
}

/** What the list and detail endpoints return (the creator's id stays server-side; `mine` says whether it's yours). */
function publicTemplate(t: TemplateRow, s: Session) {
  return {
    id: t.id, name: t.name, description: t.description, visibility: t.visibility, definition: t.definition,
    system: t.created_by === "system", createdBy: t.created_by_name ?? "A colleague", mine: t.created_by === s.userId, canEdit: canEdit(t, { orgId: s.orgId, userId: s.userId }),
    createdAt: t.created_at, updatedAt: t.updated_at, lastRunAt: t.last_run_at, runCount: t.run_count,
  };
}

// ---------- input ----------

type TemplateInput = { name?: unknown; description?: unknown; visibility?: unknown; definition?: unknown };

async function checkInput(d: Deps, s: Session, input: TemplateInput, partial: boolean): Promise<
  { ok: true; value: { name?: string; description?: string; visibility?: TemplateVisibility; definition?: TemplateDefinition } } | { ok: false; reply: Reply }
> {
  const errors: string[] = [];
  const out: { name?: string; description?: string; visibility?: TemplateVisibility; definition?: TemplateDefinition } = {};
  if (input.name !== undefined || !partial) {
    const n = typeof input.name === "string" ? input.name.trim() : "";
    if (!n || n.length > 120) errors.push("Name: required, up to 120 characters"); else out.name = n;
  }
  if (input.description !== undefined) {
    if (typeof input.description !== "string" || input.description.length > 2000) errors.push("Description: up to 2,000 characters");
    else out.description = input.description.trim();
  }
  if (input.visibility !== undefined) {
    if (input.visibility !== "org" && input.visibility !== "private") errors.push('Visibility: "org" (shared with my company) or "private" (only me)');
    else out.visibility = input.visibility;
  }
  if (input.definition !== undefined || !partial) {
    const v = validateTemplate(input.definition, await customFieldsFor(d, s.orgId));
    if (!v.ok) errors.push(...v.errors); else out.definition = v.value;
  }
  return errors.length ? { ok: false, reply: { status: 400, body: { error: "The report has problems", errors } } } : { ok: true, value: out };
}

// ---------- catalog ----------

export async function getCatalog(d: Deps, s: Session | null): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const custom = await customFieldsFor(d, s!.orgId);
  const pub = (f: Field) => {
    const c = f as CombinedField;
    return {
      id: f.id, label: f.label, type: f.type, description: f.description ?? null, link: f.link ?? null, hidden: !!f.hidden,
      filterable: CAPABILITIES[f.type].filterable, groupable: canGroup(f), pivotable: canPivot(f), aggregates: aggregatesFor(f),
      // several documents: fields only some have (columns only), and each document's own field id (to carry choices over)
      ...(c.perDataset ? { partial: c.partial, onlyOn: c.partial ? Object.keys(c.perDataset).map((d) => DOCUMENT_NAME[d as DatasetId] + "s") : undefined,
        from: Object.fromEntries(Object.entries(c.perDataset).map(([d, x]) => [d, x!.id])) } : {}),
    };
  };
  const datasets = Object.values(DATASETS).map((ds) => ({ id: ds.id, label: ds.label, available: ds.synced, fields: catalogFor(ds.id, custom).map(pub) }));
  // Every combination of 2+ documents of one group (Bids/Quotes/Change Orders: 4; POs/WOs: 1).
  const combos = COMBINABLE.flatMap((g) => {
    const subsets: DatasetId[][] = [];
    for (let mask = 1; mask < 1 << g.length; mask++) { const s = g.filter((_, i) => mask & (1 << i)); if (s.length > 1) subsets.push(s); }
    return subsets.map((s) => ({ datasets: s, label: datasetsLabel(s), available: s.every((d) => DATASETS[d].synced), fields: combinedCatalogFor(s, custom).map(pub) }));
  });
  return { status: 200, body: { datasets, combos, groups: COMBINABLE, comingSoon: COMING_SOON } };
}

// ---------- templates ----------

/** Starters and MeasureSquare reports: read-only, made by MeasureSquare, never counted as a company's own. */
const isSystemId = (id: string) => isStarterId(id) || isMsId(id);

/** A template the user can see: a starter (every org), a MeasureSquare report given to the company, or a stored one shared with them / their own. */
async function visible(d: Deps, s: Session, id: string): Promise<TemplateRow | null> {
  if (isStarterId(id)) return starterRow(id, s.orgId);
  if (isMsId(id)) return msVisible(d.store, s, id);
  return d.store.templates.getVisible(s.orgId, s.userId, id);
}

/** The MeasureSquare reports this company's users see (homepage "Ready-made reports"). */
export async function listMsReports(d: Deps, s: Session) {
  return (await msForCompany(d.store, s.orgId)).map((t) => publicTemplate(t, s));
}

/** The starter reports every org sees (read-only). */
export const listStarters = (s: Session) => STARTERS.map((x) => publicTemplate(starterRow(x.id, s.orgId)!, s));

export async function listTemplates(d: Deps, s: Session | null): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const rows = await d.store.templates.listVisible(s!.orgId, s!.userId);
  return { status: 200, body: { templates: rows.map((t) => publicTemplate(t, s!)), starters: listStarters(s!), measureSquare: await listMsReports(d, s!) } };
}

export async function getTemplate(d: Deps, s: Session | null, id: string): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const t = await visible(d, s!, id);
  return t ? { status: 200, body: { template: publicTemplate(t, s!) } } : err(404, "Report not found");
}

export async function createTemplate(d: Deps, s: Session | null, input: TemplateInput): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const c = await checkInput(d, s!, input, false);
  if (!c.ok) return c.reply;
  const t = await d.store.templates.create(s!.orgId, {
    created_by: s!.userId, created_by_name: s!.name, name: c.value.name!, description: c.value.description ?? "",
    visibility: c.value.visibility ?? "org", definition: c.value.definition as unknown as Record<string, unknown>, schema_version: SCHEMA_VERSION,
  });
  await log(d, s!, "template_create", t, { visibility: t.visibility, dataset: c.value.definition!.dataset });
  return { status: 201, body: { template: publicTemplate(t, s!) } };
}

/** 404 when the user can't see it; 403 when they can see it but didn't create it. */
async function editable(d: Deps, s: Session, id: string): Promise<{ t: TemplateRow } | { reply: Reply }> {
  const t = await visible(d, s, id);
  if (!t) return { reply: err(404, "Report not found") };
  if (isSystemId(id)) return { reply: err(403, "Standard reports can't be changed. Save your own copy to change it.") };
  if (!canEdit(t, { orgId: s.orgId, userId: s.userId })) return { reply: err(403, "Only the person who created this report can change or delete it. You can duplicate it instead.") };
  return { t };
}

export async function updateTemplate(d: Deps, s: Session | null, id: string, input: TemplateInput): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const e = await editable(d, s!, id);
  if ("reply" in e) return e.reply;
  const c = await checkInput(d, s!, input, true);
  if (!c.ok) return c.reply;
  const t = await d.store.templates.update(s!.orgId, s!.userId, id, {
    ...c.value, definition: c.value.definition as unknown as Record<string, unknown> | undefined,
    ...(c.value.definition ? { schema_version: SCHEMA_VERSION } : {}),
  });
  if (!t) return err(404, "Report not found");
  await log(d, s!, "template_update", t, { changed: Object.keys(c.value) });
  return { status: 200, body: { template: publicTemplate(t, s!) } };
}

export async function deleteTemplate(d: Deps, s: Session | null, id: string): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const e = await editable(d, s!, id);
  if ("reply" in e) return e.reply;
  if (!(await d.store.templates.softDelete(s!.orgId, s!.userId, id))) return err(404, "Report not found");
  await log(d, s!, "template_delete", e.t, {});
  return { status: 200, body: { deleted: true } };
}

/** Copy a template the user can see (shared or their own) as their own, shared with the company by default. */
export async function duplicateTemplate(d: Deps, s: Session | null, id: string, input: { name?: unknown } = {}): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const src = await visible(d, s!, id);
  if (!src) return err(404, "Report not found");
  return createTemplate(d, s, {
    name: input.name ?? (isSystemId(id) ? src.name : `Copy of ${src.name}`).slice(0, 120), description: src.description, visibility: src.visibility, definition: src.definition,
  });
}

// ---------- running ----------

type RunCache = Map<string, { at: number; value: RunOutput }>;
const runCache: RunCache = new Map();
export const _clearRunCache = () => runCache.clear();

export type RunOutput = {
  result: EngineResult;
  header: { title: string; description: string; company: string; reporter: string; reportDate: string; dataAsOf: string | null; timeZone: string };
  ms: number;
};

async function execute(d: Deps, s: Session, def: TemplateDefinition, params: Record<string, unknown>, meta: { title: string; description: string; cacheKey?: string }): Promise<Reply<RunOutput | { error: string; errors?: string[] }>> {
  const custom = await customFieldsFor(d, s.orgId);
  const v = validateTemplate(def, custom); // saved definitions are re-checked: fields can disappear (e.g. a custom field)
  if (!v.ok) return { status: 400, body: { error: "The report has problems", errors: v.errors } };
  const filters = resolveFilters(v.value, v.fields, params);
  if (!filters.ok) return { status: 400, body: { error: "Check the values you entered", errors: filters.errors } };
  const notYet = datasetsOf(v.value).find((x) => !DATASETS[x].synced);
  if (notYet) return { status: 409, body: { error: `${DATASETS[notYet].label} aren't available yet.` } };

  const at = now(d);
  const timeZone = s.timeZone ?? DEFAULT_TIME_ZONE;
  const asOf = dateInTimeZone(at, timeZone);
  const dataAsOf = await d.store.syncRuns.lastOkFinishedAt(s.orgId);
  if (!dataAsOf) return { status: 409, body: { error: "Your data is still being prepared. Click Sync CRM data on the home page, then try again in a few minutes." } };

  const key = meta.cacheKey ? JSON.stringify([s.orgId, meta.cacheKey, params, dataAsOf, asOf]) : null;
  const hit = key ? runCache.get(key) : undefined;
  if (hit && at.getTime() - hit.at < RESULT_TTL_MS) return { status: 200, body: hit.value };

  const t0 = performance.now();
  const data = await (d.load ?? loadTemplateData)(d.store, s.orgId, v.value, v.fields, filters.filters, asOf);
  const result = runTemplate({ def: v.value, fields: v.fields, orgId: s.orgId, rows: data.rows, jobs: data.jobs, asOf, timeZone, params });
  const [org, reporter] = await Promise.all([
    d.store.orgs.get(s.orgId).catch(() => null),
    s.name ? Promise.resolve(s.name) : d.store.orgs.userName(s.orgId, s.userId).catch(() => null),
  ]);
  const value: RunOutput = {
    result,
    header: { title: meta.title, description: meta.description, company: org?.name ?? s.orgName ?? s.orgId, reporter: reporter ?? s.email ?? "Unknown user", reportDate: asOf, dataAsOf, timeZone },
    ms: Math.round(performance.now() - t0),
  };
  if (key) {
    if (runCache.size > 100) runCache.delete(runCache.keys().next().value!);
    runCache.set(key, { at: at.getTime(), value });
  }
  return { status: 200, body: value };
}

const paramsOf = (p: unknown): Record<string, unknown> => (p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {});
/** The JSON response carries the preview rows only; the full rows are for exports. */
const slim = (o: RunOutput) => (o.result.status === "ok" ? { ...o, result: { ...o.result, rows: undefined } } : o);

export async function runSaved(d: Deps, s: Session | null, id: string, params: unknown): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const t = await visible(d, s!, id);
  if (!t) return err(404, "Report not found");
  const p = paramsOf(params);
  const r = await execute(d, s!, t.definition as unknown as TemplateDefinition, p, { title: t.name, description: t.description, cacheKey: `${t.id}@${t.updated_at}` });
  if (r.status !== 200) return r;
  const out = r.body as RunOutput;
  if (!isSystemId(t.id)) await d.store.templates.recordRun(s!.orgId, t.id);
  await log(d, s!, "builder_run", t, { params: p, ms: out.ms, status: out.result.status }, out.result.rowCount);
  return { status: 200, body: slim(out) };
}

/** Run an unsaved definition (the builder's live preview). Not logged; not cached. */
export async function preview(d: Deps, s: Session | null, definition: unknown, params: unknown): Promise<Reply> {
  const g = gate(d, s); if (g) return g;
  const r = await execute(d, s!, definition as TemplateDefinition, paramsOf(params), { title: "Preview", description: "" });
  return r.status === 200 ? { status: 200, body: slim(r.body as RunOutput) } : r;
}

// ---------- CSV export (Excel export: B5) ----------

/** Text that a spreadsheet could run as a formula is prefixed with ' (CSV injection). */
export function csvCell(v: unknown): string {
  if (v == null) return "";
  let s = Array.isArray(v) ? v.join("; ") : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

type Source = { id: string; name: string; description: string; definition: unknown; cacheKey?: string };
type FileReply = Reply<Buffer | string | { error: string }> & { filename?: string };

async function renderCsv(d: Deps, s: Session, t: Source, p: Record<string, unknown>): Promise<FileReply> {
  const r = await execute(d, s, t.definition as TemplateDefinition, p, { title: t.name, description: t.description, cacheKey: t.cacheKey });
  if (r.status !== 200) return r as Reply<{ error: string }>;
  const out = r.body as RunOutput;
  if (out.result.status !== "ok") return err(409, out.result.message) as Reply<{ error: string }>;
  const cols = out.result.columns;
  const lines = [cols.map((c) => csvCell(c.label)).join(","), ...out.result.rows.map((row) => cols.map((c) => csvCell(row[c.ref])).join(","))];
  await log(d, s, "builder_export_csv", t, { params: p }, out.result.rows.length);
  return { status: 200, body: "﻿" + lines.join("\r\n") + "\r\n", filename: builderFileName(t.name, out.header.company, out.header.reportDate, "csv") };
}

/** Excel per the standard (header block with the report's title, typed values, SUBTOTAL totals, hyperlinks, Notes). */
async function renderXlsx(d: Deps, s: Session, t: Source, p: Record<string, unknown>): Promise<FileReply> {
  const r = await execute(d, s, t.definition as TemplateDefinition, p, { title: t.name, description: t.description, cacheKey: t.cacheKey });
  if (r.status !== 200) return r as Reply<{ error: string }>;
  const out = r.body as RunOutput;
  if (out.result.status !== "ok") return err(409, out.result.message) as Reply<{ error: string }>;
  const v = validateTemplate(t.definition, await customFieldsFor(d, s.orgId)); // defaults filled in (starters and older saves may omit empty lists)
  if (!v.ok) return err(400, "The report has problems") as Reply<{ error: string }>;
  const buf = await builderWorkbook({ header: out.header, result: out.result, def: v.value, fields: fieldMap(v.fields), rowNoun: datasetsLabel(datasetsOf(v.value)).toLowerCase() });
  await log(d, s, "builder_export_xlsx", t, { params: p }, out.result.rowCount);
  return { status: 200, body: buf, filename: builderFileName(t.name, out.header.company, out.header.reportDate, "xlsx") };
}

async function exportSaved(d: Deps, s: Session | null, id: string, params: unknown, render: typeof renderCsv): Promise<FileReply> {
  const g = gate(d, s); if (g) return g as Reply<{ error: string }>;
  const t = await visible(d, s!, id);
  if (!t) return err(404, "Report not found") as Reply<{ error: string }>;
  return render(d, s!, { id: t.id, name: t.name, description: t.description, definition: t.definition, cacheKey: `${t.id}@${t.updated_at}` }, paramsOf(params));
}

/** CSV of the matching records, named after the report. */
export const exportCsv = (d: Deps, s: Session | null, id: string, params: unknown) => exportSaved(d, s, id, params, renderCsv);
export const exportXlsx = (d: Deps, s: Session | null, id: string, params: unknown) => exportSaved(d, s, id, params, renderXlsx);

/** Download what the builder shows before (or without) saving: same files, titled with the name typed in the builder. */
export async function exportUnsaved(d: Deps, s: Session | null, input: { name?: unknown; description?: unknown; definition?: unknown; params?: unknown }, format: "xlsx" | "csv"): Promise<FileReply> {
  const g = gate(d, s); if (g) return g as Reply<{ error: string }>;
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 120) : "Report";
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 2000) : "";
  return (format === "csv" ? renderCsv : renderXlsx)(d, s!, { id: "unsaved", name, description, definition: input.definition }, paramsOf(input.params));
}
