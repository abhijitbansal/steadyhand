import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PursuingFilterView, chipCounts, visibleItems, type PursuingItem } from "./PursuingFilter";

const item = (id: string, status: string): PursuingItem => ({ id, stage: status as PursuingItem["stage"], node: <li className="job-card">Company {id}</li> });
const items = [item("t1", "tailored"), item("p1", "pursue"), item("p2", "pursue")];

const render = (over: Partial<Parameters<typeof PursuingFilterView>[0]> = {}) =>
  renderToStaticMarkup(<PursuingFilterView items={items} selected="all" onSelect={() => {}} {...over} />);

describe("chip counts and filter", () => {
  it("counts each stage and filters the items by the chip, keeping their order", () => {
    expect(chipCounts(items)).toEqual({ all: 3, pursue: 2, draft: 0, tailored: 1 });
    expect(visibleItems(items, "all").map((i) => i.id)).toEqual(["t1", "p1", "p2"]);
    expect(visibleItems(items, "tailored").map((i) => i.id)).toEqual(["t1"]);
    expect(visibleItems(items, "pursue").map((i) => i.id)).toEqual(["p1", "p2"]);
  });

  it("an empty list counts zero everywhere", () => {
    expect(chipCounts([])).toEqual({ all: 0, pursue: 0, draft: 0, tailored: 0 });
  });
});

describe("PursuingFilterView", () => {
  it("with All selected shows every card and presses All", () => {
    const html = render();
    for (const id of ["t1", "p1", "p2"]) expect(html).toContain(`Company ${id}`);
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>All /);
  });

  it("with Docs ready selected it shows only tailored cards and presses that chip", () => {
    const html = render({ selected: "tailored" });
    expect(html).toContain("Company t1");
    expect(html).not.toContain("Company p1");
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Docs ready/);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>All/);
  });

  it("with Needs documents selected it shows only pursue cards", () => {
    const html = render({ selected: "pursue" });
    expect(html).not.toContain("Company t1");
    expect(html).toContain("Company p1");
    expect(html).toContain("Company p2");
  });

  it("with Draft ready shown and selected it shows only the drafted cards", () => {
    const html = render({ items: [...items, item("d1", "draft")], selected: "draft", showDrafts: true });
    expect(html).toContain("Company d1");
    expect(html).not.toContain("Company p1");
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Draft ready <span class="count">1<\/span>/);
  });

  it("a chip with no cards says so, while the counts stay", () => {
    const html = render({ items: [items[0]], selected: "pursue" });
    expect(html).toContain("Nothing in this stage.");
    expect(html).toMatch(/Needs documents <span class="count">0<\/span>/);
  });

  it("no cards at all shows the empty line", () => {
    expect(render({ items: [] })).toContain("Nothing is being pursued yet.");
  });

  it("every chip is a real button that names its press state", () => {
    const html = render();
    expect((html.match(/<button type="button" class="stage-chip" aria-pressed=/g) ?? []).length).toBe(3);
  });
});
