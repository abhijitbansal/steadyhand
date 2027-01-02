// press.js: the one file that presses anything on an application page. Each refusal has its own test, because this is the boundary that keeps
// Submit, links, checkboxes and another field's buttons out of reach.
import { describe, expect, it } from "vitest";
import { LABEL, comboHtml, fakeSelect } from "./fake-select.js";
import { loadPage } from "./helpers.js";

const YES_NO = (attrs = 'type="button"') => `<div><label>Relocate?</label><div role="group" id="g"><button id="y" ${attrs}>Yes</button><button id="n" ${attrs}>No</button></div></div>`;
const RADIOS = `<fieldset id="f"><legend>Sponsorship?</legend><label><input type="radio" name="s" id="ry" value="y">Yes</label><label><input type="radio" name="s" id="rn" value="n">No</label></fieldset>`;

/** The page, its fields, and every click that reached it. */
function setup(body, opts) {
  const page = loadPage(`<!doctype html><body><form id="form">${body}<button id="send">Submit application</button></form></body>`, opts);
  const clicks = [];
  const submits = [];
  page.doc.addEventListener("click", (event) => clicks.push(event.target.id || event.target.tagName), true);
  page.doc.addEventListener("submit", (event) => { submits.push(event.target.id); event.preventDefault(); });
  const fields = page.jf.scanForm(page.doc);
  const item = (label, over = {}) => ({ ...fields.find((f) => f.label === label), action: "fill", value: "", ...over });
  return { ...page, clicks, submits, fields, item, el: (id) => page.doc.getElementById(id) };
}

describe("pressOption: what it presses", () => {
  it("a radio of the planned field, which a page listening for clicks then hears", () => {
    const { jf, doc, item, el, clicks } = setup(RADIOS);
    expect(jf.pressOption(doc, item("Sponsorship?"), el("rn"))).toBe("");
    expect(el("rn").checked).toBe(true);
    expect(clicks).toEqual(["rn"]);
  });
  it("a button of the planned option group", () => {
    const { jf, doc, item, el, clicks, submits } = setup(YES_NO());
    expect(jf.pressOption(doc, item("Relocate?"), el("n"))).toBe("");
    expect(clicks).toEqual(["n"]);
    expect(submits).toEqual([]);
  });
  it("an option in the planned dropdown's own list", async () => {
    const { jf, doc, win, item } = setup(comboHtml());
    const fake = fakeSelect(win, doc, "q1", ["Yes", "No"]);
    const options = await jf.openList(doc, item(LABEL));
    expect(options.map((o) => o.textContent)).toEqual(["Yes", "No"]);
    expect(jf.pressOption(doc, item(LABEL), options[1])).toBe("");
    expect(fake.committed()).toBe("No");
  });
});

describe("pressOption: what it refuses", () => {
  const refused = (page, item, el) => {
    const reason = page.jf.pressOption(page.doc, item, el);
    expect(reason).not.toBe("");
    expect(page.clicks).toEqual([]);
    expect(page.submits).toEqual([]);
    return reason;
  };
  it("the Submit button, whatever field the plan names", () => {
    const page = setup(RADIOS + YES_NO());
    refused(page, page.item("Sponsorship?"), page.el("send"));
    refused(page, page.item("Relocate?"), page.el("send"));
  });
  it("another field's option", () => {
    const page = setup(RADIOS + YES_NO());
    refused(page, page.item("Sponsorship?"), page.el("y"));
    refused(page, page.item("Relocate?"), page.el("ry"));
  });
  it("an option button that would send the form: a <button> with no type is a submit button", () => {
    const page = setup(YES_NO(""));
    expect(refused(page, page.item("Relocate?"), page.el("y"))).toMatch(/send the form/);
  });
  it.each(["reset", "submit"])("an option button of type %s added after the scan", (type) => {
    const page = setup(YES_NO());
    page.el("y").setAttribute("type", type);
    refused(page, page.item("Relocate?"), page.el("y"));
  });
  it("a checkbox, even inside the planned group", () => {
    const page = setup(YES_NO().replace("</div></div>", '<input type="checkbox" id="c"></div></div>'));
    refused(page, page.item("Relocate?"), page.el("c"));
  });
  it("anything inside a link, and a link", () => {
    const page = setup(`<div><label>Relocate?</label><div role="group"><a href="https://example.test/x" id="a"><button type="button" id="y">Yes</button></a><button type="button">No</button></div></div>`);
    refused(page, page.item("Relocate?"), page.el("y"));
    refused(page, page.item("Relocate?"), page.el("a"));
  });
  it("an option whose text says submit, apply or next", () => {
    const page = setup(YES_NO());
    page.el("y").textContent = "Submit application";
    refused(page, page.item("Relocate?"), page.el("y"));
  });
  it("a field whose question changed since the scan, or an item that is not a fill", () => {
    const page = setup(RADIOS);
    refused(page, page.item("Sponsorship?", { label: "Something else" }), page.el("ry"));
    refused(page, page.item("Sponsorship?", { action: "copy" }), page.el("ry"));
  });
  it("a disabled or hidden option", () => {
    const page = setup(RADIOS + YES_NO());
    page.el("ry").disabled = true;
    page.el("n").style.display = "none";
    refused(page, page.item("Sponsorship?"), page.el("ry"));
    refused(page, page.item("Relocate?"), page.el("n"));
  });
  it("everything on a LinkedIn page", async () => {
    const page = setup(RADIOS + comboHtml(), { url: "https://www.linkedin.com/jobs/view/1" });
    const fake = fakeSelect(page.win, page.doc, "q1", ["Yes"]);
    expect(refused(page, page.item("Sponsorship?"), page.el("ry"))).toBe("linkedin");
    expect(await page.jf.openList(page.doc, page.item(LABEL))).toEqual([]);
    expect((await page.jf.readOptions(page.doc, page.item(LABEL))).options).toBeNull();
    expect(fake.opened()).toBe(0);
  });
  it("an option of another dropdown's list", async () => {
    const page = setup(comboHtml() + comboHtml({ id: "q2", label: "Second?" }));
    fakeSelect(page.win, page.doc, "q1", ["Yes"]);
    const second = fakeSelect(page.win, page.doc, "q2", ["Yes"]);
    const [option] = await page.jf.openList(page.doc, page.item("Second?"));
    page.clicks.length = 0;
    refused(page, page.item(LABEL), option);
    expect(second.committed()).toBeNull();
  });
});

