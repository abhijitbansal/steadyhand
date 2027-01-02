// press-hardening.test.js: markup that could turn one press into another.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { INJECT_FILES, loadPage } from "./helpers.js";

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function open(body) {
  const page = loadPage(`<!doctype html><body>${body}</body>`);
  const submits = [];
  page.doc.addEventListener("submit", (event) => { submits.push(event.target.id || "form"); event.preventDefault(); });
  const fields = page.jf.scanForm(page.doc);
  const item = (label, over = {}) => {
    const field = fields.find((one) => one.label === label);
    if (!field) throw new Error(`no field ${label}: ${JSON.stringify(fields)}`);
    return { ...field, action: "fill", value: "", ...over };
  };
  return { ...page, submits, fields, item, el: (id) => page.doc.getElementById(id), read: (one) => page.jf.readBack(page.doc, [one.id])[one.id] };
}

/** A button that opens a list after `ms`; pressing an option writes it on the button. */
function opensLate(page, button, ms, texts) {
  button.addEventListener("click", () => page.win.setTimeout(() => {
    const list = page.doc.createElement("ul");
    list.setAttribute("role", "listbox");
    for (const text of texts) {
      const option = page.doc.createElement("li");
      option.setAttribute("role", "option");
      option.textContent = text;
      option.addEventListener("click", () => { button.textContent = text; list.remove(); });
      list.append(option);
    }
    page.doc.body.append(list);
  }, ms));
}

const YES_NO = (yes = "", no = "") => `<form id="f"><div><label>Relocate?</label><div role="group"><button type="button" id="y" ${yes}>Yes</button><button type="button" id="n" ${no}>No</button></div></div></form>`;

describe("a press reaches one control only", () => {
  const LIST = (target) => `<form id="f"><input type="checkbox" id="agree"><button id="send">Submit application</button><label for="q">Country</label>
    <input id="q" role="combobox" aria-controls="lb"><label for="${target}"><div role="listbox" id="lb"><div role="option" id="o">Canada</div></div></label></form>`;

  it.each(["agree", "send"])("an option inside the label of #%s is refused", (target) => {
    const page = open(LIST(target));
    expect(page.jf.pressOption(page.doc, page.item("Country"), page.el("o"))).toBe("pressing it would press another control too");
    expect(page.el("agree").checked).toBe(false);
    expect(page.submits).toEqual([]);
  });

  it("an option inside its own field's label is pressed", () => {
    const page = open(LIST("q"));
    expect(page.jf.pressOption(page.doc, page.item("Country"), page.el("o"))).toBe("");
  });

  it.each([["agree", '<input type="checkbox" id="agree">'], ["send", '<button id="send">Submit application</button>']])("a dropdown inside the label of #%s is never opened", async (target, control) => {
    const page = open(`<form id="f">${control}<label for="${target}"><div role="combobox">Pick</div></label></form>`);
    const field = page.fields.find((one) => one.widget === "react-select");
    expect((await page.jf.readOptions(page.doc, field)).options).toBeNull();
    expect(page.win.__jf.pressOption(page.doc, { ...field, action: "fill", value: "x" }, page.doc.querySelector("[role=combobox]"))).toBe("pressing it would press another control too");
    expect(page.submits).toEqual([]);
    expect(page.el("agree")?.checked ?? false).toBe(false);
  });

  it.each(["checkbox", "switch"])("buttons with role=%s are checkboxes, never options", (role) => {
    const page = open(`<form><fieldset><legend>How did you hear?</legend><button type="button" role="${role}" aria-label="LinkedIn" id="a"></button><button type="button" role="${role}" aria-label="I agree to the terms"></button></fieldset></form>`);
    expect(page.fields.map((field) => [field.label, field.widget])).toEqual([["LinkedIn", "checkbox"], ["I agree to the terms", "checkbox"]]);
    expect(page.jf.pressOption(page.doc, { ...page.fields[0], action: "fill", value: "x" }, page.el("a"))).not.toBe("");
  });

  it("a button that turns into a submit button under the press is not clicked", () => {
    const page = open(YES_NO());
    page.el("y").addEventListener("mousedown", () => { page.el("y").type = "submit"; });
    expect(page.jf.pressOption(page.doc, page.item("Relocate?"), page.el("y"))).toBe("pressing it could send the form");
    expect(page.submits).toEqual([]);
  });

  it("an aria-label that says submit is refused whatever the visible text says", () => {
    const page = open(YES_NO());
    page.el("y").setAttribute("aria-label", "Submit application");
    expect(page.jf.pressOption(page.doc, page.item("Relocate?"), page.el("y"))).not.toBe("");
  });

  it("buttons that send or go back, in other languages too, are no options", () => {
    const page = open('<form><fieldset><legend>Bewerbung</legend><button type="button">Zurück</button><button type="button">Absenden</button></fieldset></form>');
    expect(page.fields).toEqual([]);
  });
});

