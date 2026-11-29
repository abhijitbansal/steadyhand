import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Facts } from "@local/components/JobSections";

const job = {
  id: "2026-10-12-acme-ai-vp", company: "Acme AI", title: "VP Engineering", status: "scored", score: 80, score_band: "high",
  found: "2026-10-12", applied_on: null, next_action: null, next_action_due: null, location: null, remote: null,
  apply_method: null, apply_url: null, ats: null, comp_posted: null, sources: ["ats", "linkedin-alert"],
};
const render = (over: Record<string, unknown> = {}) => renderToStaticMarkup(<Facts job={{ ...job, ...over } as never} />);

describe("Facts", () => {
  it("shows Found via with every source label and the date", () => {
    const html = render();
    expect(html).toContain("<dt>Found via</dt>");
    expect(html).toContain("Auto search (company job board), LinkedIn job alert");
    expect(html).toContain("2026-10-12");
  });

  it("words an unknown source with the raw word and shows a dash when none is recorded", () => {
    expect(render({ sources: ["carrier-pigeon"] })).toContain("carrier-pigeon");
    const none = render({ sources: [], found: null });
    expect(none).toContain("<dt>Found via</dt><dd>–</dd>");
  });
});
