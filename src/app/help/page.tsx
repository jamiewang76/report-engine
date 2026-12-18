import { redirect } from "next/navigation";
import { p } from "@/lib/basePath";
import { getSession } from "@/lib/auth/session";
import { builderEnabled } from "@/lib/access";
import { RECIPES } from "@/lib/builder/recipes";
import AppHeader from "../components/AppHeader";
import { preloadHeader } from "../components/headerData";

export const dynamic = "force-dynamic";

const card: React.CSSProperties = { background: "#fff", border: "1px solid #e4e7ec", borderRadius: 12, padding: 20 };
const h2: React.CSSProperties = { fontSize: 20, margin: "0 0 10px", color: "#101828" };
const muted: React.CSSProperties = { color: "#475467", fontSize: 14, lineHeight: 1.55 };
const list: React.CSSProperties = { ...muted, margin: 0, paddingLeft: 20, display: "grid", gap: 6 };
const button: React.CSSProperties = { display: "inline-block", padding: "7px 14px", borderRadius: 8, background: "#1f4fd1", color: "#fff", fontSize: 13, fontWeight: 600, textDecoration: "none" };

/** Help: a short reference in customer terms (cut down from docs/report-builder.md), with example reports to try. */
export default async function Help() {
  const s = await getSession();
  if (!s) redirect("/api/auth/login");
  preloadHeader(s);
  const builder = builderEnabled();
  return (
    <>
      <AppHeader session={s} active="help" />
      <main style={{ maxWidth: 880, margin: "36px auto", padding: "0 24px", display: "grid", gap: 20 }}>
        <div>
          <h1 style={{ fontSize: 34, margin: 0, color: "#101828" }}>Help</h1>
          <div style={{ ...muted, fontSize: 16, marginTop: 6 }}>Everything you need to run, change and build reports on your MeasureSquare CRM data.</div>
        </div>

        <section style={card} id="data">
          <h2 style={h2}>Where the data comes from</h2>
          <ul style={list}>
            <li>Your CRM data (jobs, bids, quotes, change orders, invoices, purchase orders, work orders) is copied here <b>every night</b>, so reports run fast and never slow down your CRM.</li>
            <li>Need today&apos;s changes? Click <b>Sync CRM data</b> on the Reports page. It takes a minute or two.</li>
            <li>The Reports page shows when your data was last synced; every report and Excel file says it too.</li>
            <li>Not available yet: customer payments by date, vendor bills, expenses and inventory. They&apos;ll be added once the CRM provides them.</li>
          </ul>
        </section>

        <section style={card} id="run">
          <h2 style={h2}>Running a report</h2>
          <ul style={list}>
            <li>Open any report on the Reports page. <b>Ready-made reports</b> are for every company; <b>Custom reports</b> were made for your company, by MeasureSquare or by your colleagues.</li>
            <li>Some reports ask a question when you run them, like a date range or an owner. Leave it at <b>(All)</b> to include everything.</li>
            <li>Click a job, invoice or order number to open it in the CRM.</li>
            <li><b>Download Excel</b> gives you the same report, ready to sort, filter and send to your accountant. Notes in the file explain how every number is worked out.</li>
          </ul>
        </section>

        {builder && (
          <section style={card} id="build">
            <h2 style={h2}>Building your own report</h2>
            <ol style={list}>
              <li><b>Pick what to report on</b>: Jobs, Bids, Quotes, Change Orders, Invoices, Purchase Orders or Work Orders (some can be combined, like Bids + Quotes).</li>
              <li><b>Choose columns</b>: the fields listed for each record. Job fields (pipeline, owner, contract total…) work on every record type.</li>
              <li><b>Filter</b>: e.g. Closed is No, Estimate date this year. Tick <b>Ask when running</b> to choose the value each time. Need “this <i>or</i> that”? <b>Add an OR group</b>.</li>
              <li><b>Group rows</b> (e.g. by Owner, or by month) and <b>add values</b>: counts, sums, averages, or a sum only where a condition holds (e.g. bids won).</li>
              <li><b>Calculated columns</b>: formulas like Amount × Win Probability, or date math like Bid Due Date − Create Date (days).</li>
              <li><b>Save</b>. Everyone in your company can run it; only you can change it. Anyone can <b>Duplicate</b> it to make their own version.</li>
            </ol>
          </section>
        )}

        {builder && (
          <section style={card} id="examples">
            <h2 style={h2}>Try an example</h2>
            <div style={{ ...muted, marginBottom: 12 }}>Each opens in the builder on your own data. Nothing is saved until you click Save, so change anything you like.</div>
            <div style={{ display: "grid", gap: 12 }}>
              {RECIPES.map((r) => (
                <div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap", borderTop: "1px solid #f2f4f7", paddingTop: 12 }}>
                  <div style={{ flex: "1 1 400px" }}>
                    <div style={{ fontWeight: 600, color: "#101828" }}>{r.name}</div>
                    <div style={muted}>{r.description} <span style={{ color: "#667085" }}>Shows: {r.teaches}</span></div>
                  </div>
                  <a href={p(`/builder?recipe=${r.id}`)} style={button}>Try it</a>
                </div>
              ))}
            </div>
          </section>
        )}

        <section style={card} id="sharing">
          <h2 style={h2}>Who sees what</h2>
          <ul style={list}>
            <li>Reports stay inside your company: nobody outside it can see them or your data.</li>
            <li>A report you save is shared with your company, or kept private to you if you choose. Only you can change or delete it.</li>
            <li>Reports MeasureSquare made for you can be run, exported and duplicated, but not changed.</li>
          </ul>
        </section>

        <section style={card} id="contact">
          <h2 style={h2}>Questions or a report you&apos;d like?</h2>
          <div style={muted}>Contact your MeasureSquare account manager. Tell us which numbers you need and how you use them, and we&apos;ll help you build it or build it for you.</div>
        </section>
      </main>
    </>
  );
}
