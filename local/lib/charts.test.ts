import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chartsFor } from "./charts";
import { ownerSources } from "./sources-for-page";
import type { LocalData } from "./types";

const job = (id: string, over: Record<string, unknown> = {}) => ({
  id, company: id, title: "VP", status: "found", score: null, score_band: null, found: "2026-10-01", applied_on: null, next_action: null, next_action_due: null, sources: [], ...over,
});
const data = (jobs: unknown[]) => ({ generated_at: "2026-10-21T00:00:00+00:00", jobs }) as unknown as LocalData;

describe("chartsFor by source", () => {
  it("counts every source word on every job, most first, like the export does for the hosted page", () => {
    const out = chartsFor(data([
      job("a", { sources: ["ats"] }),
      job("b", { sources: ["ats", "linkedin-alert"] }),
      job("c", { sources: ["linkedin-alert"] }),
      job("d", { sources: ["web-search"] }),
      job("e"),
    ]));
    expect(out.bySource).toEqual([
      { label: "ats", value: 2 },
      { label: "linkedin-alert", value: 2 },
      { label: "web-search", value: 1 },
    ]);
  });

  it("is empty when no job records a source", () => {
    expect(chartsFor(data([job("a")])).bySource).toEqual([]);
  });
});

describe("ownerSources (what the dashboard hands the shared view for the found-via chip)", () => {
  it("maps each job that has sources to its words, and leaves out the ones that have none", () => {
    expect(ownerSources(data([job("a", { sources: ["ats", "referral"] }), job("b")]))).toEqual({ a: ["ats", "referral"] });
  });

  it("is passed to the dashboard's view by the page", () => {
    const page = readFileSync(join(import.meta.dirname, "..", "app", "page.tsx"), "utf8");
    expect(page).toContain("sources={ownerSources(view.data)}");
  });
});
