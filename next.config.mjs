// Same rule as src/lib/basePath.ts (empty, or one "/name" segment).
const raw = process.env.NEXT_PUBLIC_BASE_PATH;
const basePath = !raw || raw === "/" ? undefined : raw;
if (basePath && !/^\/[A-Za-z0-9_-]+$/.test(basePath)) throw new Error(`NEXT_PUBLIC_BASE_PATH must look like /name, got ${raw}`);

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Served under prototype.measuresquare.com/report-engine on Appwrite; at the root on Vercel (unset).
  basePath,
  // Enables forbidden() so /admin pages return a real 403 (rendered by src/app/forbidden.tsx).
  experimental: { authInterrupts: true },
  // NEXT_DIST_DIR lets a check build run without clobbering a running dev server's .next folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
};
export default nextConfig;
