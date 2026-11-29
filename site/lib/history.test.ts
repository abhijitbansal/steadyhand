import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dismissedRows, HISTORY_VIAS, historyLine, liveComments, UNDOABLE_KINDS, undoLabel, viaLabel, type HistoryRow } from "./history";

const entry = (over: Partial<HistoryRow>): HistoryRow => ({ date: "2026-10-20", kind: "status", via: "manager", ...over });

describe("dismissedRows", () => {
  const history: HistoryRow[] = [
    entry({ date: "2026-10-18", kind: "status", from: "scored", to: "pursue" }),
    entry({ date: "2026-10-20", kind: "dismissed", note: "waiting on the recruiter", action: "follow up", due: "2026-10-19", via: "panel" }),
    entry({ date: "2026-10-21", kind: "undone", ref: 1 }),
    entry({ date: "2026-10-22", kind: "snoozed", action: "follow up", from_due: "2026-10-19", to_due: "2026-11-01" }),
  ];
  const jobs = [
    { id: "a", company: "Acme", history },
    { id: "b", company: "Birch", history: [entry({ date: "2026-10-23", kind: "dismissed", action: null })] },
    { id: "c", company: "Cedar" },
  ];

  it("lists dismissed and snoozed newest first and marks undone ones", () => {
    const rows = dismissedRows(jobs);
    expect(rows.map((r) => [r.id, r.kind, r.date, r.index, r.undone])).toEqual([
      ["b", "dismissed", "2026-10-23", 0, false],
      ["a", "snoozed", "2026-10-22", 3, false],
      ["a", "dismissed", "2026-10-20", 1, true],
    ]);
    expect(rows[1]).toMatchObject({ company: "Acme", action: "follow up", reason: null, to_due: "2026-11-01" });
    expect(rows[2]).toMatchObject({ reason: "waiting on the recruiter", to_due: null });
    expect(rows[0].action).toBeNull();
  });

  it("uses the stored index a local row carries, not its array position", () => {
    const rows = dismissedRows([{ id: "a", company: "Acme", history: [entry({ kind: "dismissed", index: 7 }), entry({ kind: "undone", ref: 7, index: 8 })] }]);
    expect(rows).toEqual([expect.objectContaining({ index: 7, undone: true })]);
  });

  it("carries can_undo from a local row and is false for a hosted row", () => {
    const rows = dismissedRows([
      { id: "a", company: "Acme", history: [entry({ kind: "dismissed", index: 0, can_undo: true }), entry({ kind: "snoozed", index: 1, can_undo: false })] },
      { id: "b", company: "Birch", history: [entry({ kind: "dismissed" })] },
    ]);
    expect(rows.map((r) => [r.id, r.index, r.can_undo])).toEqual([["a", 1, false], ["a", 0, true], ["b", 0, false]]);
  });

  it("orders equal dates by job, later entry first within a job", () => {
    const d = (kind: "dismissed" | "snoozed") => entry({ date: "2026-10-20", kind });
    const rows = dismissedRows([{ id: "a", company: "A", history: [d("dismissed"), d("snoozed")] }, { id: "b", company: "B", history: [d("dismissed")] }]);
    expect(rows.map((r) => [r.id, r.index])).toEqual([["a", 1], ["a", 0], ["b", 0]]);
  });

  it("treats a missing history as empty", () => {
    expect(dismissedRows([{ id: "c", company: "Cedar" }])).toEqual([]);
  });
});

