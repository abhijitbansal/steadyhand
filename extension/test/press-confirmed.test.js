// pressConfirmed: the one way the extension gives a legal answer, and only the one the applicant confirmed for this exact wording.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LABEL, comboHtml, fakeSelect } from "./fake-select.js";
import { loadPage } from "./helpers.js";

const RADIOS = `<fieldset id="f"><legend>Have you been convicted?</legend><label><input type="radio" name="s" id="ry">Yes</label><label><input type="radio" name="s" id="rn">No</label><label><input type="radio" name="s" id="rp">No, but pending</label></fieldset>`;
const YES_NO = `<div><label>I certify this is true</label><div role="group" id="g"><button id="y" type="button">Yes, I agree</button><button id="n" type="button">No</button></div></div>`;
const SELECT = `<label for="sel">At-will statement</label><select id="sel"><option value="">Select...</option><option>I agree</option><option>I agree in part</option></select>`;
const BOX = `<p>Employment is at will and may end at any time.</p><label><input type="checkbox" id="c">I agree</label>`;

/** The page with its scan; every click and change that reached it. `held`: with hold.js on and every question held. */
function setup(body, { held = false, url } = {}) {
  const page = loadPage(`<!doctype html><body><form id="form">${body}<button id="send">Submit application</button></form></body>`, { url });
  const { win, doc, jf } = page;
  const heard = [];
  if (held) win.eval(readFileSync(new URL("../src/hold.js", import.meta.url), "utf8"));
  for (const type of ["click", "change", "submit"]) doc.addEventListener(type, (event) => heard.push(`${type}:${event.target.id || event.target.tagName}`));
  doc.addEventListener("submit", (event) => event.preventDefault());
  const fields = jf.scanForm(doc);
  if (held) jf.hold.protect("s1", fields.map(({ label, widget }) => ({ label, widget, held: true })));
  const item = (label, over = {}) => {
    const field = fields.find((f) => f.label === label);
    return { id: field.id, label: field.label, widget: field.widget, action: "confirm", confirmed: true, question: jf.fullQuestion(doc, field.id), ...over };
  };
  return { ...page, heard, fields, item, el: (id) => doc.getElementById(id), go: (label, value, over) => jf.pressConfirmed(doc, item(label, over), value) };
}

describe.each([["without the hold", false], ["with the page held", true]])("pressConfirmed %s", (_name, held) => {
  it("picks the confirmed answer of a radio group", async () => {
    const p = setup(RADIOS, { held });
    expect(await p.go("Have you been convicted?", "No")).toBe("");
    expect(p.el("rn").checked).toBe(true);
    expect(p.heard).toContain("click:rn");
  });
  it("of a Yes / No button pair, a consent answer included", async () => {
    const p = setup(YES_NO, { held });
    p.el("y").addEventListener("click", () => p.el("y").setAttribute("aria-pressed", "true"));
    expect(await p.go("I certify this is true", "Yes, I agree")).toBe("");
    expect(p.heard).toEqual(["click:y"]);
  });
  it("of a select", async () => {
    const p = setup(SELECT, { held });
    expect(await p.go("At-will statement", "I agree")).toBe("");
    expect(p.el("sel").selectedIndex).toBe(1);
    expect(p.heard).toEqual(["change:sel"]);
  });
  it("of a list dropdown", async () => {
    const p = setup(comboHtml(), { held });
    const fake = fakeSelect(p.win, p.doc, "q1", ["Yes", "No"]);
    expect(await p.go(LABEL, "No")).toBe("");
    expect(fake.committed()).toBe("No");
  });
  it("ticks a lone checkbox for Yes, once", async () => {
    const p = setup(BOX, { held });
    expect(await p.go("I agree", "Yes")).toBe("");
    expect(p.el("c").checked).toBe(true);
    expect(await p.go("I agree", "Yes")).toBe("");
    expect(p.el("c").checked).toBe(true); // not ticked off again
    expect(p.heard.filter((one) => one === "click:c")).toHaveLength(1);
  });
  it("ticks a drawn checkbox (role=checkbox)", async () => {
    const p = setup('<button type="button" role="checkbox" aria-checked="false" aria-label="I certify" id="d"></button>', { held });
    p.el("d").addEventListener("click", () => p.el("d").setAttribute("aria-checked", "true"));
    expect(await p.go("I certify", "Yes")).toBe("");
    expect(p.heard).toEqual(["click:d"]);
  });
});

