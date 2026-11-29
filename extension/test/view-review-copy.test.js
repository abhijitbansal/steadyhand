// A dropdown the fill skipped keeps its answer within reach: offersCopy gives its row a Copy button (advisor 2026-11-28).
import { describe, expect, it } from "vitest";
import { offersCopy } from "../src/view-review.js";

const item = (over) => ({ id: "jf-1", label: "Q", widget: "react-select", action: "fill", key: "work-country", ...over });

describe("offersCopy", () => {
  it("copy and suggested rows with a key", () => {
    expect(offersCopy(item({ action: "copy" }), [])).toBe(true);
    expect(offersCopy(item({ action: "suggest" }), [])).toBe(true);
  });
  it("a react-select or typeahead fill the page skipped", () => {
    for (const widget of ["react-select", "typeahead"]) expect(offersCopy(item({ widget }), [{ id: "jf-1", reason: "no option matches the planned answer" }])).toBe(true);
  });
  it("not a dropdown fill that went in, not a plain field fill, not a manual row, never without a key", () => {
    expect(offersCopy(item({}), [])).toBe(false);
    expect(offersCopy(item({ widget: "text" }), [{ id: "jf-1", reason: "x" }])).toBe(false);
    expect(offersCopy(item({ action: "manual" }), [{ id: "jf-1", reason: "x" }])).toBe(false);
    expect(offersCopy(item({ action: "copy", key: null }), [])).toBe(false);
  });
});
