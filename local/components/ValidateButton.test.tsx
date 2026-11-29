import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ValidateResultView } from "@local/components/ValidateButton";

const render = (result: Parameters<typeof ValidateResultView>[0]["result"]) => renderToStaticMarkup(<ValidateResultView result={result} />);

describe("ValidateResultView", () => {
  it("names each problem", () => {
    const html = render({ ok: true, problems: ["a.json: leftover"], warnings: [], checked: 0 });
    expect(html).toContain("1 problem(s)");
    expect(html).toContain("a.json: leftover");
  });
  it("says the tracker is valid when it is, and keeps warnings folded", () => {
    const html = render({ ok: true, problems: [], warnings: ["no link"], checked: 2 });
    expect(html).toContain("The tracker is valid.");
    expect(html).toContain("Warnings (1)");
  });
  it("links each job that is gone or outside the filters", () => {
    const job = { id: "j1", company: "Acme", title: "VP" };
    const html = render({ ok: true, gone: [job], outside_filters: [{ ...job, id: "j2" }] });
    expect(html).toContain('href="/jobs/j1"');
    expect(html).toContain('href="/jobs/j2"');
    expect(html).toContain("Posting gone (1)");
  });
  it("is honest about what it could not check", () => {
    expect(render({ ok: true, checked: 3, not_checked: 2, unknown: 1 })).toContain("A page that answers may still be closed");
  });
  it("does not call the tracker valid when validate could not run", () => {
    const html = render({ ok: true, validated: false, problems: [] });
    expect(html).not.toContain("The tracker is valid");
    expect(html).toContain("could not run");
  });
  it("counts every problem, not just the lines shown", () => {
    expect(render({ ok: true, validated: true, problem_count: 25, problems: ["a", "and 24 more"] })).toContain("25 problem(s)");
  });
  it("shows the failure", () => {
    expect(render({ ok: false })).toContain("did not run");
  });
});
