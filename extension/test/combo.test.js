// combo.js: committing a react-select / typeahead option with keyboard events only (owner ruling 2026-11-28).
// The fake below behaves like the Greenhouse job board's react-select: typing filters the options (substring), the first
// shown option is the focused one, ArrowDown moves the focus, Enter picks the focused option, Escape closes the menu.
import { describe, expect, it } from "vitest";
import { loadPage } from "./helpers.js";

const LABEL = "If offered the role, what country would you be working from?";

function comboHtml({ id = "q1", label = LABEL, wrapper = false } = {}) {
  const input = `<input id="${id}" class="select__input" ${wrapper ? "" : 'role="combobox" aria-expanded="false"'} aria-labelledby="${id}-label" type="text" value="">`;
  const control = wrapper
    ? `<div class="select__control" role="combobox" aria-labelledby="${id}-label"><div class="select__value-container"><div class="select__placeholder">Select...</div><div class="select__input-container">${input}</div></div></div>`
    : `<div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div><div class="select__input-container">${input}</div></div></div>`;
  return `<div class="select__container"><label id="${id}-label" for="${id}">${label}<span>*</span></label><div class="select-shell">${control}</div></div>`;
}

const page = (body) => `<!doctype html><body><form>
  <label for="fn">First name</label><input id="fn" type="text">
  ${body}
</form></body>`;

/**
 * A react-select stand-in on the input with this id. opts: delayMs (render the menu that long after typing), focusMark
 * ("both" | "class" | "aria" | "none": how the focused option is shown), held (an option already committed).
 */
