// held.test.js: which texts on a dropdown or a Yes / No group are an answer, and which are not. Both mistakes cost something: an answer taken for
// nothing is overwritten, and a help text taken for an answer leaves the field empty.
import { describe, expect, it } from "vitest";
import { loadPage } from "./helpers.js";

const open = (body) => {
  const page = loadPage(`<!doctype html><body><form>${body}</form></body>`);
  const fields = page.jf.scanForm(page.doc);
  return { ...page, fields, fill: (field, over) => page.jf.applyAll(page.doc, [{ ...field, action: "fill", value: "", ...over }]), read: (field) => page.jf.readBack(page.doc, [field.id])[field.id] };
};
const button = (text, attributes = "") => `<div><label id="l">How did you hear about us?</label><button type="button" aria-haspopup="listbox" aria-labelledby="l" ${attributes}>${text}</button></div>`;

describe("the words of a dropdown button", () => {
  it.each(["Search engine", "Search firm", "Search ads", "Search (Google, Bing)", "Search online", "Pick up", "Select Health", "Enter the workforce", "Type of visa: H1B", "TypeScript", "Please contact me first", "Selective schools", "Choose not to say", "Pickup truck", "Type 2"])("%s is an answer", async (text) => {
    const page = open(button(text));
    expect(page.read(page.fields[0])).toBe(text);
    expect((await page.fill(page.fields[0], { option_texts: ["LinkedIn"] })).skipped[0].reason).toBe("already-filled");
  });

  it.each(["Select", "Select...", "Select one", "Select an option", "Please select", "Choose one of the options", "Search…", "Start typing", "-- None --", "No selection"])("%s is not", (text) => {
    const page = open(button(text));
    expect(page.read(page.fields[0])).toBe("");
  });

  it.each([
    ["Where are you based?", "Select a location"], ["University", "Select a school"], ["How did you hear about us?", "Select source"], ["Highest degree", "Select degree level"], ["Countries", "Select country"],
    ["Country", "Please select your country of residence"], ["Notice period", "Choose a duration"], ["Country", "Search countries"], ["Country", "Search for a country"], ["Where are you based?", "Search countries"], ["How did you hear about us?", "Select Source"], ["Education level", "Select Degree"], ["Remote?", "Select Yes/No"], ["Which office?", "Choose Location"], ["Phone", "Select one (optional)"],
    ["Country", "- Select -"], ["Country", "Click to select"], ["Country", "Make a selection"], ["Country", "Bitte wählen"],
  ])("%s / %s is empty, is filled and is not recorded as an answer", (label, words) => {
    const page = open(button(words).replace("How did you hear about us?", label));
    expect(page.read(page.fields[0])).toBe("");
    expect(page.jf.holdsUnread(page.doc.querySelector("button"))).toBe(false);
  });

  it("Type 2 is an answer to a question about a type", () => {
    const page = open(button("Type 2 diabetes").replace("How did you hear about us?", "Diabetes type"));
    expect(page.read(page.fields[0])).toBe("Type 2 diabetes");
  });

  it("a placeholder may repeat the question, and Radix marks it", () => {
    const country = open('<div><label id="l">Country of residence</label><button type="button" aria-haspopup="listbox" aria-labelledby="l">Select country</button></div>');
    expect(country.read(country.fields[0])).toBe("");
    const radix = open(button("Your source", "data-placeholder"));
    expect(radix.read(radix.fields[0])).toBe("");
  });
});

const box = (inside, outside = "") => `<div class="f"><div class="c"><div class="v">${inside}</div><input role="combobox" id="q" aria-describedby="d"></div>${outside}</div>`;
const named = (inside) => box(inside).replace("<input", '<input aria-label="Country"');
const unread = (body) => {
  const page = open(body);
  return page.jf.holdsUnread(page.doc.querySelector("[role=combobox]"));
};

