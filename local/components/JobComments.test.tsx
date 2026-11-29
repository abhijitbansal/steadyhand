import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { JobCommentsView, saveAndClear } from "@local/components/JobComments";
import type { LocalHistoryEntry } from "@local/lib/types";

const entries: LocalHistoryEntry[] = [
  { date: "2026-11-15", kind: "comment", via: "manager", note: "first", index: 0, can_undo: true },
  { date: "2026-11-15", kind: "comment", via: "manager", note: "wrong", index: 1, can_undo: false },
  { date: "2026-11-15", kind: "undone", via: "manager", ref: 1, index: 2, can_undo: false },
  { date: "2026-11-16", kind: "status", via: "manager", from: "pursue", to: "tailored", index: 3, can_undo: false },
  { date: "2026-11-17", kind: "comment", via: "cli", note: "line 1\nline 2", index: 4, can_undo: true },
] as LocalHistoryEntry[];

const render = (props: Partial<Parameters<typeof JobCommentsView>[0]> = {}) =>
  renderToStaticMarkup(<JobCommentsView entries={entries} text="" pending={false} onText={() => undefined} onSave={() => undefined} onDelete={() => undefined} {...props} />);

describe("JobCommentsView", () => {
  it("has a 2000-character box, a counter and a Save button disabled while blank", () => {
    const html = render();
    expect(html).toContain('data-testid="comment-text"');
    expect(html).toContain('maxLength="2000"');
    expect(html).toContain("0/2000");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save comment<\/button>/);
  });

  it("enables Save once there is text, and disables it while a request is pending", () => {
    expect(render({ text: "hello" })).not.toMatch(/<button[^>]*disabled=""[^>]*>Save comment<\/button>/);
    expect(render({ text: "hello" })).toContain("5/2000");
    expect(render({ text: "hello", pending: true })).toMatch(/<button[^>]*disabled=""[^>]*>Save comment<\/button>/);
  });

  it("lists live comments newest first with a Delete each, and leaves deleted ones out", () => {
    const html = render();
    expect(html).not.toContain("wrong");
    expect(html.indexOf("line 1\nline 2")).toBeLessThan(html.indexOf("first"));
    expect(html).toContain('aria-label="Delete comment from 17 Nov"');
    expect((html.match(/>Delete<\/button>/g) ?? []).length).toBe(2);
  });

  it("says when there are no comments yet", () => {
    expect(render({ entries: [] })).toContain("No comments yet.");
  });
});

describe("saveAndClear", () => {
  it("sends the comment and clears the box once it was saved", async () => {
    const send = vi.fn().mockResolvedValue(true);
    const clear = vi.fn();
    await saveAndClear(send, "job-1", clear)("Spoke with Dana");
    expect(send).toHaveBeenCalledExactlyOnceWith({ action: "add-comment", job: "job-1", note: "Spoke with Dana" });
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("keeps the text when the save failed, and sends nothing for a blank box", async () => {
    const send = vi.fn().mockResolvedValue(false);
    const clear = vi.fn();
    await saveAndClear(send, "job-1", clear)("kept");
    expect(clear).not.toHaveBeenCalled();
    send.mockClear();
    await saveAndClear(send, "job-1", clear)("   ");
    expect(send).not.toHaveBeenCalled();
  });
});