describe("a list belongs to one dropdown", () => {
  it("a list that loads late is not taken by the next dropdown", async () => {
    const page = open('<form><button type="button" id="a" aria-haspopup="listbox" aria-label="Need sponsorship?">Select</button><button type="button" id="b" aria-haspopup="listbox" aria-label="Authorized to work?">Select</button></form>');
    opensLate(page, page.el("a"), 1700, ["Yes", "No"]);
    opensLate(page, page.el("b"), 900, ["Yes", "No"]);
    await page.jf.applyAll(page.doc, [page.item("Need sponsorship?", { option_texts: ["No"] }), page.item("Authorized to work?", { option_texts: ["Yes"] })]);
    expect(page.el("a").textContent).toBe("Select");
  });

  it("aria-controls that names a box around another field's list is not followed", () => {
    const page = open(`<form><label for="q1">Country</label><input id="q1" role="combobox" aria-controls="menus"><label for="q2">Need sponsorship?</label><input id="q2" role="combobox" aria-controls="l2">
      <div id="menus"><div role="listbox" id="l2"><div role="option" id="o">Yes</div></div></div></form>`);
    expect(page.jf.pressOption(page.doc, page.item("Country"), page.el("o"))).toBe("that is not an answer option of this field");
    expect(page.jf.pressOption(page.doc, page.item("Need sponsorship?"), page.el("o"))).toBe("");
  });
});

describe("a slow list is never used for the next question", () => {
  const TWO = (second) => `<form><div><label id="la">Need sponsorship?</label><button type="button" id="a" aria-haspopup="listbox" aria-labelledby="la"></button></div>
    <div><label id="lb">Willing to relocate?</label><button type="button" id="b" aria-haspopup="listbox" aria-labelledby="lb" ${second}></button></div></form>`;

  it("when the next dropdown says that its own is open", async () => {
    const page = open(TWO('aria-expanded="false"'));
    opensLate(page, page.el("a"), 1700, ["Yes", "No"]);
    page.el("b").addEventListener("click", () => page.el("b").setAttribute("aria-expanded", "true"));
    opensLate(page, page.el("b"), 900, ["Yes", "No"]);
    await page.jf.applyAll(page.doc, [page.item("Need sponsorship?", { option_texts: ["No"] }), page.item("Willing to relocate?", { option_texts: ["Yes"] })]);
    expect(page.el("a").textContent).not.toBe("Yes");
  }, 15000);
});

describe("a dropdown that is open and still loading", () => {
  it("keeps its late list, when both say aria-expanded and one does not close on Escape", async () => {
    const page = open(`<form><div><label id="la">Need sponsorship?</label><button type="button" id="a" aria-haspopup="listbox" aria-labelledby="la" aria-expanded="false"></button></div>
      <div><label id="lb">Willing to relocate?</label><button type="button" id="b" aria-haspopup="listbox" aria-labelledby="lb" aria-expanded="false"></button></div></form>`);
    for (const id of ["a", "b"]) page.el(id).addEventListener("click", () => page.el(id).setAttribute("aria-expanded", "true"));
    opensLate(page, page.el("a"), 700, ["Yes", "No"]);
    opensLate(page, page.el("b"), 900, ["Yes", "No"]);
    await page.jf.applyAll(page.doc, [page.item("Need sponsorship?", { option_texts: ["No"] }), page.item("Willing to relocate?", { option_texts: ["Yes"] })]);
    expect(page.el("a").textContent).not.toBe("Yes");
    expect(page.el("b").textContent).not.toBe("No");
  }, 15000);
});

