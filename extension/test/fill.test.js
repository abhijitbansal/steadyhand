import { describe, expect, it, vi } from "vitest";
import { loadPage } from "./helpers.js";

const FORM = `<!doctype html><body><form id="f">
  <label for="fn">First name</label><input id="fn" type="text">
  <label for="em">Email</label><input id="em" type="email">
  <label for="bio">Bio</label><textarea id="bio"></textarea>
  <label for="co">Country</label><select id="co"><option value="">Select...</option><option value="us">United&nbsp;States </option><option value="ca">Canada</option></select>
  <fieldset><legend>Sponsorship?</legend><label><input type="radio" name="sp" value="y"> Yes</label><label><input type="radio" name="sp" value="n"> No</label></fieldset>
  <label><input type="checkbox" id="sms"> Texts</label>
  <label for="cv">CV</label><input type="file" id="cv">
  <button type="button" id="b1">Attach</button>
  <button id="b2">Continue</button>
  <input type="submit" id="sub" value="Submit">
</form></body>`;

let lastFields = [];
function setup(html = FORM) {
  const page = loadPage(html);
  const fields = page.jf.scanForm(page.doc);
  lastFields = fields;
  const id = (label) => fields.find((f) => f.label === label).id;
  return { ...page, fields, id };
}
/** A plan item as the server echoes it: the scanned label for that id (a stale-field check compares it). */
const fillItem = (id, widget, over = {}) => ({ id, label: lastFields.find((f) => f.id === id)?.label ?? "L", widget, action: "fill", key: "k", value: null, chosen_option: null, reason: "", ...over });

describe("applyPlan: text and textarea", () => {
  it("fills text with the native setter and input, change, blur events", () => {
    const { win, doc, jf, id } = setup();
    const el = doc.getElementById("fn");
    // React-style value tracker: an own property on the node that swallows direct assignments.
    const tracked = [];
    let held = "";
    Object.defineProperty(el, "value", { configurable: true, get: () => held, set: (v) => { tracked.push(v); } });
    const proto = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
    const events = [];
    for (const type of ["input", "change", "blur"]) el.addEventListener(type, () => events.push([type, proto.get.call(el)]));
    const out = jf.applyPlan(doc, [fillItem(id("First name"), "text", { value: "Jordan" })]);
    expect(out.filled).toEqual([id("First name")]);
    expect(tracked).toEqual([]); // the instance setter (React's tracker) was bypassed
    expect(events).toEqual([["input", "Jordan"], ["change", "Jordan"], ["blur", "Jordan"]]);
    expect(proto.get.call(el)).toBe("Jordan");
  });
  it("bubbles input and change so delegated listeners see them", () => {
    const { doc, jf, id } = setup();
    const seen = [];
    doc.addEventListener("input", (e) => seen.push(e.type));
    doc.addEventListener("change", (e) => seen.push(e.type));
    jf.applyPlan(doc, [fillItem(id("Email"), "text", { value: "a@b.test" })]);
    expect(seen).toEqual(["input", "change"]);
  });
  it("fills a textarea", () => {
    const { doc, jf, id } = setup();
    expect(jf.applyPlan(doc, [fillItem(id("Bio"), "textarea", { value: "Line one\nLine two" })]).filled).toEqual([id("Bio")]);
    expect(doc.getElementById("bio").value).toBe("Line one\nLine two");
  });
  it("skips an empty or non-string value", () => {
    const { doc, jf, id } = setup();
    const out = jf.applyPlan(doc, [fillItem(id("Bio"), "textarea", { value: "" }), fillItem(id("Email"), "text", { value: 5 })]);
    expect(out.filled).toEqual([]);
    expect(out.skipped.map((s) => s.id)).toEqual([id("Bio"), id("Email")]);
  });
});

