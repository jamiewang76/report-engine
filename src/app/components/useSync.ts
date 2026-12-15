"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { p } from "@/lib/basePath";
import type { DataStatus } from "@/lib/orgs";

const POLL_MS = 5_000;
const GIVE_UP_MS = 15 * 60_000;

export type SyncWait = { from: string | null; since: number; sawRunning: boolean };

/**
 * Where a background sync stands, from the status the page last fetched. done: "last synced" moved past the value at
 * the click. failed: the run we saw running ended without a new successful sync and the latest run is an error.
 * slow: still nothing after 15 minutes (it finishes in the background). Pure, for tests.
 */
export function syncProgress(w: SyncWait, live: DataStatus, now: number): "waiting" | "done" | "failed" | "slow" {
  if (live.running) w.sawRunning = true;
  if (live.lastRefreshedAt && live.lastRefreshedAt !== w.from) return "done";
  if (w.sawRunning && !live.running && live.lastError) return "failed";
  if (now - w.since > GIVE_UP_MS) return "slow";
  return "waiting";
}

/**
 * "Sync CRM data" for the signed-in org. POST /api/sync either syncs inline (200) or, on the Appwrite Site, starts the
 * sync in the background (202, A6). After a 202 it polls GET /api/sync/status every 5 s (a plain JSON request, so it
 * doesn't depend on router.refresh() delivering new props) and shows the new status; once done it refreshes the page.
 */
export function useSync(status: DataStatus, texts: { done: string; failed: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<"idle" | "starting" | "waiting">("idle");
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [live, setLive] = useState<DataStatus>(status);
  const wait = useRef<SyncWait | null>(null);
  /** Set when the server asks "are you sure?" (synced less than 15 minutes ago): the time of that last sync. */
  const [confirm, setConfirm] = useState<{ lastSyncAt: string } | null>(null);

  // A newer server render (navigation, refresh) replaces what we fetched.
  useEffect(() => setLive(status), [status.lastRefreshedAt, status.running, status.lastError]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start(confirmed = false) {
    setPhase("starting");
    setMessage(null);
    setConfirm(null);
    try {
      const res = await fetch(p("/api/sync"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: confirmed }) });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409 && body.needsConfirm) {
        setConfirm({ lastSyncAt: String(body.lastSyncAt) });
        setPhase("idle");
        return;
      }
      if (res.status === 202) {
        wait.current = { from: live.lastRefreshedAt, since: Date.now(), sawRunning: false };
        setPhase("waiting");
        return;
      }
      setMessage(res.ok ? { text: texts.done, error: false } : { text: body.error ?? texts.failed, error: true });
      setPhase("idle");
      router.refresh();
    } catch {
      setMessage({ text: `${texts.failed} Check your connection and try again.`, error: true });
      setPhase("idle");
    }
  }

  // Poll while our sync runs, or while a sync someone else started (nightly, a colleague) is running.
  const active = phase === "waiting" || (phase === "idle" && live.running);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const tick = async () => {
      try {
        const res = await fetch(p("/api/sync/status"), { cache: "no-store" });
        if (!res.ok || stopped) return;
        const s = (await res.json()) as DataStatus;
        setLive(s);
        const w = wait.current;
        if (!w) { if (!s.running) router.refresh(); return; } // someone else's sync finished
        const state = syncProgress(w, s, Date.now());
        if (state === "waiting") return;
        wait.current = null;
        setPhase("idle");
        setMessage(state === "done" ? { text: texts.done, error: false }
          : state === "failed" ? { text: texts.failed, error: true }
          : { text: "This is taking longer than usual; it will finish in the background.", error: false });
        if (state === "done") router.refresh(); // the report/page data, now that the sync is in
      } catch {
        /* network hiccup: try again on the next tick */
      }
    };
    const t = setInterval(tick, POLL_MS);
    if (phase === "waiting") void tick();
    return () => { stopped = true; clearInterval(t); };
  }, [active, router, texts.done, texts.failed]);

  return {
    busy: phase !== "idle" || live.running,
    start: () => start(false),
    message,
    status: live,
    confirm,
    confirmResync: () => start(true),
    cancelResync: () => setConfirm(null),
  };
}