describe("a late list that is drawn before its options", () => {
  it("is not used for the next question, though the page ignores Escape while it is empty", async () => {
    const page = open(`<form><div><label id="la">Need sponsorship?</label><button type="button" id="a" aria-haspopup="listbox" aria-labelledby="la" aria-expanded="false"></button></div>
      <div><label id="lb">Willing to relocate?</label><button type="button" id="b" aria-haspopup="listbox" aria-labelledby="lb" aria-expanded="false"></button></div></form>`);
    for (const id of ["a", "b"]) page.el(id).addEventListener("click", () => page.el(id).setAttribute("aria-expanded", "true"));
    page.el("a").addEventListener("click", () => page.win.setTimeout(() => {
      const list = page.doc.createElement("ul");
      list.setAttribute("role", "listbox");
      page.doc.body.append(list);
      page.win.setTimeout(() => {
        for (const text of ["Yes", "No"]) {
          const option = page.doc.createElement("li");
          option.setAttribute("role", "option");
          option.textContent = text;
          option.addEventListener("click", () => { page.el("a").textContent = text; });
          list.append(option);
        }
      }, 250);
    }, 700));
    opensLate(page, page.el("b"), 300, ["Yes", "No"]);
    await page.jf.applyAll(page.doc, [page.item("Need sponsorship?", { option_texts: ["No"] }), page.item("Willing to relocate?", { option_texts: ["Yes"] })]);
    expect(page.el("a").textContent).not.toBe("Yes");
  }, 15000);
});

describe("an answer that gives a consent is the applicant's", () => {
  it("an opinion on a scale is not a consent, and a consent in a select is not set", async () => {
    const page = open(`<form><div><label>I work well alone</label><div role="group"><button type="button" id="y">Agree</button><button type="button">Strongly agree</button></div></div>
      <label for="s">Talent pool</label><select id="s"><option value="">Select</option><option>I agree</option><option>Later</option></select></form>`);
    expect(page.jf.pressOption(page.doc, { ...page.fields[0], action: "fill", value: "x" }, page.el("y"))).toBe("");
    const out = await page.jf.applyAll(page.doc, [page.item("Talent pool", { value: "I agree", chosen_option: "I agree", option_texts: ["I agree"] })]);
    expect(out.skipped[0].reason).toContain("consent");
    expect(page.el("s").value).toBe("");
  });

  it.each(["Please contact me first", "Email me", "Yes, I understand and can do that", "Yes, I have read it", "Accepted offer", "I would accept one now"])("%s is an ordinary answer", (words) => {
    const page = open(`<form><div><label>Your situation today</label><div role="group"><button type="button" id="y">${words}</button><button type="button">Something else</button></div></div></form>`);
    expect(page.jf.pressOption(page.doc, { ...page.fields[0], action: "fill", value: "x" }, page.el("y"))).toBe("");
  });

  it.each(["I agree", "Yes, I consent", "I do not agree", "I certify this is true", "I have read and agree", "Yes. I agree", "✓ I agree", "I don’t agree", "Accept all", "Opt in", "Yes, you may text me", "Agreed", "Acknowledged", "Accept", "I give my permission", "Yes, keep me on file", "Yes, I have read the privacy policy"])("%s is never pressed, whatever the question is called", (words) => {
    const page = open(`<form><div><label>Data retention</label><div role="group"><button type="button" id="y">${words}</button><button type="button">Later</button></div></div></form>`);
    let presses = 0;
    page.el("y").addEventListener("click", () => { presses += 1; });
    expect(page.jf.pressOption(page.doc, { ...page.fields[0], action: "fill", value: "x" }, page.el("y"))).toBe("that answer is a consent: give it yourself");
    expect(presses).toBe(0);
  });
});