describe("applyPlan: select", () => {
  it("matches option text by folded text (case, whitespace, NBSP) and fires events", () => {
    const { doc, jf, id } = setup();
    const events = [];
    const sel = doc.getElementById("co");
    for (const t of ["input", "change", "blur"]) sel.addEventListener(t, () => events.push(t));
    const out = jf.applyPlan(doc, [fillItem(id("Country"), "select", { value: "x", chosen_option: "  UNITED states" })]);
    expect(out.filled).toEqual([id("Country")]);
    expect(sel.value).toBe("us");
    expect(events).toEqual(["input", "change", "blur"]);
  });
  it("tries chosen_option first, then value", () => {
    const { doc, jf, id } = setup();
    jf.applyPlan(doc, [fillItem(id("Country"), "select", { value: "Canada", chosen_option: "United States" })]);
    expect(doc.getElementById("co").value).toBe("us");
    const second = setup();
    second.jf.applyPlan(second.doc, [fillItem(second.id("Country"), "select", { value: "canada", chosen_option: null })]);
    expect(second.doc.getElementById("co").value).toBe("ca");
  });
  it("skips when no option matches, and never picks a disabled option", () => {
    const { doc, jf, id } = setup(`<select aria-label="S"><option value="">-</option><option disabled>Only</option></select>`);
    const out = jf.applyPlan(doc, [fillItem(id("S"), "select", { value: "Only" }), fillItem("jf-1", "select", { value: "Nope" })]);
    expect(out.filled).toEqual([]);
    expect(out.skipped[0].reason).toMatch(/option/);
  });
  it("does not fill a multi-select", () => {
    const { doc, jf, id } = setup(`<select multiple aria-label="M"><option>a</option><option>b</option></select>`);
    expect(jf.applyPlan(doc, [fillItem(id("M"), "select", { value: "a" })]).filled).toEqual([]);
  });
});

describe("applyPlan: radio", () => {
  it("presses the radio with that option label once, so the page hears one click, input and change", () => {
    const { win, doc, jf, id } = setup();
    const click = vi.spyOn(win.HTMLElement.prototype, "click");
    const clickEvents = [];
    const events = [];
    const [yes, no] = doc.querySelectorAll('input[name="sp"]');
    for (const r of [yes, no]) { r.addEventListener("click", () => clickEvents.push("click")); r.addEventListener("change", () => events.push("change")); r.addEventListener("input", () => events.push("input")); }
    const out = jf.applyPlan(doc, [fillItem(id("Sponsorship?"), "radio", { value: "No", chosen_option: " no " })]);
    expect(out.filled).toEqual([id("Sponsorship?")]);
    expect(no.checked).toBe(true);
    expect(yes.checked).toBe(false);
    expect(events).toEqual(["input", "change"]);
    expect(click).toHaveBeenCalledTimes(1);
    expect(clickEvents).toEqual(["click"]);
  });
  it("skips when no radio has that label", () => {
    const { doc, jf, id } = setup();
    const out = jf.applyPlan(doc, [fillItem(id("Sponsorship?"), "radio", { value: "Maybe" })]);
    expect(out.filled).toEqual([]);
    expect(doc.querySelectorAll('input[name="sp"]:checked').length).toBe(0);
  });
  it("does not touch a disabled radio", () => {
    const { doc, jf, id } = setup(`<fieldset><legend>Q</legend><label><input type="radio" name="q"> A</label></fieldset>`);
    const planned = [fillItem(id("Q"), "radio", { value: "A" })];
    doc.querySelector("input[name=q]").disabled = true; // disabled after the scan
    expect(jf.applyPlan(doc, planned).filled).toEqual([]);
    expect(doc.querySelector("input[name=q]").checked).toBe(false);
  });
});

