/**
 * The path the app is served under. Empty on Vercel (served at the domain root); "/report-engine" on Appwrite,
 * where prototype.measuresquare.com/report-engine is routed to this Site by the Prototype Hub router.
 * Inlined at build time (NEXT_PUBLIC_), so set it in the build environment; next.config.mjs uses the same value.
 *
 * Next adds it to <Link>, router navigation and redirect() by itself, but NOT to plain <a href>, <form action>,
 * fetch() or cookie paths: wrap those with p().
 */
export const BASE_PATH = normalize(process.env.NEXT_PUBLIC_BASE_PATH);

export function normalize(v: string | undefined): string {
  if (!v || v === "/") return "";
  if (!/^\/[A-Za-z0-9_-]+$/.test(v)) throw new Error(`NEXT_PUBLIC_BASE_PATH must look like /name, got ${JSON.stringify(v)}`);
  return v;
}

/** App path → browser path: p("/admin") is "/report-engine/admin" on Appwrite, "/admin" on Vercel. */
export const p = (path: string) => BASE_PATH + path;

/** Cookie path for the whole app: our cookies are never sent to the other apps on a shared host. */
export const COOKIE_ROOT = BASE_PATH || "/";
