import { env } from "@/lib/env";
import type { PageResult } from "./types";

type Params = Record<string, string | number | boolean | undefined>;

/** A non-retryable CRM HTTP error (4xx other than 429), with its status for callers that handle some of them. */
export class CrmHttpError extends Error {
  constructor(readonly status: number, path: string, body: string) {
    super(`CRM ${status} ${path}: ${body}`);
    this.name = "CrmHttpError";
  }
}

/**
 * Thin CRM API client. Takes an access token (from the customer's own id4 sign-in),
 * so every call is automatically scoped to that customer's organization by the API.
 * Never use an admin / cross-tenant credential here.
 */
export class CrmClient {
  constructor(private accessToken: string, private base = env.crmApiBase) {}

  /** GET a JSON endpoint. An empty body is an error here (a record was expected); see `paginate` for lists. */
  async get<T>(path: string, params: Params = {}): Promise<T> {
    const body = await this.getOrEmpty<T>(path, params);
    if (body === null) throw new Error(`CRM empty response for ${path}`);
    return body;
  }

  /**
   * GET a JSON endpoint; null when the body is empty (a 204, or a 200 with nothing in it: /api/ChangeOrders answers
   * that way for a company with no change orders, which used to fail every sync with "Unexpected end of JSON input").
   */
  private async getOrEmpty<T>(path: string, params: Params): Promise<T | null> {
    const url = new URL(path, this.base);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${this.accessToken}`, Accept: "application/json" } });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt)); // back off; be gentle on the CRM servers
        continue;
      }
      if (!res.ok) throw new CrmHttpError(res.status, url.pathname, await res.text());
      const text = await res.text();
      return text.trim() ? (JSON.parse(text) as T) : null;
    }
    throw new Error(`CRM retries exhausted for ${url.pathname}`);
  }

  /** Pages through a PageResultDto list endpoint (PageIndex is 1-based). An empty body means no (more) records. */
  async *paginate<T>(path: string, params: Params = {}, pageSize = 100) {
    for (let page = 1; ; page++) {
      const r = await this.getOrEmpty<PageResult<T>>(path, { ...params, PageIndex: page, PageSize: pageSize });
      for (const row of r?.data ?? []) yield row;
      if (!r?.data?.length || page >= (r.pageCount ?? page)) break;
    }
  }

  async all<T>(path: string, params: Record<string, string | number | boolean | undefined> = {}) {
    const out: T[] = [];
    for await (const row of this.paginate<T>(path, params)) out.push(row);
    return out;
  }
}

/** Run async tasks with limited concurrency (keeps per-job calls from hammering the API). */
export async function mapLimit<I, O>(items: I[], limit: number, fn: (item: I) => Promise<O>): Promise<O[]> {
  const out: O[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}