describe("applyPlan: safety", () => {
  it("never touches checkbox or file inputs, whatever the plan says", () => {
    const { doc, jf, id } = setup();
    const sms = doc.getElementById("sms");
    const cv = doc.getElementById("cv");
    const events = [];
    for (const el of [sms, cv]) for (const t of ["input", "change", "click", "blur"]) el.addEventListener(t, () => events.push(t));
    const out = jf.applyPlan(doc, [
      fillItem(id("Texts"), "checkbox", { value: "true" }),
      fillItem(id("CV"), "file", { value: "x.pdf" }),
      fillItem(id("Texts"), "text", { value: "true" }), // plan lies about the widget: the element decides
      fillItem(id("CV"), "text", { value: "x.pdf" }),
    ]);
    expect(out.filled).toEqual([]);
    expect(sms.checked).toBe(false);
    expect(events).toEqual([]);
    expect(out.skipped).toHaveLength(4);
  });
  it("clicks the planned radio and nothing else: no button, no submit input, no submitted form", () => {
    const { win, doc, jf, id } = setup();
    const click = vi.spyOn(win.HTMLElement.prototype, "click");
    const clicks = [];
    const submits = [];
    for (const b of doc.querySelectorAll("button, input[type=submit]")) b.addEventListener("click", () => clicks.push(b.id));
    doc.getElementById("f").addEventListener("submit", () => submits.push("submit"));
    jf.applyPlan(doc, [
      fillItem(id("First name"), "text", { value: "A" }),
      fillItem(id("Country"), "select", { chosen_option: "Canada" }),
      fillItem(id("Sponsorship?"), "radio", { chosen_option: "Yes" }),
    ]);
    expect(click.mock.contexts.map((el) => el.type)).toEqual(["radio"]);
    expect(clicks).toEqual([]);
    expect(submits).toEqual([]);
  });
  it("only fills action fill items of the four fillable widgets", () => {
    const { doc, jf, id } = setup();
    const out = jf.applyPlan(doc, [
      fillItem(id("First name"), "text", { action: "copy", value: "A" }),
      fillItem(id("Email"), "text", { action: "suggest", value: "A" }),
      fillItem(id("Bio"), "textarea", { action: "manual", value: "A" }),
      fillItem(id("First name"), "react-select", { value: "A" }),
      fillItem(id("First name"), "unknown", { value: "A" }),
      fillItem(id("First name"), "date", { value: "A" }),
      fillItem(id("First name"), "Text", { value: "A" }),
    ]);
    expect(out.filled).toEqual([]);
    expect(doc.getElementById("fn").value).toBe("");
    expect(doc.getElementById("em").value).toBe("");
    expect(out.skipped).toHaveLength(7);
    expect(out.skipped.every((s) => typeof s.reason === "string" && s.reason !== "")).toBe(true);
  });
  it("skips fields not in the plan: their values and state are untouched", () => {
    const { doc, jf, id } = setup();
    doc.getElementById("em").value = "typed@x.test";
    jf.applyPlan(doc, [fillItem(id("First name"), "text", { value: "A" })]);
    expect(doc.getElementById("em").value).toBe("typed@x.test");
    expect(doc.getElementById("bio").value).toBe("");
  });
  it("skips elements that went away, got disabled, readonly, hidden or aria-hidden since the scan", () => {
    const { doc, jf, id } = setup(`<input aria-label="A"><input aria-label="B"><input aria-label="C"><input aria-label="D"><div><input aria-label="E"></div><input aria-label="F">`);
    doc.querySelector("[aria-label=A]").remove();
    doc.querySelector("[aria-label=B]").disabled = true;
    doc.querySelector("[aria-label=C]").readOnly = true;
    doc.querySelector("[aria-label=D]").style.display = "none";
    doc.querySelector("div").setAttribute("aria-hidden", "true");
    const plan = ["A", "B", "C", "D", "E", "F"].map((l) => fillItem(id(l), "text", { value: "x" }));
    const out = jf.applyPlan(doc, plan);
    expect(out.filled).toEqual([id("F")]);
    expect(out.skipped.map((s) => s.id)).toEqual(["A", "B", "C", "D", "E"].map(id));
  });
  it("skips ids that are not jf-N, absent, or ambiguous (duplicate data-jf-id)", () => {
    const { doc, jf, id } = setup(`<input aria-label="A"><input aria-label="B">`);
    doc.querySelector("[aria-label=B]").setAttribute("data-jf-id", id("A"));
    const out = jf.applyPlan(doc, [
      fillItem(id("A"), "text", { value: "x" }),
      fillItem('jf-1"],input[x', "text", { value: "x" }),
      fillItem("jf-77", "text", { value: "x" }),
      fillItem("", "text", { value: "x" }),
    ]);
    expect(out.filled).toEqual([]);
    expect(out.skipped).toHaveLength(4);
  });
  it("tolerates malformed plans", () => {
    const { doc, jf } = setup();
    const out = jf.applyPlan(doc, [null, 5, {}, { id: 3 }]);
    expect(out.filled).toEqual([]);
    expect(out.skipped).toHaveLength(4); // an array from the page's realm, so no toEqual(any(Array))
    expect(JSON.parse(JSON.stringify(jf.applyPlan(doc, null)))).toEqual({ filled: [], skipped: [] });
  });
});

