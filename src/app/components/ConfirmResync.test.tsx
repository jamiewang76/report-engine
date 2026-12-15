import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { ConfirmResync } from "./ConfirmResync";

describe("ConfirmResync", () => {
  it("asks before syncing again: how long ago, Sync now and Cancel", () => {
    const html = renderToString(<ConfirmResync lastSyncAt={new Date(Date.now() - 4 * 60_000).toISOString()} onConfirm={() => {}} onCancel={() => {}} />).replace(/<!-- -->/g, "");
    expect(html).toContain('role="dialog"');
    expect(html).toContain("Sync again now?");
    expect(html).toContain("4 minutes ago");
    expect(html).toContain("less than 15 minutes ago");
    expect(html).toContain("Are you sure you want to sync again now?");
    expect(html).toContain(">Sync now<");
    expect(html).toContain(">Cancel<");
  });
});
