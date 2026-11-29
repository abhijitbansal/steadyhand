import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The stylesheet is the only place the row list's focus ring and hit areas live, so they are checked as text: a rule
// that clips the ring, or a target under 44px, fails here before anyone tabs through the page.
const css = readFileSync(join(import.meta.dirname, "..", "app", "globals.css"), "utf8");
const rule = (selector: string): string => {
  const at = css.split("\n").find((line) => line.startsWith(`${selector} {`));
  if (!at) throw new Error(`no rule for ${selector}`);
  return at;
};

describe("row list focus ring", () => {
  it("the list does not clip its children (overflow hidden would cut the ring off at the list edge)", () => {
    expect(rule(".mc .rows")).not.toMatch(/overflow\s*:\s*(hidden|clip|auto|scroll)/);
  });

  it("a row's stretched-link ring and a summary row's ring sit inside the row (negative outline offset)", () => {
    const line = css.split("\n").find((l) => l.includes(".mc .rows .stretch:focus-visible::after") && l.includes("outline-offset"));
    expect(line).toMatch(/outline-offset:\s*-\d+px/);
    expect(line).toContain(".mc .rows summary.row:focus-visible");
  });

  it("the first and last rows round their own corners so a hovered row stays inside the border", () => {
    expect(css).toMatch(/\.mc \.rows > li:first-child > \.row[^{]*\{[^}]*border-top-left-radius:\s*calc\(var\(--r-md\) - 1px\)/);
    expect(css).toMatch(/\.mc \.rows > li:last-child > \.row[^{]*\{[^}]*border-bottom-left-radius:\s*calc\(var\(--r-md\) - 1px\)/);
  });
});

describe("hit areas", () => {
  it("the case-study link is a 44px target", () => {
    expect(rule(".mc .case-link")).toContain("min-height: var(--hit)");
    expect(css).toContain("--hit: 44px");
  });
});