describe("applyPlan: stale-field", () => {
  it("skips a node whose label changed since the scan (React reused it for another question), writing nothing", () => {
    const { doc, jf, id } = setup(`<label for="a">Phone</label><input id="a"><label for="b">Referral name</label><input id="b">`);
    const plan = [fillItem(id("Phone"), "text", { value: "555-0100" })];
    doc.querySelector("label[for=a]").textContent = "Referral code"; // same node, different question
    const events = [];
    doc.addEventListener("input", () => events.push("input"));
    const out = jf.applyPlan(doc, plan);
    expect(out.filled).toEqual([]);
    expect(out.skipped).toEqual([{ id: plan[0].id, reason: "stale-field" }]);
    expect(doc.getElementById("a").value).toBe("");
    expect(events).toEqual([]);
  });
  it("skips when the widget kind changed (an input turned into a checkbox)", () => {
    const { doc, jf, id } = setup(`<label for="a">Phone</label><input id="a">`);
    const plan = [fillItem(id("Phone"), "text", { value: "x" })];
    doc.getElementById("a").type = "checkbox";
    const out = jf.applyPlan(doc, plan);
    expect(out.skipped.map((s) => s.reason)).toEqual(["stale-field"]);
    expect(doc.getElementById("a").checked).toBe(false);
  });
  it("skips a select and a radio group whose question changed", () => {
    const { doc, jf, id } = setup(FORM);
    const plan = [fillItem(id("Country"), "select", { chosen_option: "Canada" }), fillItem(id("Sponsorship?"), "radio", { chosen_option: "Yes" })];
    doc.querySelector("label[for=co]").textContent = "Province";
    doc.querySelector("legend").textContent = "Relocate?";
    const out = jf.applyPlan(doc, plan);
    expect(out.filled).toEqual([]);
    expect(out.skipped.map((s) => s.reason)).toEqual(["stale-field", "stale-field"]);
    expect(doc.getElementById("co").value).toBe("");
    expect(doc.querySelectorAll('input[name="sp"]:checked').length).toBe(0);
  });
  it("re-describes after every write: a handler that relabels a later input stops that input being filled", () => {
    const { doc, jf, id } = setup(`<label for="c">Country</label><select id="c"><option value="">-</option><option>United States</option></select><label for="s">State</label><input id="s">`);
    const plan = [fillItem(id("Country"), "select", { chosen_option: "United States" }), fillItem(id("State"), "text", { value: "Illinois" })];
    doc.getElementById("c").addEventListener("change", () => { doc.querySelector("label[for=s]").textContent = "Referral code"; });
    const out = jf.applyPlan(doc, plan);
    expect(out.filled).toEqual([id("Country")]);
    expect(out.skipped).toEqual([{ id: id("State"), reason: "stale-field" }]);
    expect(doc.getElementById("s").value).toBe("");
  });
  it("a handler that merely re-renders the same labels does not block the next item", () => {
    const { doc, jf, id } = setup(`<label for="c">Country</label><select id="c"><option value="">-</option><option>United States</option></select><label for="s">State</label><input id="s">`);
    doc.getElementById("c").addEventListener("change", () => { doc.querySelector("label[for=s]").textContent = "State"; });
    const out = jf.applyPlan(doc, [fillItem(id("Country"), "select", { chosen_option: "United States" }), fillItem(id("State"), "text", { value: "Illinois" })]);
    expect(out.filled).toEqual([id("Country"), id("State")]);
  });
  it("a handler that removes a later field leaves it skipped, not written", () => {
    const { doc, jf, id } = setup(`<label for="c">Country</label><select id="c"><option value="">-</option><option>United States</option></select><label for="s">State</label><input id="s">`);
    doc.getElementById("c").addEventListener("change", () => { doc.getElementById("s").setAttribute("aria-hidden", "true"); });
    const out = jf.applyPlan(doc, [fillItem(id("Country"), "select", { chosen_option: "United States" }), fillItem(id("State"), "text", { value: "Illinois" })]);
    expect(out.filled).toEqual([id("Country")]);
    expect(out.skipped.map((x) => x.id)).toEqual([id("State")]);
    expect(doc.getElementById("s").value).toBe("");
  });
  it("skips an item whose echoed label differs from the page label", () => {
    const { doc, jf, id } = setup();
    const out = jf.applyPlan(doc, [fillItem(id("Email"), "text", { label: "Something else", value: "a@b.test" })]);
    expect(out.skipped.map((s) => s.reason)).toEqual(["stale-field"]);
    expect(jf.applyPlan(doc, [fillItem(id("Email"), "text", { label: undefined, value: "a@b.test" })]).skipped[0].reason).toBe("stale-field");
  });
  it("compares labels after the same cleaning scanForm uses (whitespace, required mark)", () => {
    const { doc, jf, id } = setup(`<label for="a">  Phone &nbsp;number * </label><input id="a">`);
    const out = jf.applyPlan(doc, [fillItem(id("Phone number"), "text", { label: "Phone number", value: "555" })]);
    expect(out.filled).toEqual([id("Phone number")]);
  });
  it("does not change ids or attributes while checking", () => {
    const { doc, jf, id } = setup();
    const before = doc.body.innerHTML;
    jf.applyPlan(doc, [fillItem(id("First name"), "text", { action: "copy" })]);
    jf.describeFields(doc);
    expect(doc.body.innerHTML).toBe(before);
  });
});

