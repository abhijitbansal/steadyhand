// combo.js: committing a react-select / typeahead option by opening the list and pressing the exact option.
// The fake (fake-select.js) behaves like the Greenhouse job board's react-select: typing filters the options (substring), the first
// shown option is the focused one, Enter would pick the focused option, a click picks the clicked one, Escape closes the menu.
import { describe, expect, it } from "vitest";
import { LABEL, comboHtml, fakeSelect } from "./fake-select.js";
import { loadPage } from "./helpers.js";

const page = (body) => `<!doctype html><body><form>
  <label for="fn">First name</label><input id="fn" type="text">
  ${body}
</form></body>`;

function setup(body, options, opts) {
  const loaded = loadPage(page(body));
  const fields = loaded.jf.scanForm(loaded.doc);
  const field = fields.find((f) => f.label === (opts?.label ?? LABEL));
  const fake = fakeSelect(loaded.win, loaded.doc, opts?.id ?? "q1", options, opts);
  return { ...loaded, fields, field, fake };
}

const comboItem = (field, over = {}) => ({
  id: field.id, label: field.label, widget: field.widget, action: "fill", key: "work-country", value: "United States",
  chosen_option: null, option_texts: ["1 - United States", "United States"], reason: "", ...over,
});

const COUNTRIES = ["1 - United States", "2 - Canada", "3 - United Kingdom", "4 - Other"];