function fakeSelect(win, doc, id, options, opts = {}) {
  const input = doc.getElementById(id);
  const shell = input.closest(".select-shell");
  const valueBox = input.closest(".select__value-container");
  const mark = opts.focusMark ?? "both";
  const keys = [];
  let shown = [];
  let focus = -1;
  let menu = null;
  let committed = opts.held ?? null;

  function paintValue() {
    valueBox.querySelector(".select__single-value")?.remove();
    valueBox.querySelector(".select__placeholder").hidden = committed !== null;
    if (committed !== null) {
      const single = doc.createElement("div");
      single.className = "select__single-value";
      single.textContent = committed;
      valueBox.insertBefore(single, valueBox.firstChild);
    }
  }
  function close() {
    menu?.remove();
    menu = null;
    shown = [];
    focus = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-controls");
    input.setAttribute("aria-activedescendant", "");
  }
  function paintMenu() {
    menu?.remove();
    menu = doc.createElement("div");
    menu.className = "select__menu";
    const list = doc.createElement("div");
    list.setAttribute("role", "listbox");
    list.id = `${id}-listbox`;
    shown.forEach((text, i) => {
      const option = doc.createElement("div");
      option.setAttribute("role", "option");
      option.id = `${id}-option-${i}`;
      option.className = `select__option${opts.extraClass ? ` ${opts.extraClass}` : ""}${i === focus && (mark === "both" || mark === "class") ? " select__option--is-focused" : ""}`;
      option.textContent = text;
      list.appendChild(option);
    });
    menu.appendChild(list);
    shell.appendChild(menu);
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", list.id);
    input.setAttribute("aria-activedescendant", focus >= 0 && (mark === "both" || mark === "aria") ? `${id}-option-${focus}` : "");
  }
  input.addEventListener("input", () => {
    const typed = input.value.toLowerCase();
    const render = () => {
      if (input.value === "") return close();
      shown = options.filter((text) => text.toLowerCase().includes(typed));
      focus = shown.length ? 0 : -1;
      paintMenu();
    };
    if (opts.delayMs) win.setTimeout(render, opts.delayMs);
    else win.setTimeout(render, 0); // React renders after the event, not inside it
  });
  input.addEventListener("keydown", (event) => {
    keys.push(event.key);
    if (event.key === "ArrowDown" && shown.length) {
      focus = (focus + 1) % shown.length;
      paintMenu();
    } else if (event.key === "Enter" && focus >= 0 && !opts.ignoreEnter) {
      committed = shown[focus];
      input.value = "";
      close();
      paintValue();
    } else if (event.key === "Escape") close();
  });
  paintValue();
  return { keys, committed: () => committed, input };
}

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
  it("the Greenhouse dropdown scans as a typeahead and is filled with the exact option, by typing and Enter", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES);
    expect(field.widget).toBe("typeahead");
    const out = await jf.applyAll(doc, [comboItem(field)]);
    expect(out).toEqual({ filled: [field.id], skipped: [] });
    expect(fake.committed()).toBe("1 - United States");
    expect(fake.keys).toEqual(["Enter"]);
    expect(jf.readBack(doc, [field.id])[field.id]).toBe("1 - United States");
  });

  it("moves the highlight down to the exact option before Enter, never picking a substring match", async () => {
    const visas = ["Yes, but not one of the visas listed here", "No"];
    const { doc, jf, field, fake } = setup(comboHtml(), visas);
    const out = await jf.applyAll(doc, [comboItem(field, { value: "No", option_texts: ["No"] })]);
    expect(out.filled).toEqual([field.id]);
    expect(fake.committed()).toBe("No");
    expect(fake.keys).toEqual(["ArrowDown", "Enter"]);
  });

  it("tries the next option text when the first is not offered", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), ["Canada", "United States"]);
    const out = await jf.applyAll(doc, [comboItem(field)]);
    expect(out.filled).toEqual([field.id]);
    expect(fake.committed()).toBe("United States");
  });

  it("skips without pressing Enter when no option equals a planned text, and clears what it typed", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), ["United States of America", "Canada"]);
    const out = await jf.applyAll(doc, [comboItem(field, { option_texts: ["United States"] })]);
    expect(out.filled).toEqual([]);
    expect(out.skipped).toEqual([{ id: field.id, reason: "no option matches the planned answer" }]);
    expect(fake.committed()).toBeNull();
    expect(fake.keys).not.toContain("Enter");
    expect(fake.keys).toContain("Escape");
    expect(fake.input.value).toBe("");
  });

  it("waits for options that load late", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES, { delayMs: 250 });
    expect((await jf.applyAll(doc, [comboItem(field)])).filled).toEqual([field.id]);
    expect(fake.committed()).toBe("1 - United States");
  });

  it.each(["class", "aria"])("finds the highlighted option by its %s mark alone", async (focusMark) => {
    const { doc, jf, field, fake } = setup(comboHtml(), ["Yes", "No"], { focusMark });
    expect((await jf.applyAll(doc, [comboItem(field, { value: "No", option_texts: ["No"] })])).filled).toEqual([field.id]);
    expect(fake.committed()).toBe("No");
  });

  it("never presses Enter when it cannot tell which option is highlighted", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES, { focusMark: "none" });
    const out = await jf.applyAll(doc, [comboItem(field)]);
    expect(out.filled).toEqual([]);
    expect(fake.keys).not.toContain("Enter");
    expect(fake.committed()).toBeNull();
  });

  it("a page that ignores the Enter is reported as not kept, the typed text is cleared and the menu closed (advisor 2026-11-28)", async () => {
    const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES, { ignoreEnter: true });
    const out = await jf.applyAll(doc, [comboItem(field)]);
    expect(out.filled).toEqual([]);
    expect(out.skipped).toEqual([{ id: field.id, reason: "the dropdown did not keep the answer" }]);
    expect(fake.committed()).toBeNull();
    expect(fake.input.value).toBe("");
    expect(fake.keys).toEqual(["Enter", "Escape"]);
  });

  it("does not read a not-focused or unfocused class as the highlight (review F7)", async () => {
    for (const extraClass of ["select__option--not-focused", "option-unfocused", "not-focused"]) {
      const { doc, jf, field, fake } = setup(comboHtml(), COUNTRIES, { focusMark: "none", extraClass });
      expect((await jf.applyAll(doc, [comboItem(field)])).filled, extraClass).toEqual([]);
      expect(fake.keys, extraClass).not.toContain("Enter");
    }
  });

  it("leaves a different committed answer alone unless overwrite is set; the same answer counts as filled", async () => {
    let s = setup(comboHtml(), COUNTRIES, { held: "2 - Canada" });
    expect((await s.jf.applyAll(s.doc, [comboItem(s.field)])).skipped).toEqual([{ id: s.field.id, reason: "already-filled" }]);
    expect(s.fake.keys).toEqual([]);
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