describe("applyPlan: already-filled (overwrite: false by default)", () => {
  it("skips a text field holding a different non-empty value; the same value counts as filled and is not rewritten", () => {
    const { doc, jf, id } = setup();
    const fn = doc.getElementById("fn");
    fn.value = "Typed by me";
    const events = [];
    fn.addEventListener("input", () => events.push("input"));
    let out = jf.applyPlan(doc, [fillItem(id("First name"), "text", { value: "Jordan" })]);
    expect(out.skipped).toEqual([{ id: id("First name"), reason: "already-filled" }]);
    expect(fn.value).toBe("Typed by me");
    fn.value = "  jordan ";
    out = jf.applyPlan(doc, [fillItem(id("First name"), "text", { value: "Jordan" })]);
    expect(out.filled).toEqual([id("First name")]);
    expect(fn.value).toBe("  jordan ");
    expect(events).toEqual([]);
  });
  it("whitespace-only content is empty, so it is filled", () => {
    const { doc, jf, id } = setup();
    doc.getElementById("bio").value = "   \n ";
    expect(jf.applyPlan(doc, [fillItem(id("Bio"), "textarea", { value: "Hello" })]).filled).toEqual([id("Bio")]);
  });
  it("select: a different chosen option is already-filled, the same one is filled, the placeholder is empty", () => {
    const { doc, jf, id } = setup();
    const plan = [fillItem(id("Country"), "select", { chosen_option: "Canada" })];
    expect(jf.applyPlan(doc, plan).filled).toEqual([id("Country")]); // placeholder selected: fills
    doc.getElementById("co").value = "us";
    expect(jf.applyPlan(doc, plan).skipped).toEqual([{ id: id("Country"), reason: "already-filled" }]);
    expect(doc.getElementById("co").value).toBe("us");
    doc.getElementById("co").value = "ca";
    expect(jf.applyPlan(doc, plan).filled).toEqual([id("Country")]);
  });
  it("select: a first option that is merely the browser default is not treated as a held answer", () => {
    const { doc, jf, id } = setup(`<label for="t">Type</label><select id="t"><option>Home</option><option>Mobile</option></select>`);
    expect(jf.applyPlan(doc, [fillItem(id("Type"), "select", { chosen_option: "Mobile" })]).filled).toEqual([id("Type")]);
    expect(doc.getElementById("t").value).toBe("Mobile");
  });
  it("radio: a different checked option is already-filled, the same one is filled", () => {
    const { doc, jf, id } = setup();
    const [yes, no] = doc.querySelectorAll('input[name="sp"]');
    no.checked = true;
    const plan = [fillItem(id("Sponsorship?"), "radio", { chosen_option: "Yes" })];
    expect(jf.applyPlan(doc, plan).skipped).toEqual([{ id: id("Sponsorship?"), reason: "already-filled" }]);
    expect(no.checked).toBe(true);
    expect(yes.checked).toBe(false);
    yes.checked = true;
    expect(jf.applyPlan(doc, plan).filled).toEqual([id("Sponsorship?")]);
  });
  it("overwrite: true restores the old behaviour for all three widgets", () => {
    const { doc, jf, id } = setup();
    doc.getElementById("fn").value = "old";
    doc.getElementById("co").value = "us";
    doc.querySelector('input[name="sp"][value="n"]').checked = true;
    const out = jf.applyPlan(doc, [
      fillItem(id("First name"), "text", { value: "new" }),
      fillItem(id("Country"), "select", { chosen_option: "Canada" }),
      fillItem(id("Sponsorship?"), "radio", { chosen_option: "Yes" }),
    ], { overwrite: true });
    expect(out.skipped).toEqual([]);
    expect(doc.getElementById("fn").value).toBe("new");
    expect(doc.getElementById("co").value).toBe("ca");
    expect(doc.querySelector('input[name="sp"][value="y"]').checked).toBe(true);
  });
  it("an explicit overwrite: false behaves like the default", () => {
    const { doc, jf, id } = setup();
    doc.getElementById("fn").value = "old";
    expect(jf.applyPlan(doc, [fillItem(id("First name"), "text", { value: "new" })], { overwrite: false }).filled).toEqual([]);
  });
});