it("leaves the page held, and its own answer is no surprise to the hold", async () => {
  const p = setup(BOX + RADIOS, { held: true });
  await p.go("I agree", "Yes");
  expect(p.jf.hold.report().changed).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 1000)); // the moment the hold lets its press through is over
  p.el("c").click();
  expect(p.el("c").checked).toBe(true);
  p.el("ry").checked = true;
  expect(p.jf.hold.report().changed).toEqual(["Have you been convicted?"]);
});

describe("pressConfirmed refuses, and presses nothing", () => {
  const refuse = async (p, label, value, over) => {
    const reason = await p.go(label, value, over);
    expect(reason).not.toBe("");
    expect(p.heard).toEqual([]);
    return reason;
  };
  it("without confirmed: true, or with another action", async () => {
    for (const over of [{ confirmed: undefined }, { confirmed: "true" }, { action: "fill" }, { action: "copy" }]) await refuse(setup(RADIOS), "Have you been convicted?", "No", over);
  });
  it("when the wording the applicant saw is missing, or changed since", async () => {
    await refuse(setup(RADIOS), "Have you been convicted?", "No", { question: undefined });
    await refuse(setup(RADIOS), "Have you been convicted?", "No", { question: "" });
    const p = setup(BOX);
    const item = p.item("I agree");
    p.doc.querySelector("p").textContent = "You also agree to arbitration.";
    expect(await p.jf.pressConfirmed(p.doc, item, "Yes")).toMatch(/changed/);
    expect(p.el("c").checked).toBe(false);
  });
  it("an answer the question does not offer, without taking a near one", async () => {
    await refuse(setup(RADIOS), "Have you been convicted?", "No, never");
    await refuse(setup(YES_NO), "I certify this is true", "Yes");
    await refuse(setup(SELECT), "At-will statement", "agree");
    const p = setup(comboHtml());
    const fake = fakeSelect(p.win, p.doc, "q1", ["Yes", "No"]);
    expect(await p.go(LABEL, "Maybe")).not.toBe("");
    expect(fake.committed()).toBeFalsy();
    expect(p.el("q1").getAttribute("aria-expanded")).toBe("false"); // the list is closed again
  });
  it("a question too long to show whole, so nobody read it", async () => {
    const p = setup(`<label><input type="checkbox" id="c">I certify ${"x y ".repeat(1200)}</label>`);
    await refuse(p, p.fields[0].label, "Yes");
  });
  it("any value but Yes for a checkbox", async () => {
    for (const value of ["No", "I agree", "", null]) await refuse(setup(BOX), "I agree", value);
  });
  it("two options with the same words", async () => {
    await refuse(setup(RADIOS.replace("No, but pending", "No")), "Have you been convicted?", "No");
  });
  it("text, upload and typeahead fields", async () => {
    const p = setup('<label for="t">Type your name to sign</label><input id="t"><label for="u">City</label><input id="u" role="combobox">');
    await refuse(p, "Type your name to sign", "Yes");
    expect(await p.go("City", "Yes")).not.toBe(""); // it is opened to look, and offers nothing
    expect(p.el("u").value).toBe("");
  });
  it("an answer inside a link, a submit button, and a LinkedIn page", async () => {
    await refuse(setup(`<a href="/terms">${BOX}</a>`), "I agree", "Yes");
    const p = setup(YES_NO);
    const item = p.item("I certify this is true");
    p.el("y").setAttribute("type", "submit");
    expect(await p.jf.pressConfirmed(p.doc, item, "Yes, I agree")).not.toBe("");
    expect(p.heard).toEqual([]);
    const linkedin = setup(BOX, { url: "https://www.linkedin.com/jobs/view/1" });
    expect(await linkedin.jf.pressConfirmed(linkedin.doc, { id: "jf-1", label: "I agree", widget: "checkbox", action: "confirm", confirmed: true, question: "x" }, "Yes")).toBe("linkedin");
  });
});

