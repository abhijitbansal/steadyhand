import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Timeline } from "@local/components/Timeline";
import { ENUMS } from "@local/lib/stages-fixture";
import type { TimelineJob } from "@local/lib/timeline";

const EMPTY = {
  documents: { files: 0, draft_files: 0, resume_pdf: false, cover_text: false, newest_on: null, resume_version: null },
  form: { rows: 0, by_source: { bank: 0, user: 0, generated: 0, assumed: 0 }, read_back: 0, recorded_on: null },
  responses: { received: 0, sent: 0, last_received_on: null, last_sent_on: null },
};
const job = (over: Partial<TimelineJob> = {}): TimelineJob => ({
  status: "tailored", score: 90, score_band: "pursue", found: "2026-10-01", applied_on: null, apply_method: null, next_action_due: null,
  materials: [], history: [],
  timeline: { ...EMPTY, documents: { ...EMPTY.documents, files: 8, draft_files: 6, resume_pdf: true, cover_text: true, newest_on: "2026-10-20", resume_version: "v2@abc1234" } },
  ...over,
});
const render = (j: TimelineJob, slots = {}) => renderToStaticMarkup(<Timeline job={j} enums={ENUMS} today="2026-10-25" slots={slots} />);

describe("Timeline", () => {
  it("renders the six steps in order with a state word each, not colour alone", () => {
    const html = render(job());
    const order = ["Reviewed", "Documents generated", "Form filled", "Submitted", "Responses", "Follow-up"].map((t) => html.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("Done");
    expect(html).toContain("Current");
    expect(html).toContain("Not yet");
  });

  it("passes the site state down: four draft files read as a written draft only with the site off", () => {
    const four = ["resume.html", "resume.md", "cover.md", "claims.md"];
    const pursue = job({ status: "pursue", materials: four });
    expect(renderToStaticMarkup(<Timeline job={pursue} enums={ENUMS} today="2026-10-25" siteOn={false} />)).toContain("Draft written, not approved yet");
    expect(renderToStaticMarkup(<Timeline job={pursue} enums={ENUMS} today="2026-10-25" />)).toContain("Draft incomplete");
  });

  it("marks the current step for assistive tech and none on a closed job", () => {
    expect(render(job())).toContain('aria-current="step"');
    expect(render(job({ status: "rejected", applied_on: "2026-10-10" }))).not.toContain("aria-current");
  });

  it("labels document dates as approximate and shows the version", () => {
    const html = render(job());
    expect(html).toContain("2026-10-20 (approx.)");
    expect(html).toContain("approximate: from file modification times");
    expect(html).toContain("version v2@abc1234");
  });

  it("puts a slot under its step (the Documents buttons live there) and nowhere else", () => {
    const html = render(job(), { documents: <p data-testid="slot">GENERATE-HERE</p> });
    expect(html.match(/GENERATE-HERE/g)).toHaveLength(1);
    expect(html.indexOf("GENERATE-HERE")).toBeGreaterThan(html.indexOf("Documents generated"));
    expect(html.indexOf("GENERATE-HERE")).toBeLessThan(html.indexOf("Form filled"));
  });

  it("escapes anything the data carries", () => {
    const html = render(job({ apply_method: "<img src=x onerror=alert(1)>", applied_on: "2026-10-22", status: "applied" }));
    expect(html).not.toContain("<img");
  });

  it("shows counts and sources for a recorded form, and no field label or value", () => {
    const html = render(job({ timeline: { ...EMPTY, documents: { ...EMPTY.documents, resume_pdf: true }, form: { rows: 3, by_source: { bank: 2, user: 1, generated: 0, assumed: 0 }, read_back: 3, recorded_on: "2026-10-22" } } }));
    expect(html).toContain("3 answers recorded: 2 from the bank, 1 entered on the page · 3 read back");
    expect(html).toContain("2026-10-22");
  });
});