describe("file inputs: hidden ones are scanned, never filled", () => {
  const ASHBY = `<div><label for="r">Resume <span>*</span></label><button type="button">Upload File</button><input type="file" id="r" hidden required></div>`;
  it("applyPlan refuses a plan that tries to fill a hidden file input as text or file", () => {
    const { doc, jf, id } = setup(ASHBY);
    const out = jf.applyPlan(doc, [fillItem(id("Resume"), "file", { value: "x.pdf" }), fillItem(id("Resume"), "text", { value: "x.pdf" })]);
    expect(out.filled).toEqual([]);
    expect(out.skipped).toHaveLength(2);
  });
  it("readBack returns the file name only, never contents, even when the input is hidden", () => {
    const { doc, jf, id } = setup(ASHBY);
    const file = { name: "Jordan-Example-Resume-Acme.pdf", text: () => { throw new Error("contents"); }, arrayBuffer: () => { throw new Error("contents"); } };
    Object.defineProperty(doc.getElementById("r"), "files", { configurable: true, value: [file] });
    expect(jf.readBack(doc, [id("Resume")])).toEqual({ [id("Resume")]: "Jordan-Example-Resume-Acme.pdf" });
  });
});

describe("readBack", () => {
  it("returns what the page holds, by id", () => {
    const { doc, jf, id } = setup();
    doc.getElementById("fn").value = "Jordan";
    doc.getElementById("bio").value = "Hello";
    doc.getElementById("co").value = "ca";
    doc.querySelector('input[name="sp"][value="n"]').checked = true;
    const back = jf.readBack(doc, [id("First name"), id("Bio"), id("Country"), id("Sponsorship?"), id("Email")]);
    expect(back).toEqual({ [id("First name")]: "Jordan", [id("Bio")]: "Hello", [id("Country")]: "Canada", [id("Sponsorship?")]: "No", [id("Email")]: "" });
  });
  it("returns only the requested ids", () => {
    const { doc, jf, id } = setup();
    doc.getElementById("fn").value = "A";
    expect(Object.keys(jf.readBack(doc, [id("First name")]))).toEqual([id("First name")]);
    expect(jf.readBack(doc, ['jf-1"]', "jf-404", 5, null])).toEqual({ "jf-404": "" });
  });
  it("checkbox is 'true' only when checked, a file input gives the file name only", () => {
    const { win, doc, jf, id } = setup();
    expect(jf.readBack(doc, [id("Texts")])[id("Texts")]).toBe("");
    doc.getElementById("sms").checked = true;
    expect(jf.readBack(doc, [id("Texts")])[id("Texts")]).toBe("true");
    const cv = doc.getElementById("cv");
    const file = { name: "Jordan-Example-Resume-Acme.pdf", size: 10, text: () => { throw new Error("contents must not be read"); }, arrayBuffer: () => { throw new Error("contents must not be read"); } };
    Object.defineProperty(cv, "files", { configurable: true, value: [file] });
    expect(jf.readBack(doc, [id("CV")])[id("CV")]).toBe("Jordan-Example-Resume-Acme.pdf");
    Object.defineProperty(cv, "files", { configurable: true, value: [file, { name: "b.pdf" }] });
    expect(jf.readBack(doc, [id("CV")])[id("CV")]).toEqual(["Jordan-Example-Resume-Acme.pdf", "b.pdf"]);
    expect(win.HTMLElement).toBeDefined();
  });
  it("multi-select gives a list of the selected option texts", () => {
    const { doc, jf, id } = setup(`<select multiple aria-label="M"><option>a</option><option selected>b</option><option selected>c</option></select>`);
    expect(jf.readBack(doc, [id("M")])[id("M")]).toEqual(["b", "c"]);
  });
  it("date segments read back as one joined value only when complete", () => {
    const { doc, jf, id } = setup(`<fieldset><legend>Start</legend><input placeholder="MM" aria-label="Month"><input placeholder="YYYY" aria-label="Year"></fieldset>`);
    const [m, y] = doc.querySelectorAll("input");
    m.value = "02";
    expect(jf.readBack(doc, [id("Start")])[id("Start")]).toBe("");
    y.value = "2019";
    expect(jf.readBack(doc, [id("Start")])[id("Start")]).toBe("02/2019");
  });
  it("react-select reads the committed single value, not the search box; typeahead reads its input", () => {
    const { doc, jf, id } = setup(`
      <label for="c1">Country</label><div role="combobox"><div class="select__single-value">United States</div><input id="c1" value="typed"></div>
      <label for="c2">Empty</label><div role="combobox"><input id="c2" value="partial"></div>
      <label for="c3">Where</label><input id="c3" role="combobox" value="Shelbyville, MI">`);
    const back = jf.readBack(doc, [id("Country"), id("Empty"), id("Where")]);
    expect(back).toEqual({ [id("Country")]: "United States", [id("Empty")]: "", [id("Where")]: "Shelbyville, MI" });
  });
  it("custom checkbox reads aria-checked; unknown widgets read back empty", () => {
    const { doc, jf, id } = setup(`<div role="checkbox" aria-checked="true" aria-label="Cur"></div><button type="button" aria-haspopup="listbox" aria-label="Drop">Select One</button>`);
    expect(jf.readBack(doc, [id("Cur"), id("Drop")])).toEqual({ [id("Cur")]: "true", [id("Drop")]: "" });
  });
  it("collapses nothing in free text but caps absurd lengths", () => {
    const { doc, jf, id } = setup(`<textarea aria-label="T"></textarea>`);
    doc.querySelector("textarea").value = "x".repeat(30000);
    expect(jf.readBack(doc, [id("T")])[id("T")].length).toBeLessThanOrEqual(20000);
  });
});
