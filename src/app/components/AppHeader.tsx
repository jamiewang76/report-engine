import Link from "next/link";
import { p } from "@/lib/basePath";
import type { Session } from "@/lib/auth/session";
import { builderEnabled } from "@/lib/access";
import { headerOrgs, isSuperAdminNow } from "./headerData";
import UserMenu from "./UserMenu";

/** Shared top bar: title, Admin link (live check; /admin re-checks server-side on every request), user/org menu. */
export default async function AppHeader({ session: s, active }: { session: Session; active?: "reports" | "builder" | "admin" | "help" }) {
  const [orgs, admin] = await Promise.all([headerOrgs(s), isSuperAdminNow(s)]); // started early by the page (preloadHeader)
  const current = orgs.find((o) => o.id === s.orgId) ?? { id: s.orgId, name: s.orgName ?? "Current organization" };
  if (!orgs.some((o) => o.id === current.id)) orgs.unshift(current);
  const link = (on: boolean): React.CSSProperties => ({ fontSize: 14, color: on ? "#1a1a1a" : "#555", fontWeight: on ? 600 : 400, textDecoration: "none" });
  // In-app navigation (no full page reload; app/loading.tsx shows at once). Builder pages keep plain links so the
  // browser's "Leave site? Unsaved changes" warning (beforeunload) still guards an unsaved report.
  const Nav = ({ to, style, children }: { to: string; style: React.CSSProperties; children: React.ReactNode }) =>
    active === "builder" ? <a href={p(to)} style={style}>{children}</a> : <Link href={to} style={style}>{children}</Link>;

  return (
    <header style={{ background: "#fff", borderBottom: "1px solid #e5e5e5" }}>
      <div style={{ maxWidth: 1100, margin: "0 auto", padding: "10px 24px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <Nav to="/" style={{ fontSize: 18, fontWeight: 700, color: "#1a1a1a", textDecoration: "none" }}>Report Engine</Nav>
          {(admin || builderEnabled()) && <Nav to="/" style={link(active !== "admin" && active !== "builder" && active !== "help")}>Reports</Nav>}
          {builderEnabled() && <Nav to="/builder" style={link(active === "builder")}>Build a report</Nav>}
          {admin && <Nav to="/admin" style={link(active === "admin")}>Admin</Nav>}
          <Nav to="/help" style={link(active === "help")}>Help</Nav>
        </div>
        <UserMenu name={s.name} email={s.email} currentOrg={current} orgs={orgs} />
      </div>
    </header>
  );
}
