import { redirect } from "next/navigation";

/** The old Admin → Reports tab: every report is managed on Admin → MeasureSquare reports now. */
export default function AdminReports() {
  redirect("/admin/ms-reports");
}
