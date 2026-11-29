import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dismissedRows, type DismissedRow } from "@/lib/history";
import { DismissedList } from "./DismissedList";

const row = (over: Partial<DismissedRow>): DismissedRow => ({
  id: "a", company: "Acme", kind: "dismissed", action: "follow up", reason: null, date: "2026-10-20", to_due: null, index: 0, undone: false, can_undo: true, ...over,
});
const html = (rows: DismissedRow[], onUndo?: () => void) => renderToStaticMarkup(<DismissedList rows={rows} onUndo={onUndo} />);

describe("DismissedList Undo", () => {
  it("shows Undo with a distinguishing name on a row that can be undone", () => {
    const out = html([row({}), row({ id: "b", company: "Birch", kind: "snoozed", to_due: "2026-11-01", date: "2026-10-18" })], () => {});
    expect(out).toContain('aria-label="Undo dismissal of Acme, 20 Oct"');
    expect(out).toContain('aria-label="Undo snooze of Birch, 18 Oct"');
  });

  it("shows no Undo without onUndo, on an undone row or on a row with can_undo false", () => {
    expect(html([row({})])).not.toContain("history-undo");
    expect(html([row({ undone: true })], () => {})).not.toContain("history-undo");
    expect(html([row({ can_undo: false })], () => {})).not.toContain("history-undo");
  });

  it("shows no Undo on a hosted row, which carries no can_undo", () => {
    const hosted = dismissedRows([{ id: "a", company: "Acme", history: [{ date: "2026-10-20", kind: "dismissed", via: "panel" }] }]);
    expect(html(hosted, () => {})).not.toContain("history-undo");
  });
});
