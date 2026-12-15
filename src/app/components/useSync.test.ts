import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { syncProgress } = await import("./useSync");

/** The "Sync CRM data" wait after a 202 (A6): decided from the polled status, not from router.refresh() props. */
const T0 = Date.parse("2026-12-15T19:24:37Z");
const before = "2026-12-15T19:05:23.341066+00:00";
const after = "2026-12-15T19:24:54.551491+00:00";
const st = (lastRefreshedAt: string | null, running: boolean, lastError: string | null = null) => ({ lastRefreshedAt, running, lastError });

describe("syncProgress", () => {
  it("Jamie's 11:24 sync: waiting while queued and running, done as soon as last synced moves", () => {
    const w = { from: before, since: T0, sawRunning: false };
    expect(syncProgress(w, st(before, false), T0 + 5_000)).toBe("waiting"); // queued, not started yet
    expect(syncProgress(w, st(before, true), T0 + 10_000)).toBe("waiting");
    expect(w.sawRunning).toBe(true);
    expect(syncProgress(w, st(after, false), T0 + 20_000)).toBe("done");
  });

  it("first sync ever (no earlier time) is done when a time appears", () => {
    const w = { from: null, since: T0, sawRunning: false };
    expect(syncProgress(w, st(null, true), T0 + 5_000)).toBe("waiting");
    expect(syncProgress(w, st(after, false), T0 + 10_000)).toBe("done");
  });

  it("failed only after the run was seen running and then ended in an error (an older error doesn't count)", () => {
    const w = { from: before, since: T0, sawRunning: false };
    expect(syncProgress(w, st(before, false, "The last refresh failed."), T0 + 5_000)).toBe("waiting"); // the previous run's error
    expect(syncProgress(w, st(before, true), T0 + 10_000)).toBe("waiting");
    expect(syncProgress(w, st(before, false, "The last refresh failed."), T0 + 15_000)).toBe("failed");
  });

  it("a partial run (time limit) keeps waiting; after 15 minutes it says it finishes in the background", () => {
    const w = { from: before, since: T0, sawRunning: true };
    expect(syncProgress(w, st(before, false), T0 + 60_000)).toBe("waiting");
    expect(syncProgress(w, st(before, false), T0 + 15 * 60_000 + 1)).toBe("slow");
  });
});