describe("an answer that is there is not replaced", () => {
  it("a plain-box dropdown is read, and kept", async () => {
    const page = open('<form><div id="c" role="combobox" aria-haspopup="listbox" aria-label="Country">Canada</div></form>');
    opensLate(page, page.el("c"), 0, ["Canada", "United States"]);
    const item = page.item("Country", { option_texts: ["United States"] });
    expect(page.read(item)).toBe("Canada");
    expect((await page.jf.applyAll(page.doc, [item])).skipped).toEqual([{ id: item.id, reason: "already-filled" }]);
    expect(page.el("c").textContent).toBe("Canada");
  });

  it("a dropdown that shows a text the scripts cannot place is left alone without overwrite", async () => {
    const page = open('<form><div class="row"><div class="box"><span class="x1">Canada</span><input role="combobox" aria-label="Country"></div></div></form>');
    const item = page.item("Country", { option_texts: ["United States"] });
    expect((await page.jf.applyAll(page.doc, [item])).skipped).toEqual([{ id: item.id, reason: page.jf.CANNOT_TELL }]);
  });

  it("data-state is read on option buttons", async () => {
    const page = open(YES_NO('data-state="off"', 'data-state="on"'));
    const item = page.item("Relocate?", { chosen_option: "Yes" });
    expect(page.read(item)).toBe("No");
    expect((await page.jf.applyAll(page.doc, [item])).skipped).toEqual([{ id: item.id, reason: "already-filled" }]);
  });

  it("a class every button has is not an answer", async () => {
    const page = open(YES_NO('class="btn-active"', 'class="btn-active"'));
    const item = page.item("Relocate?", { chosen_option: "Yes" });
    expect(page.read(item)).toBe("");
    expect(await page.jf.applyAll(page.doc, [item])).toMatchObject({ filled: [], skipped: [{ id: item.id, reason: page.jf.CANNOT_TELL }] });
  });

  it("a press that shows in a way the scripts cannot read is not repeated", async () => {
    const page = open(YES_NO());
    let on = false;
    page.el("y").addEventListener("click", () => { on = !on; page.el("y").style.color = on ? "red" : ""; });
    const item = page.item("Relocate?", { chosen_option: "Yes" });
    await page.jf.applyAll(page.doc, [item]);
    await page.jf.applyAll(page.doc, [item]);
    expect(on).toBe(true);
  });

  it("only a dial code counts as the short form of an option", async () => {
    const page = open('<form><div><label for="q">Place</label><div><span></span><input id="q" role="combobox" aria-controls="lb"></div></div><div role="listbox" id="lb"><div role="option">Mexico</div><div role="option" id="o">New Mexico</div></div></form>');
    page.el("o").addEventListener("click", () => { Object.assign(page.doc.querySelector("span"), { className: "single-value", textContent: "Mexico" }); page.el("lb").remove(); });
    const item = page.item("Place", { option_texts: ["New Mexico"] });
    expect((await page.jf.applyAll(page.doc, [item])).filled).toEqual([]);
    expect(page.read(item)).toBe("Mexico");
  });

  it("the country behind a dial code is forgotten once the applicant uses the dropdown", async () => {
    const page = open('<form><div><label for="q">Country</label><div><span></span><input id="q" role="combobox" aria-controls="lb"></div></div><div role="listbox" id="lb"><div role="option" id="o">United States +1</div></div></form>');
    page.el("o").addEventListener("click", () => { Object.assign(page.doc.querySelector("span"), { className: "single-value", textContent: "+1" }); page.el("lb").remove(); });
    const item = page.item("Country", { option_texts: ["United States"] });
    expect((await page.jf.applyAll(page.doc, [item])).filled).toEqual([item.id]);
    expect(page.read(item)).toBe("United States");
    page.el("q").dispatchEvent(new page.win.MouseEvent("mousedown", { bubbles: true }));
    expect(page.read(item)).toBe("+1");
  });
});