it("says so when the page did not keep the answer", async () => {
  const p = setup(BOX);
  p.el("c").addEventListener("change", () => { p.el("c").checked = false; });
  expect(await p.go("I agree", "Yes")).toMatch(/did not keep/);
});
it("stops a page that answers the press by sending the form", async () => {
  const p = setup(BOX);
  p.el("c").addEventListener("change", () => p.el("form").requestSubmit());
  await p.go("I agree", "Yes");
  expect(p.heard).not.toContain("submit:form");
});

describe("fullQuestion: everything the applicant has to read", () => {
  const long = `I certify ${"that every statement here is true and ".repeat(20)}complete.`;
  it("gives a long question whole, and the scan says its label was cut", () => {
    const p = setup(`<label><input type="checkbox" id="c">${long}</label>${RADIOS}`);
    expect(p.fields[0].label).toHaveLength(500);
    expect(p.fields[0].cut).toBe(true);
    expect("cut" in p.fields[1]).toBe(false);
    expect(p.jf.fullQuestion(p.doc, p.fields[0].id)).toBe(long);
  });
  it("a label cut right after a space is still the same question, for a fill, a confirmed answer and the hold", async () => {
    const p = setup(`<label><input type="checkbox" id="c">I certify ${"x y ".repeat(200)}</label><label for="t">Describe ${"ab ".repeat(200)}</label><input id="t">`, { held: true });
    expect(p.fields.map((f) => f.label.endsWith(" "))).toContain(true);
    expect(await p.go(p.fields[0].label, "Yes")).toBe("");
    const text = p.fields[1];
    p.jf.hold.set("person", "");
    expect(p.jf.applyPlan(p.doc, [{ ...text, action: "fill", value: "hello" }]).filled).toEqual([text.id]);
    p.jf.hold.protect("s2", p.fields.map(({ label, widget }) => ({ label: label.trim(), widget, held: false })));
    expect(p.jf.hold.report().unsorted).toBe(0);
  });
  it("adds the statement printed above a box that only says I agree, and its help text", () => {
    const p = setup(BOX.replace('id="c"', 'id="c" aria-describedby="h"') + '<p id="h">Read it with care.</p>');
    expect(p.jf.fullQuestion(p.doc, p.fields[0].id)).toBe("I agree\nEmployment is at will and may end at any time.\nRead it with care.");
  });
  it("is empty for a question too long to show, an unknown id and a hidden field", () => {
    const p = setup(`<label><input type="checkbox" id="c">I certify ${"x y ".repeat(1200)}</label>${RADIOS}`);
    expect(p.jf.fullQuestion(p.doc, p.fields[0].id)).toBe("");
    expect(p.jf.fullQuestion(p.doc, "jf-99")).toBe("");
    p.el("f").hidden = true;
    expect(p.jf.fullQuestion(p.doc, p.fields[1].id)).toBe("");
  });
});

describe("reading the options of a dropdown while the page is held", () => {
  it.each([["before the questions are sorted", false], ["once they are", true]])("%s the list opens, is read and closes; nothing is picked", async (_name, sorted) => {
    const page = loadPage(`<!doctype html><body><form>${comboHtml()}</form></body>`);
    const { win, doc, jf } = page;
    const select = fakeSelect(win, doc, "q1", ["United States", "Canada"]);
    win.eval(readFileSync(new URL("../src/hold.js", import.meta.url), "utf8"));
    const [field] = jf.scanForm(doc);
    if (sorted) jf.hold.protect("s1", [{ label: field.label, widget: field.widget, held: true }]);
    expect((await jf.readOptions(doc, field)).options).toEqual(["United States", "Canada"]);
    expect(select.picks).toEqual([]);
    expect(doc.querySelector("[role=listbox]")).toBe(null);
  });
});