describe("applyAll: dropdowns that list their options only when opened", () => {
  it("the Greenhouse dropdown scans as a typeahead and is filled with the exact option, by pressing it; no key is sent", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES);
    expect(field.widget).toBe("typeahead");
    const out = await jf.applyAll(doc, [comboItem(field)]);
    expect(out).toEqual({ filled: [field.id], skipped: [] });
    expect(fake.committed()).toBe("1 - United States");
    expect(fake.picks).toEqual(["1 - United States"]);
    expect(fake.keys).toEqual([]);
    expect(jf.readBack(doc, [field.id])[field.id]).toBe("1 - United States");
  });

  it("presses the exact option, never a substring match", async () => {
    const visas = ["Yes, but not one of the visas listed here", "No"];
    const { doc, jf, field, fake } = setup(comboHtml(), visas);
    const out = await jf.applyAll(doc, [comboItem(field, { value: "No", option_texts: ["No"] })]);
    expect(out.filled).toEqual([field.id]);
    expect(fake.committed()).toBe("No");
    expect(fake.picks).toEqual(["No"]);
  });

  it("tries the next option text when the first is not offered", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), ["Canada", "United States"]);
    const out = await jf.applyAll(doc, [comboItem(field)]);
    expect(out.filled).toEqual([field.id]);
    expect(fake.committed()).toBe("United States");
  });

  it("presses nothing when no option equals a planned text, and clears what it typed", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), ["United States of America", "Canada"]);
    const out = await jf.applyAll(doc, [comboItem(field, { option_texts: ["United States"] })]);
    expect(out.filled).toEqual([]);
    expect(out.skipped).toEqual([{ id: field.id, reason: "no option matches the planned answer" }]);
    expect(fake.committed()).toBeNull();
    expect(fake.picks).toEqual([]);
    expect(fake.keys).toEqual(["Escape"]);
    expect(fake.input.value).toBe("");
  });

  it("waits for options that load late", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES, { delayMs: 250 });
    expect((await jf.applyAll(doc, [comboItem(field)])).filled).toEqual([field.id]);
    expect(fake.committed()).toBe("1 - United States");
  });

  it("types only to make a list load, then presses the exact option it lists", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES, { remote: true });
    expect((await jf.applyAll(doc, [comboItem(field)])).filled).toEqual([field.id]);
    expect(fake.picks).toEqual(["1 - United States"]);
    expect(fake.keys).toEqual([]);
  });

  it("a page that ignores the press is reported as not kept, and the list is closed", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES, { ignorePick: true });
    const out = await jf.applyAll(doc, [comboItem(field)]);
    expect(out).toEqual({ filled: [], skipped: [{ id: field.id, reason: "the dropdown did not keep the answer" }] });
    expect(fake.committed()).toBeNull();
    expect(fake.input.value).toBe("");
    expect(fake.isOpen()).toBe(false);
  });

  it("a phone's country list: the dial code is not part of the name, and the page showing only the code still reads back as the country", async () => {
    const dial = ["United States +1", "Canada +1", "United States Minor Outlying Islands +246"];
    const draw = (text) => ({ text: `+${text.split("+")[1]}`, flag: text.split(" +")[0] });
    const { doc, jf, field, fake } = setup(comboHtml(), dial, { draw });
    expect((await jf.applyAll(doc, [comboItem(field, { option_texts: ["United States"] })])).filled).toEqual([field.id]);
    expect(fake.committed()).toBe("United States +1");
    expect(jf.readBack(doc, [field.id])[field.id]).toBe("United States");
    fake.pick("Canada +1"); // the applicant's own change, shown as the same "+1" under another flag
    expect(jf.readBack(doc, [field.id])[field.id]).toBe("+1");
  });

  it("a page that answers the press with another option is reported as not kept", async () => {
    const { doc, jf, field } = setup(comboHtml(), COUNTRIES, { draw: () => ({ text: "4 - Other", flag: "" }) });
    expect((await jf.applyAll(doc, [comboItem(field)])).skipped).toEqual([{ id: field.id, reason: "the dropdown did not keep the answer" }]);
  });

  it("a list that takes several answers gets one while it is empty, and is left alone once it holds another", async () => {
    let s = setup(comboHtml(), COUNTRIES, { multi: true });
    expect((await s.jf.applyAll(s.doc, [comboItem(s.field)])).filled).toEqual([s.field.id]);
    expect(s.jf.readBack(s.doc, [s.field.id])[s.field.id]).toBe("1 - United States");
    s = setup(comboHtml(), COUNTRIES, { multi: true, held: "4 - Other" });
    const out = await s.jf.applyAll(s.doc, [comboItem(s.field)], { overwrite: true });
    expect(out.skipped).toEqual([{ id: s.field.id, reason: "this list takes several answers and already holds one: change it yourself" }]);
    expect(s.fake.picks).toEqual([]);
  });

  it("leaves a different committed answer alone unless overwrite is set; the same answer counts as filled", async () => {
    let s = setup(comboHtml(), COUNTRIES, { held: "2 - Canada" });
    expect((await s.jf.applyAll(s.doc, [comboItem(s.field)])).skipped).toEqual([{ id: s.field.id, reason: "already-filled" }]);
    expect(s.fake.opened()).toBe(0);
    expect((await s.jf.applyAll(s.doc, [comboItem(s.field)], { overwrite: true })).filled).toEqual([s.field.id]);
    expect(s.fake.committed()).toBe("1 - United States");
    s = setup(comboHtml(), COUNTRIES, { held: "1 - United States" });
    expect((await s.jf.applyAll(s.doc, [comboItem(s.field)])).filled).toEqual([s.field.id]);
    expect(s.fake.keys).toEqual([]);
  });

  it("refuses a stale item (the question changed) and a plan that names the wrong widget, touching nothing", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES);
    const out = await jf.applyAll(doc, [comboItem(field, { label: "Something else" }), comboItem(field, { widget: "react-select" })]);
    expect(out.filled).toEqual([]);
    expect(out.skipped.map((s) => s.reason)).toEqual(["stale-field", "stale-field"]);
    expect(fake.keys).toEqual([]);
  });

  it("does nothing for a copy, suggest or manual item, or one with no option text", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES);
    const out = await jf.applyAll(doc, [
      comboItem(field, { action: "copy", option_texts: null }),
      comboItem(field, { option_texts: [], value: "", chosen_option: null }),
    ]);
    expect(out.filled).toEqual([]);
    expect(fake.keys).toEqual([]);
    expect(fake.input.value).toBe("");
  });

  it("fills the plain fields and the dropdowns of one plan", async () => {
    const { doc, jf, field, fields, fake } = setup(comboHtml(), COUNTRIES);
    const first = fields.find((f) => f.label === "First name");
    const out = await jf.applyAll(doc, [
      { id: first.id, label: first.label, widget: "text", action: "fill", key: "first-name", value: "Jordan", chosen_option: null, option_texts: null, reason: "" },
      comboItem(field),
    ]);
    expect(out.filled.sort()).toEqual([first.id, field.id].sort());
    expect(doc.getElementById("fn").value).toBe("Jordan");
    expect(fake.committed()).toBe("1 - United States");
  });

  it("fills a react-select whose wrapper carries role=combobox", async () => {
    const { doc, jf, field, fake } = setup(comboHtml({ wrapper: true }), COUNTRIES);
    expect(field.widget).toBe("react-select");
    expect((await jf.applyAll(doc, [comboItem(field)])).filled).toEqual([field.id]);
    expect(fake.committed()).toBe("1 - United States");
  });

  it("writes nothing on a LinkedIn page", async () => {
    const loaded = loadPage(page(comboHtml()), { url: "https://www.linkedin.com/jobs/view/1" });
    const field = loaded.jf.scanForm(loaded.doc).find((f) => f.label === LABEL);
    const fake = fakeSelect(loaded.win, loaded.doc, "q1", COUNTRIES);
    const out = await loaded.jf.applyAll(loaded.doc, [comboItem(field)]);
    expect(out.filled).toEqual([]);
    expect(out.skipped).toEqual([{ id: field.id, reason: "linkedin" }]);
    expect(fake.keys).toEqual([]);
  });

  it("applyPlan on its own still never fills a dropdown", () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES);
    const out = jf.applyPlan(doc, [comboItem(field)]);
    expect(out.filled).toEqual([]);
    expect(fake.keys).toEqual([]);
  });
});