describe("nothing is sent while the extension works", () => {
  it("reading the options holds a submit, and says so", async () => {
    const page = open('<form id="f"><button type="button" id="b" aria-haspopup="listbox" aria-label="State">Pick</button></form>');
    page.el("b").addEventListener("click", () => page.el("f").requestSubmit());
    expect(await page.jf.readOptions(page.doc, page.item("State"))).toMatchObject({ submitStopped: true });
    expect(page.submits).toEqual([]);
    page.el("f").requestSubmit(); // the applicant's own
    expect(page.submits).toEqual(["f"]);
  });

  it("an answer that changes while its list is open is reported", async () => {
    const page = open('<form><button type="button" id="b" aria-haspopup="listbox" aria-label="State">Ohio</button></form>');
    page.el("b").addEventListener("click", () => { page.el("b").textContent = "Texas"; });
    expect(await page.jf.readOptions(page.doc, page.item("State"))).toMatchObject({ changed: true });
  });

  it("a form sent shortly after the last press is still held", async () => {
    const page = open(YES_NO());
    page.el("y").addEventListener("click", () => page.win.setTimeout(() => page.el("f").requestSubmit(), 30));
    expect(await page.jf.applyAll(page.doc, [page.item("Relocate?", { chosen_option: "Yes" })])).toMatchObject({ submitStopped: true });
    await later(60);
    expect(page.submits).toEqual([]);
  });

  it("the hold is released when the fill fails", async () => {
    const page = open(YES_NO());
    page.jf.applyPlan = () => { throw new Error("boom"); };
    await expect(page.jf.applyAll(page.doc, [page.item("Relocate?", { chosen_option: "Yes" })])).rejects.toThrow("boom");
    page.el("f").requestSubmit();
    expect(page.submits).toEqual(["f"]);
  });

  it("a second fill is refused while the first still runs", async () => {
    const page = open(YES_NO());
    const item = page.item("Relocate?", { chosen_option: "Yes" });
    const [first, second] = await Promise.all([page.jf.applyAll(page.doc, [item]), page.jf.applyAll(page.doc, [item])]);
    expect(first.filled).toEqual([item.id]);
    expect(second).toEqual({ filled: [], skipped: [{ id: item.id, reason: "another fill is still running on this page" }] });
  });
});

