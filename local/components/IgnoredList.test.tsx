import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IgnoredView, sendUndo, undoBody } from "@local/components/IgnoredList";
import type { IgnoredEntry } from "@local/lib/types";

const entry = (n: number, over: Partial<IgnoredEntry> = {}): IgnoredEntry => ({
  id: `i${n}`, scope: "posting", company: `Acme ${n}`, title: `VP Engineering ${n}`, reason: "not senior enough", date: "2026-10-26", found_via: "ats", via: "manager", ...over,
});
const render = (entries: IgnoredEntry[], over: Partial<Parameters<typeof IgnoredView>[0]> = {}) =>
  renderToStaticMarkup(<IgnoredView entries={entries} unreadable={false} busy={false} outcome={null} onUndo={() => undefined} {...over} />);

describe("IgnoredList", () => {
  it("lists each entry with what it ignores, why, when and how it was found, and an Undo", () => {
    const html = render([entry(1), entry(2, { scope: "company", title: null, reason: "" })]);
    expect(html.match(/data-testid="ignored-undo"/g)).toHaveLength(2);
    expect(html).toContain("Acme 1");
    expect(html).toContain("VP Engineering 1");
    expect(html).toContain("not senior enough");
    expect(html).toContain("2026-10-26");
    expect(html).toContain("Auto search (company job board)");
    expect(html).toContain("Posting");
    expect(html).toContain("Company");
    expect(html).toContain("All postings");
    expect(html).toContain("No reason given");
  });

  it("a company entry reads All postings whatever title it carries, and a posting entry without one reads This posting", () => {
    const what = (e: IgnoredEntry) => /data-testid="ignored-what">([^<]*)</.exec(render([e]))?.[1];
    expect(what(entry(1, { scope: "company", title: null }))).toBe("All postings");
    expect(what(entry(2, { scope: "company", title: "Head of Engineering" }))).toBe("All postings"); // an older jf kept the candidate's title here
    expect(what(entry(3, { scope: "posting", title: "VP Engineering" }))).toBe("VP Engineering");
    expect(what(entry(4, { scope: "posting", title: null }))).toBe("This posting");
  });

  it("says when nothing is ignored", () => {
    expect(render([])).toContain("Nothing is ignored");
  });

  it("says the list could not be read, instead of that nothing is ignored", () => {
    const html = render([], { unreadable: true });
    expect(html).toContain("The ignore list could not be read; run jf validate");
    expect(html).not.toContain("Nothing is ignored");
    expect(render([])).not.toContain("could not be read");
  });

  it("disables Undo while one is in flight and shows the outcome", () => {
    const html = render([entry(1)], { busy: true, outcome: { tone: "error", text: ["no ignore entry 'i1'"] } });
    expect(html).toMatch(/data-testid="ignored-undo"[^>]*disabled/);
    expect(html).toContain("no ignore entry");
  });

  it("Undo sends the entry id and nothing else, and reports what happened", async () => {
    expect(undoBody("i7")).toEqual({ id: "i7" });
    const post = vi.fn(async () => ({ status: 200, body: { ok: true, lines: ["i7", "0 problem(s)"], validate: 0 } }));
    expect(await sendUndo(post, "tok", "i7")).toEqual({ tone: "ok", text: ["Back on your radar. Later searches will not skip it."] });
    expect(post.mock.calls).toEqual([["/api/ignore/undo", "tok", { id: "i7" }]]);
    const refused = await sendUndo(async () => ({ status: 409, body: { ok: false, error: "Claude is working on a job search; wait or cancel." } }), "tok", "i7");
    expect(refused).toEqual({ tone: "error", text: ["Claude is working on a job search; wait or cancel."] });
    const down = await sendUndo(async () => { throw new Error("boom"); }, "tok", "i7");
    expect(down.tone).toBe("error");
  });
});