describe("openList and readOptions", () => {
  it("a button that opens a list elsewhere on the page (Workday): the list that appeared is its own", async () => {
    const page = setup(`<ul role="listbox" id="old"><li role="option">Old</li></ul><label for="b">State</label><button type="button" id="b" aria-haspopup="listbox">Select One</button>`);
    page.el("b").addEventListener("click", () => {
      const list = page.doc.createElement("ul");
      list.setAttribute("role", "listbox");
      list.innerHTML = '<li role="option">Michigan</li><li role="option">Ohio</li>';
      page.doc.body.append(list);
    });
    const options = await page.jf.openList(page.doc, page.item("State"));
    expect(options.map((o) => o.textContent)).toEqual(["Michigan", "Ohio"]);
  });
  it("a dropdown whose opener is a submit button is not opened", async () => {
    const page = setup(`<label for="b">State</label><button id="b" aria-haspopup="listbox">Select One</button>`);
    expect(await page.jf.openList(page.doc, page.item("State"))).toEqual([]);
    expect(page.clicks).toEqual([]);
  });
  it("readOptions lists the options, closes the list and changes nothing", async () => {
    const page = setup(comboHtml());
    const fake = fakeSelect(page.win, page.doc, "q1", ["Yes", "No"], { held: "Yes" });
    expect((await page.jf.readOptions(page.doc, page.item(LABEL))).options).toEqual(["Yes", "No"]);
    expect(fake.isOpen()).toBe(false);
    expect(fake.committed()).toBe("Yes");
    expect(fake.picks).toEqual([]);
    expect(fake.input.value).toBe("");
  });
  it("readOptions answers null for an empty list, one that loads as you type, one over 200 options, and a plain field", async () => {
    const page = setup(comboHtml() + comboHtml({ id: "q2", label: "Long?" }) + '<label for="t">Name</label><input id="t">');
    fakeSelect(page.win, page.doc, "q1", ["Yes"], { remote: true });
    fakeSelect(page.win, page.doc, "q2", Array.from({ length: 201 }, (_, i) => `Option ${i}`));
    expect((await page.jf.readOptions(page.doc, page.item(LABEL))).options).toBeNull();
    expect((await page.jf.readOptions(page.doc, page.item("Long?"))).options).toBeNull();
    expect((await page.jf.readOptions(page.doc, page.item("Name"))).options).toBeNull();
  });
});

describe("a form that tries to send itself while it is being filled", () => {
  it("is stopped, and the result says so; afterwards the page's own Submit works again", async () => {
    const page = setup(RADIOS);
    page.el("rn").addEventListener("change", () => page.el("form").dispatchEvent(new page.win.Event("submit", { bubbles: true, cancelable: true })));
    const out = await page.jf.applyAll(page.doc, [page.item("Sponsorship?", { value: "No", chosen_option: "No" })]);
    expect(out.submitStopped).toBe(true);
    expect(page.submits).toEqual([]);
    page.el("send").click();
    expect(page.submits).toEqual(["form"]);
  });
});

describe("Yes / No buttons through applyPlan and readBack", () => {
  const pressed = (page) => page.doc.querySelectorAll("#g button").forEach((b) => b.addEventListener("click", () => {
    page.doc.querySelectorAll("#g button").forEach((other) => other.setAttribute("aria-pressed", String(other === b)));
  }));
  it("presses the planned option, reads it back, and leaves a different answer alone unless overwriting", () => {
    const page = setup(YES_NO('type="button" aria-pressed="false"'));
    pressed(page);
    const plan = (text) => [page.item("Relocate?", { chosen_option: text })];
    const { id } = page.item("Relocate?");
    expect(page.jf.readBack(page.doc, [id])[id]).toBe("");
    expect(page.jf.applyPlan(page.doc, plan("No"))).toEqual({ filled: [id], skipped: [] });
    expect(page.jf.readBack(page.doc, [id])[id]).toBe("No");
    expect(page.jf.applyPlan(page.doc, plan("Yes")).skipped).toEqual([{ id, reason: "already-filled" }]);
    expect(page.jf.applyPlan(page.doc, plan("Yes"), { overwrite: true }).filled).toEqual([id]);
    expect(page.jf.readBack(page.doc, [id])[id]).toBe("Yes");
    page.clicks.length = 0;
    expect(page.jf.applyPlan(page.doc, plan("Yes")).filled).toEqual([id]); // the same answer: pressing again could switch it off
    expect(page.clicks).toEqual([]);
  });
  it("reads a group that marks its answer with a class only", () => {
    const page = setup(YES_NO());
    page.el("y").className = "_option_1 _active_2";
    page.el("n").className = "_option_1 inactive";
    const { id } = page.item("Relocate?");
    expect(page.jf.readBack(page.doc, [id])[id]).toBe("Yes");
  });
});