/** What page.js does before every call. */
const injectAgain = (page) => { for (const file of INJECT_FILES) page.win.eval(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8")); };
const popup = (label, extra = "") => `<div><button type="button" aria-haspopup="listbox" aria-label="${label}" ${extra}>Select</button></div>`;
const named = (page, label) => page.doc.querySelector(`[aria-label="${label}"]`);

describe("several dropdowns in a row", () => {
  it("a late list is not read as the next dropdown's, across two injections", async () => {
    const page = open(`<form>${popup("Notice period")}${popup("Work style")}</form>`);
    opensLate(page, named(page, "Notice period"), 1700, ["One week", "Two weeks"]);
    const first = await page.jf.readOptions(page.doc, page.item("Notice period"));
    injectAgain(page);
    const second = await page.jf.readOptions(page.doc, page.item("Work style"));
    expect([first.options, second.options]).toEqual([null, null]);
  });

  it("one that never shows a list does not stop the ones after it", async () => {
    const labels = ["Broken", "One", "Two", "Three"];
    const page = open(`<form>${labels.map((label) => popup(label)).join("")}</form>`);
    for (const label of labels.slice(1)) opensLate(page, named(page, label), 0, ["Yes", "No"]);
    const out = await page.jf.applyAll(page.doc, labels.map((label) => page.item(label, { option_texts: ["Yes"] })));
    expect(out.filled).toEqual(labels.slice(1).map((label) => page.item(label).id));
  }, 15_000);

  it("one that says it is open gets its list at once, after a broken one", async () => {
    const page = open(`<form>${popup("Broken")}${popup("One", 'aria-expanded="false"')}</form>`);
    const one = named(page, "One");
    one.addEventListener("click", () => one.setAttribute("aria-expanded", "true"));
    opensLate(page, one, 0, ["Yes", "No"]);
    const item = page.item("One", { option_texts: ["Yes"] });
    one.addEventListener("click", () => page.win.setTimeout(() => page.doc.querySelector("li").addEventListener("click", () => one.setAttribute("aria-expanded", "false")), 5));
    const out = await page.jf.applyAll(page.doc, [page.item("Broken", { option_texts: ["Yes"] }), item]);
    expect(out.filled).toEqual([item.id]);
  });
});

/** A dropdown that hides the page from screen readers while its list is open (Radix, MUI). `closesOn`: where it hears Escape. */
function modal(closesOn) {
  const page = open('<div id="root"><form><button type="button" role="combobox" aria-expanded="false" aria-haspopup="listbox" aria-label="Office">Select</button></form></div>');
  const root = page.el("root");
  const trigger = named(page, "Office");
  const close = () => { page.doc.querySelector("[role=listbox]")?.remove(); root.removeAttribute("aria-hidden"); trigger.setAttribute("aria-expanded", "false"); };
  trigger.addEventListener("click", () => {
    const list = page.doc.createElement("div");
    list.setAttribute("role", "listbox");
    list.innerHTML = '<div role="option">Detroit</div><div role="option">Chicago</div>';
    for (const option of list.children) option.addEventListener("click", () => { trigger.textContent = option.textContent; close(); });
    page.doc.body.append(list);
    root.setAttribute("aria-hidden", "true");
    trigger.setAttribute("aria-expanded", "true");
    (closesOn === "list" ? list : page.doc).addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
  });
  return { ...page, root, trigger };
}

describe("a dropdown that hides the rest of the page while it is open", () => {
  it.each(["document", "list"])("is filled, and read and closed again (Escape heard on the %s)", async (closesOn) => {
    const page = modal(closesOn);
    const item = page.item("Office", { option_texts: ["Chicago"] });
    expect((await page.jf.readOptions(page.doc, item)).options).toEqual(["Detroit", "Chicago"]);
    expect(page.root.hasAttribute("aria-hidden")).toBe(false);
    injectAgain(page);
    expect((await page.jf.applyAll(page.doc, [item])).filled).toEqual([item.id]);
    expect(page.trigger.textContent).toBe("Chicago");
  });
});

describe("the page changes under the press", () => {
  it.each([["the option", (page) => { page.el("y").textContent = "I agree"; }], ["the question", (page) => { page.doc.querySelector("label").textContent = "I agree to the terms"; }]])("%s renamed on mousedown is not clicked", (_name, rename) => {
    const page = open(YES_NO());
    let clicks = 0;
    page.el("y").addEventListener("mousedown", () => rename(page));
    page.el("y").addEventListener("click", () => { clicks += 1; });
    expect(page.jf.pressOption(page.doc, page.item("Relocate?", { chosen_option: "Yes" }), page.el("y"))).not.toBe("");
    expect(clicks).toBe(0);
  });
});

describe("the submit hold lasts past the last press", () => {
  const sendsAfter = (page, el, type, ms) => el.addEventListener(type, () => page.win.setTimeout(() => page.el("f").requestSubmit(), ms));

  it("after a press that was not kept, a text field, and the last list", async () => {
    const page = open('<form id="f"><button type="button" aria-haspopup="listbox" aria-label="State">Select</button><input aria-label="Name" id="name"></form>');
    page.win.__jf.HOLD_MS = 400;
    sendsAfter(page, page.el("name"), "change", 300);
    expect(await page.jf.applyAll(page.doc, [page.item("Name", { value: "Jordan" })])).toMatchObject({ submitStopped: true });
    page.win.setTimeout(() => page.el("f").requestSubmit(), 30);
    expect(await page.jf.settle(page.doc)).toBe(true);
    expect(page.submits).toEqual([]);
  });
});

describe("reading the lists and filling never run together", () => {
  it("a reading that starts during a fill opens nothing", async () => {
    const page = open(`<form>${popup("State")}<input aria-label="Name"></form>`);
    let opened = 0;
    named(page, "State").addEventListener("click", () => { opened += 1; });
    const fill = page.jf.applyAll(page.doc, [page.item("Name", { value: "Jordan" })]);
    expect((await page.jf.readOptions(page.doc, page.item("State"))).options).toBeNull();
    await fill;
    expect(opened).toBe(0);
    expect(page.jf.running).toBe(false);
  });
});