describe("text around an empty dropdown", () => {
  it.each([
    ["its question in a class label", `<div class="field-label">Country</div>${box("")}`],
    ["its question beside it", `<div><label for="q">Country</label>${box("")}</div>`],
    ["help text", box("", '<p>Used for tax forms.</p>')],
    ["described help", box("", '<div id="d">Used for tax forms.</div>')],
    ["an error", box("", '<div class="field-error">This field is required</div>')],
    ["a counter", box("", "<div>0 / 1 chosen</div>")],
    ["a placeholder without a class", box("Select...")],
    ["an arrow button", box("", '<button type="button" aria-label="Toggle flyout">v</button>')],
    ["an arrow glyph", box("", "<span>▾</span>")],
    ["an icon word", box("", "<span>arrow_drop_down</span>")],
    ["the word Optional", box("", "<span>Optional</span>")],
    ["a hidden id", box("", '<input type="hidden" name="question_id" value="812">')],
    ["a hidden field type", box("", '<input type="hidden" name="field_type" value="dropdown">')],
    ["a hidden form id", box("", '<input type="hidden" name="form_id" value="77">')],
    ["a hidden template (Lever)", box("", '<input type="hidden" name="cards[4f1c][baseTemplate]" value="{}x">')],
    ["an empty hidden input", box("", '<input type="hidden" name="country" value="">')],
  ])("%s is no answer", (_name, body) => expect(unread(body)).toBe(false));

  it.each([
    ["an answer beside the label", '<div><label for="q">Country</label><span>Canada</span><input role="combobox" id="q"></div>'],
    ["a chip drawn as a button", box('<button type="button">Canada</button>')],
    ["an answer in a paragraph", named("<p>Canada</p>")],
    ["an answer in a hidden country_id", box("", '<input type="hidden" name="job[country_id]" value="12">')],
    ["a chip named like a search", box('<button type="button">Search engine</button>')],
    ["a chip that can be removed", box('<button type="button" aria-label="Remove Canada">Canada</button>')],
    ["a chip that starts with a button word", box('<button type="button">More than 5 years</button>')],
    ["an answer in a wrapper with an error class", `<div class="f has-error"><div class="c"><div class="v">Canada</div><input role="combobox" id="q" aria-label="Country"></div></div>`],
    ["an answer that looks like a counter", named("3 of 5 days in the office")],
    ["a selected item in a list", box('<ul role="listbox"><li role="option" aria-selected="true">Canada</li><li role="option">Peru</li></ul>')],
    ["an answer three levels up", `<div class="w"><span>Canada</span>${box("").replace("<input", '<input aria-label="Country"')}</div>`],
    ["an answer only in a hidden input", box("", '<input type="hidden" name="country" value="CA">')],
  ])("%s is one", (_name, body) => expect(unread(body)).toBe(true));
});

describe("a Yes / No group", () => {
  const group = (yes, no) => `<div><label>Need sponsorship?</label><div role="group"><button type="button" ${yes}>Yes</button><button type="button" ${no}>No</button></div></div>`;
  const pressed = async (body) => {
    const page = open(body);
    let presses = 0;
    for (const one of page.doc.querySelectorAll("button")) one.addEventListener("click", () => { presses += 1; });
    const out = await page.fill(page.fields[0], { chosen_option: "Yes" });
    return { presses, reason: out.skipped[0]?.reason, cannotTell: page.jf.CANNOT_TELL };
  };

  it.each([
    ["an unknown class", 'class="opt"', 'class="opt css-1x9"'],
    ["a style", "", 'style="background:navy"'],
    ["an unknown attribute", "", 'data-chosen="true"'],
    ["a variant", 'data-variant="outline"', 'data-variant="solid"'],
    ["a yes or no state", 'data-selected="no"', 'data-selected="yes"'],
    ["a spoken word", "", 'aria-label="No, selected"'],
  ])("one button that stands out by %s is left alone", async (_name, yes, no) => {
    const { presses, reason, cannotTell } = await pressed(group(yes, no));
    expect([presses, reason]).toEqual([0, cannotTell]);
  });

  it("isSelected in camel case is read", async () => {
    expect(await pressed(group('class="opt"', 'class="opt isSelected"'))).toMatchObject({ presses: 0, reason: "already-filled" });
  });

  it.each([
    ["the same look", 'class="opt"', 'class="opt"'],
    ["a class for the place in the row", 'class="opt btn-first"', 'class="opt btn-last"'],
    ["a class for its own text", 'class="opt opt-yes" data-value="yes" id="a"', 'class="opt opt-no" data-value="no" id="b"'],
    ["roving tabindex", 'tabindex="0"', 'tabindex="-1"'],
  ])("%s is an unused group", async (_name, yes, no) => expect((await pressed(group(yes, no))).presses).toBe(1));
});
