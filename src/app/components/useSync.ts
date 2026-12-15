"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { p } from "@/lib/basePath";
import type { DataStatus } from "@/lib/orgs";

const POLL_MS = 5_000;
const GIVE_UP_MS = 15 * 60_000;

/**
 * "Sync CRM data" for the signed-in org. POST /api/sync either syncs inline (200) or, on the Appwrite Site, starts the
 * sync in the background (202, A6). After a 202 the page re-checks the data status every 5 s and reports success when
 * "last synced" changes, failure when the run it saw running ends in an error.
 */
export function useSync(status: DataStatus, texts: { done: string; failed: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<"idle" | "starting" | "waiting">("idle");
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const wait = useRef<{ from: string | null; since: number; sawRunning: boolean } | null>(null);

  async function start() {
    setPhase("starting");
    setMessage(null);
    try {
      const res = await fetch(p("/api/sync"), { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (res.status === 202) {
        wait.current = { from: status.lastRefreshedAt, since: Date.now(), sawRunning: false };
        setPhase("waiting");
      } else {
        setMessage(res.ok ? { text: texts.done, error: false } : { text: body.error ?? texts.failed, error: true });
        setPhase("idle");
      }
      router.refresh();
    } catch {
      setMessage({ text: `${texts.failed} Check your connection and try again.`, error: true });
      setPhase("idle");
    }
  }

  useEffect(() => {
    if (phase !== "waiting") return;
    const t = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [phase, router]);

  useEffect(() => {
    const w = wait.current;
    if (phase !== "waiting" || !w) return;
    if (status.running) w.sawRunning = true;
    const finish = (m: { text: string; error: boolean }) => { wait.current = null; setPhase("idle"); setMessage(m); };
    if (status.lastRefreshedAt && status.lastRefreshedAt !== w.from) finish({ text: texts.done, error: false });
    else if (w.sawRunning && !status.running && status.lastError) finish({ text: texts.failed, error: true });
    else if (Date.now() - w.since > GIVE_UP_MS) finish({ text: "This is taking longer than usual; it will finish in the background.", error: false });
  }, [status, phase, texts.done, texts.failed]);

  return { busy: phase !== "idle" || status.running, start, message };
}
