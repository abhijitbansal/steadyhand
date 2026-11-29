import { describe, expect, it } from "vitest";
import { loadPage } from "./helpers.js";

// applyPlan writes to the page, so it checks the host itself: the panel's own LinkedIn refusal is not the only guard.

const FORM = `<!doctype html><body><form>
  <label for="fn">First name</label><input id="fn" type="text">
  <label for="em">Email</label><input id="em" type="email">
</form></body>`;

function onHost(url) {
  const page = loadPage(FORM, { url });
  const fields = page.jf.scanForm(page.doc);
  const id = (label) => fields.find((f) => f.label === label).id;
  const item = (label, value) => ({ id: id(label), label, widget: "text", action: "fill", key: "k", value, chosen_option: null, reason: "" });
  return { ...page, id, item };
}

describe("applyPlan on LinkedIn", () => {
  it.each(["https://www.linkedin.com/jobs/view/1", "https://linkedin.cn/x", "https://de.linkedin.com/y", "https://www.linkedin.com./jobs/view/1", "https://linkedin.de/jobs/view/1", "https://lnkd.in/abc", "https://media.licdn.com/x"])("%s: nothing is written, every item is skipped with a reason", (url) => {
    const { doc, jf, id, item } = onHost(url);
    const out = jf.applyPlan(doc, [item("First name", "Jordan"), item("Email", "a@b.test")], { overwrite: true });
    expect(out.filled).toEqual([]);
    expect(out.skipped).toEqual([
      { id: id("First name"), reason: "linkedin" },
      { id: id("Email"), reason: "linkedin" },
    ]);
    expect(doc.getElementById("fn").value).toBe("");
    expect(doc.getElementById("em").value).toBe("");
  });

  it("an ordinary host is unaffected, even with linkedin in its path", () => {
    const { doc, jf, id, item } = onHost("https://boards.example.test/linkedin.com/jobs/1");
    expect(jf.applyPlan(doc, [item("First name", "Jordan")]).filled).toEqual([id("First name")]);
  });
});
