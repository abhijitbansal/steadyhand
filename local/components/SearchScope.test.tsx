import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SearchScopeView } from "@local/components/SearchScope";
import type { SearchScope } from "@local/lib/types";

const SCOPE: SearchScope = {
  criteria: [{ heading: "Titles", lines: ["Director, VP."] }, { heading: "Functions", lines: ["AI platform", "Developer platform"] }],
  companies: [
    { name: "Acme", tier: 1, board: true, why: "Frontier lab" },
    { name: "Bolt", tier: 3, board: false, why: null },
    { name: "Cove", tier: 1, board: true, why: null },
  ],
  unreadable: false,
};
const render = (scope: SearchScope) => renderToStaticMarkup(<SearchScopeView scope={scope} />);

describe("SearchScopeView", () => {
  it("shows every criteria heading and line", () => {
    const html = render(SCOPE);
    for (const text of ["Titles", "Director, VP.", "Functions", "AI platform", "Developer platform"]) expect(html).toContain(text);
  });

  it("counts the companies and groups them by tier", () => {
    const html = render(SCOPE);
    expect(html).toContain("Companies watched (3)");
    expect(html).toContain("Tier 1 (2)");
    expect(html).toContain("Tier 3 (1)");
    expect(html.indexOf("Acme")).toBeLessThan(html.indexOf("Bolt"));
  });

  it("marks a company with no job board and keeps the why as a title", () => {
    const html = render(SCOPE);
    expect(html).toContain("no board");
    expect(html).toContain('title="Frontier lab"');
  });

  it("says so when the company list cannot be read", () => {
    expect(render({ ...SCOPE, companies: [], unreadable: true })).toContain("could not be read");
  });

  it("says so when nothing is set up", () => {
    expect(render({ criteria: [], companies: [], unreadable: false })).toContain("No search criteria");
  });
});
