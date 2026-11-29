import { describe, expect, it } from "vitest";
import { pageValidateLine, validateProblemCount, validateProblems } from "./actions";
import { recheckRows, withoutLiveScratch } from "./validate-route";

describe("validateProblems", () => {
  it("keeps the problems, not the warnings or the count line", () => {
    const line = "tracker/candidates/r/request.json: leftover find-jobs scratch file; delete it";
    expect(validateProblems(`${line}\nwarning: x is missing\n1 problem(s), 1 warning(s)\n`)).toEqual([line]);
  });
  it("caps a long list and says how many more", () => {
    expect(validateProblems("a: x\nb: x\nc: x\n", 2)).toHaveLength(3);
    expect(validateProblems("a: x\nb: x\nc: x\n", 2)[2]).toBe("and 1 more");
    expect(validateProblemCount("a: x\nb: x\nc: x\n1 problem(s)\n")).toBe(3);
  });
});

describe("recheckRows", () => {
  const names = new Map([["j1", { company: "Acme", title: "VP" }]]);
  it("joins the page's own names to the words jf printed", () => {
    expect(recheckRows(JSON.stringify([{ id: "j1", posting: "gone", filters: "fits" }]), names)).toEqual([{ id: "j1", company: "Acme", title: "VP", posting: "gone", filters: "fits" }]);
  });
  it("drops a row for a job the page does not know, and anything malformed", () => {
    expect(recheckRows(JSON.stringify([{ id: "zz", posting: "gone", filters: "fits" }, { id: "j1" }, 3]), names)).toEqual([]);
  });
});

describe("what a page may show of jf validate", () => {
  it.each([
    ["profile/answer-bank.yaml: cannot parse: key: my salary is 987654", "987654"],
    ["tracker/jobs/x/fields.yaml: cannot read (Annual target: 987654)", "987654"],
    ["tracker/jobs/x/job.md: comp_posted must be text (got 250000)", "250000"],
    ["tracker/jobs/x/case.yaml: guard hit: Quillfeather", "Quillfeather"],
    ["some words with a secret 987654 and no path", "987654"],
  ])("keeps only where to look for a line it does not know: %s", (line, secret) => {
    const shown = pageValidateLine(line);
    expect(shown).not.toContain(secret);
    expect(shown).toContain("uv run jf validate");
  });
  it("does not trust a known phrase inside other text", () => {
    const line = "tracker/jobs/x/job.md: could not parse Annual target 987654 has no history";
    expect(pageValidateLine(line)).not.toContain("987654");
    const tail = "tracker/jobs/x/job.md: bad value 987654: no history yet; run jf history backfill";
    expect(pageValidateLine(tail)).not.toContain("987654");
  });
  it.each([
    "tracker/candidates/r/request.json: leftover find-jobs scratch file; delete it",
    "tracker/jobs/x/messages/inbox-1.txt: leftover Check email scratch file; delete it",
    "profile/search-criteria.public.md exists but profile/search-criteria.md is missing",
    "2026-11-06-acme-vp: no history yet; run jf history backfill",
    "no pay floors are set, so posted pay is not screened (run in your own terminal: uv run jf floors set)",
    "2026-11-06-acme-vp: status pursue but no usable application link; a suggested link is waiting for you to confirm it (set apply_url)",
  ])("shows jf's own wording whole: %s", (line) => expect(pageValidateLine(line)).toBe(line));
  it("shows a known line whole", () => {
    const line = "2026-11-06-acme-vp: status pursue but no usable application link (set apply_url)";
    expect(pageValidateLine(line)).toBe(line);
  });
});

describe("a check during a run", () => {
  const out = "tracker/candidates/r/posting-1.json: leftover find-jobs scratch file; delete it\nother: problem\n";
  it("leaves out the run's own working files", () => expect(withoutLiveScratch(out, true)).toBe("other: problem\n"));
  it("keeps them when no run is going", () => expect(withoutLiveScratch(out, false)).toBe(out));
});

describe("recheckRows words", () => {
  const names = new Map([["j1", { company: "Acme", title: "VP" }]]);
  it("drops a row with a word jf does not print", () => {
    expect(recheckRows(JSON.stringify([{ id: "j1", posting: "<b>", filters: "fits" }]), names)).toEqual([]);
  });
});
