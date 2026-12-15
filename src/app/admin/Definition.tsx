import { describeDefinition } from "@/lib/builder/describe";
import { fieldMap } from "@/lib/builder/catalog";
import { validateTemplate } from "@/lib/builder/template";
import { muted, td } from "./ui";

/** A Report Builder definition, read-only, in words (as in the report's Notes sheet). Admin views only (B6). */
export function Definition({ definition }: { definition: unknown }) {
  const v = validateTemplate(definition, []);
  if (!v.ok) return <div style={muted}>This definition no longer checks out: {v.errors.join("; ")}</div>;
  const lines = describeDefinition(v.value, fieldMap(v.fields));
  return (
    <table style={{ borderCollapse: "collapse", fontSize: 13, width: "100%" }}>
      <tbody>
        {lines.map(([k, val], i) => (
          <tr key={i}><td style={{ ...td, color: "#555", whiteSpace: "nowrap", width: 1 }}>{k}</td><td style={td}>{val}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

/** Short "what it reports on" line. */
export function datasetOf(definition: unknown): string {
  const v = validateTemplate(definition, []);
  return v.ok ? describeDefinition(v.value, fieldMap(v.fields))[0][1] : "—";
}
