import { describe, expect, it } from "vitest";
import { resolvePlanned, retargetRows } from "../src/plan-match.js";

const field = (id, label, widget = "text") => ({ id, label, widget });

describe("resolvePlanned: a planned field is the page's field with its widget and folded label, when that pair is unique on both sides", () => {
  const planned = [field("jf-1", "First name"), field("jf-2", "Phone"), field("jf-3", "Resume/CV", "file")];

  it("follows a field to its new id after a field was inserted above it", () => {
    const now = [field("jf-1", "Nickname"), field("jf-2", "First name"), field("jf-3", "Phone"), field("jf-4", "Resume/CV", "file")];
    const found = resolvePlanned(now, planned);
    expect([...found].map(([plannedId, current]) => [plannedId, current.id])).toEqual([["jf-1", "jf-2"], ["jf-2", "jf-3"], ["jf-3", "jf-4"]]);
  });

  it("folds case and spaces in the label, and tells the widgets apart", () => {
    const found = resolvePlanned([field("jf-9", "  first   NAME "), field("jf-8", "Phone", "textarea")], planned);
    expect(found.get("jf-1").id).toBe("jf-9");
    expect(found.has("jf-2")).toBe(false); // same label, other widget
  });

  it("a planned field that is no longer on the page has no entry", () => {
    expect(resolvePlanned([field("jf-1", "First name")], planned).has("jf-2")).toBe(false);
  });

  it("a pair repeated on the page now has no entry for either planned field", () => {
    const twice = [field("jf-1", "Company"), field("jf-2", "Company")];
    expect(resolvePlanned(twice, [field("jf-1", "Company"), field("jf-2", "Company")]).size).toBe(0);
    expect(resolvePlanned(twice, [field("jf-1", "Company")]).size).toBe(0);
  });

  it("a pair repeated in the plan but once on the page has no entry either", () => {
    expect(resolvePlanned([field("jf-1", "Company")], [field("jf-1", "Company"), field("jf-2", "Company")]).size).toBe(0);
  });

  it("no inventory, or a page with no fields, resolves nothing", () => {
    expect(resolvePlanned([field("jf-1", "First name")], undefined).size).toBe(0);
    expect(resolvePlanned(undefined, planned).size).toBe(0);
  });
});

describe("retargetRows", () => {
  it("gives each row the id its field has now and leaves out a row whose field is stale", () => {
    const planned = [field("jf-1", "First name"), field("jf-2", "Phone")];
    const now = [field("jf-1", "Nickname"), field("jf-2", "First name")];
    const rows = [{ id: "jf-1", action: "bank", key: "a" }, { id: "jf-2", action: "bank", key: "b" }];
    expect(retargetRows(rows, now, planned)).toEqual([{ id: "jf-2", action: "bank", key: "a" }]);
  });
});