describe("historyLine", () => {
  const label = (s: string) => `«${s.toUpperCase()}»`;
  const cases: Array<[HistoryRow, string]> = [
    [entry({ kind: "status", from: "scored", to: "pursue" }), "Moved from scored to pursue"],
    [entry({ kind: "status", from: null, to: "found" }), "Moved to found"],
    [entry({ kind: "dismissed", action: "follow up", due: "2026-10-20" }), "Reminder dismissed: follow up (was due 20 Oct)"],
    [entry({ kind: "dismissed", action: null, due: null }), "Reminder dismissed"],
    [entry({ kind: "snoozed", to_due: "2026-11-01" }), "Snoozed to 1 Nov"],
    [entry({ kind: "snoozed", action: "follow up", to_due: "2026-11-01" }), "Snoozed to 1 Nov: follow up"],
    [entry({ kind: "followed-up", next_due: "2026-11-01" }), "Followed up; next 1 Nov"],
    [entry({ kind: "undone", ref: 2 }), "Undid #2"],
    [entry({ kind: "reconstructed", to: "applied", via: "reconstructed" }), "Reconstructed: applied"],
  ];

  it.each(cases)("words %j as %s", (e, line) => {
    expect(historyLine(e)).toBe(line);
  });

  it("words every kind without a raw status when a statusLabel is given", () => {
    const lines = [
      historyLine(entry({ kind: "status", from: "scored", to: "pursue" }), label),
      historyLine(entry({ kind: "status", from: null, to: "found" }), label),
      historyLine(entry({ kind: "reconstructed", to: "applied" }), label),
    ];
    expect(lines).toEqual(["Moved from «SCORED» to «PURSUE»", "Moved to «FOUND»", "Reconstructed: «APPLIED»"]);
    expect(lines[0]).not.toMatch(/\bscored\b|\bpursue\b/);
    expect(lines[1]).not.toMatch(/\bfound\b/);
    expect(lines[2]).not.toMatch(/\bapplied\b/);
  });

  it("does not throw on an unknown kind or a missing field", () => {
    expect(historyLine(entry({ kind: "mystery" }))).toBe("Recorded change: mystery");
    expect(historyLine(entry({ kind: "snoozed" }))).toBe("Snoozed");
  });
});

describe("viaLabel", () => {
  it("never returns a pronoun or an empty string", () => {
    for (const via of HISTORY_VIAS) {
      const label = viaLabel(via);
      expect(label.trim(), via).not.toBe("");
      expect(label, via).not.toMatch(/\b(he|she|him|her|his|hers|they|them|their)\b/i);
    }
    expect(viaLabel("")).toBe("unknown");
  });

  it("words each door", () => {
    expect(HISTORY_VIAS.map(viaLabel)).toEqual(["manager", "browser panel", "Check email run", "command line", "find-jobs run", "reconstructed"]);
  });

  it("lists the same vias as jobfinder/history.py", () => {
    const source = readFileSync(path.resolve(__dirname, "../../jobfinder/history.py"), "utf8");
    const listed = /^HISTORY_VIAS = \(([^)]*)\)/m.exec(source)?.[1].match(/"([^"]+)"/g)?.map((s) => s.slice(1, -1));
    expect(listed).toEqual([...HISTORY_VIAS]);
  });

  it("words a comment and its delete button", () => {
    expect(historyLine({ date: "2026-11-17", kind: "comment", via: "manager", note: "hi" })).toBe("Comment");
    expect(undoLabel("comment", "2026-11-17")).toBe("Delete comment from 17 Nov");
  });

  it("lists live comments newest first with their stored index", () => {
    const rows: HistoryRow[] = [
      { date: "2026-11-15", kind: "comment", via: "manager", note: "A" },
      { date: "2026-11-15", kind: "undone", via: "manager", ref: 0 },
      { date: "2026-11-16", kind: "comment", via: "manager", note: "B" },
      { date: "2026-11-16", kind: "status", via: "manager", from: "pursue", to: "tailored" },
      { date: "2026-11-17", kind: "comment", via: "cli", note: "C" },
    ];
    expect(liveComments(rows).map((c) => [c.note, c.index])).toEqual([["C", 4], ["B", 2]]);
  });

  it("lists the same undoable kinds as jobfinder/history.py", () => {
    const source = readFileSync(path.resolve(__dirname, "../../jobfinder/history.py"), "utf8");
    const listed = /^UNDOABLE_KINDS = \(([^)]*)\)/m.exec(source)?.[1].match(/"([^"]+)"/g)?.map((s) => s.slice(1, -1));
    expect(listed).toEqual([...UNDOABLE_KINDS]);
  });
});
