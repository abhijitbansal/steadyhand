import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OwnerJob } from "@/lib/types";
import { JobDetail } from "./JobDetail";

const job: OwnerJob = {
  id: "a", company: "Acme AI", title: "VP", status: "scored", score: 80, score_band: "high", found: "2026-10-12", applied_on: null,
  next_action: null, next_action_due: null, link_token: null, sources: ["ats", "linkedin-alert"], urls: [], contacts: [],
  score_reasons: [], messages: [], history: [],
};

describe("JobDetail", () => {
  it("says how the job was found, every label", () => {
    const html = renderToStaticMarkup(<JobDetail job={job} />);
    expect(html).toContain("Found via: Auto search (company job board), LinkedIn job alert");
  });

  it("says nothing about the source when none is recorded (an older bundle without the field too)", () => {
    expect(renderToStaticMarkup(<JobDetail job={{ ...job, sources: [] }} />)).not.toContain("Found via");
    expect(renderToStaticMarkup(<JobDetail job={{ ...job, sources: undefined } as never} />)).not.toContain("Found via");
  });

  it("lists live comments, newest first, and leaves out deleted ones", () => {
    const history = [
      { date: "2026-11-15", kind: "comment", via: "manager", note: "A\nB" },
      { date: "2026-11-16", kind: "comment", via: "manager", note: "gone" },
      { date: "2026-11-16", kind: "undone", via: "manager", ref: 1 },
      { date: "2026-11-17", kind: "comment", via: "cli", note: "latest" },
    ] as OwnerJob["history"];
    const html = renderToStaticMarkup(<JobDetail job={{ ...job, history }} />);
    expect(html).toContain("Comments");
    expect(html).toContain("A\nB");
    expect(html).not.toContain("gone");
    expect(html.indexOf("latest")).toBeLessThan(html.indexOf("A\nB"));
  });

  it("has no Comments heading when the job has none", () => {
    expect(renderToStaticMarkup(<JobDetail job={job} />)).not.toContain("Comments");
  });
});

