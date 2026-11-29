import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HistoryRow } from "@/lib/history";
import { HistoryList } from "./HistoryList";

const entries: HistoryRow[] = [
  { date: "2026-10-18", kind: "status", via: "manager", from: "scored", to: "pursue", index: 0, can_undo: false },
  { date: "2026-10-20", kind: "dismissed", via: "panel", note: "heard back by phone", action: "follow up", due: "2026-10-19", index: 1, can_undo: false },
  { date: "2026-10-21", kind: "undone", via: "cli", ref: 1, index: 2, can_undo: false },
  { date: "2026-10-22", kind: "snoozed", via: "manager", to_due: "2026-11-01", index: 3, can_undo: true },
  { date: "2026-10-23", kind: "snoozed", via: "manager", to_due: "2026-11-08", index: 4, can_undo: false },
];

const html = (props: Partial<Parameters<typeof HistoryList>[0]> = {}) => renderToStaticMarkup(<HistoryList entries={entries} {...props} />);

describe("HistoryList", () => {
  it("is an ordered list, newest first, one row per entry with its kind", () => {
    const out = html();
    expect(out).toMatch(/^<ol class="history"/);
    expect((out.match(/<li /g) ?? []).length).toBe(5);
    expect(out.indexOf("Snoozed to 8 Nov")).toBeLessThan(out.indexOf("Moved from scored to pursue"));
    for (const kind of ["status", "dismissed", "undone", "snoozed"]) expect(out).toContain(`data-kind="${kind}"`);
  });

  it("shows the line, the day, the door and the note", () => {
    const out = html();
    for (const text of ["Reminder dismissed: follow up (was due 19 Oct)", "20 Oct", "browser panel", "command line", "heard back by phone", "Undid #1"]) expect(out, text).toContain(text);
  });

  it("words statuses through statusLabel", () => {
    const out = html({ statusLabel: (s) => `Stage ${s}` });
    expect(out).toContain("Moved from Stage scored to Stage pursue");
  });

  it("shows no Undo button without onUndo", () => {
    expect(html()).not.toContain("Undo");
  });

  it("shows Undo only on a row that can be undone and is not undone already", () => {
    const out = html({ onUndo: () => {} });
    expect((out.match(/<button/g) ?? []).length).toBe(1);
    expect(out).toContain("Undo");
    const li = (text: string) => out.split("<li ").find((part) => part.includes(text)) ?? "";
    expect(li("Snoozed to 1 Nov")).toContain("<button");
    expect(li("Snoozed to 8 Nov")).not.toContain("<button");
    expect(li("Reminder dismissed")).toContain('data-undone="true"');
    expect(li("Reminder dismissed")).not.toContain("<button");
    expect(li("Moved from")).not.toContain("<button");
    expect(li("Snoozed to 1 Nov")).toContain('aria-label="Undo snooze from 22 Oct"');
  });

  it("is an explicit list, so list-style none keeps its semantics", () => {
    expect(html()).toContain('role="list"');
  });

  it("shows no Undo for a hosted row that carries no can_undo", () => {
    const hosted = entries.map(({ index: _i, can_undo: _c, ...rest }) => rest);
    const out = renderToStaticMarkup(<HistoryList entries={hosted} onUndo={() => {}} />);
    expect(out).not.toContain("<button");
  });

  it("renders a plain line when there is no history", () => {
    expect(renderToStaticMarkup(<HistoryList entries={[]} />)).toContain("No changes recorded yet.");
  });

  it("hides a deleted comment and its undone row, keeps a live one with its line breaks and a Delete button", () => {
    const rows: HistoryRow[] = [
      { date: "2026-11-15", kind: "comment", via: "manager", note: "wrong one", index: 0, can_undo: false },
      { date: "2026-11-15", kind: "undone", via: "manager", ref: 0, index: 1, can_undo: false },
      { date: "2026-11-16", kind: "comment", via: "manager", note: "line 1\nline 2", index: 2, can_undo: true },
    ];
    const out = renderToStaticMarkup(<HistoryList entries={rows} onUndo={() => undefined} />);
    expect(out).not.toContain("wrong one");
    expect(out).not.toContain("Undid #0");
    expect((out.match(/<li /g) ?? []).length).toBe(1);
    expect(out).toContain("line 1\nline 2");
    expect(out).toContain('class="history-note history-comment"');
    expect(out).toContain('aria-label="Delete comment from 16 Nov"');
    expect(out).toMatch(/>Delete<\/button>/);
  });
});

