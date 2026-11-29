import { describe, expect, it } from "vitest";
import { loadPage } from "./helpers.js";

const FORM = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Email <input type="email" name="email"></label>
  <label>Expected salary <input name="salary"></label>
  <label>Why this role? <textarea name="why"></textarea></label>
  <label>Hobbies <input name="hobbies"></label>
  <fieldset><legend>Sponsorship?</legend><label><input type="radio" name="sp" value="y"> Yes</label><label><input type="radio" name="sp" value="n"> No</label></fieldset>
</form></body>`;

const STYLE_ID = "jf-highlight-style";

function setup() {
  const page = loadPage(FORM);
  const fields = page.jf.scanForm(page.doc);
  const id = (label) => fields.find((f) => f.label === label).id;
  const items = [
    { id: id("First name"), action: "fill" },
    { id: id("Email"), action: "fill" },
    { id: id("Expected salary"), action: "copy" },
    { id: id("Why this role?"), action: "manual" },
    { id: id("Hobbies"), action: "suggest" },
    { id: id("Sponsorship?"), action: "manual" },
  ];
  const flagged = () => [...page.doc.querySelectorAll("[data-jf-flag]")].map((el) => [el.getAttribute("name"), el.getAttribute("data-jf-flag")]);
  return { ...page, fields, id, items, flagged };
}

describe("highlight", () => {
  it("flags suggest, manual and copy items and nothing else", () => {
    const { jf, doc, items, flagged } = setup();
    const out = jf.highlight(doc, items);
    expect(flagged().sort()).toEqual([["hobbies", "suggest"], ["salary", "copy"], ["sp", "manual"], ["sp", "manual"], ["why", "manual"]].sort());
    expect(out).toEqual({ flagged: 5 });
    for (const name of ["first", "email"]) expect(doc.querySelector(`[name=${name}]`).hasAttribute("data-jf-flag")).toBe(false);
  });

  it("injects one style element with the unique id, and calling twice does not duplicate it or the flags", () => {
    const { jf, doc, items, flagged } = setup();
    jf.highlight(doc, items);
    jf.highlight(doc, items);
    expect(doc.querySelectorAll(`style#${STYLE_ID}`)).toHaveLength(1);
    expect(doc.querySelectorAll("style")).toHaveLength(1);
    expect(flagged()).toHaveLength(5);
    expect(doc.getElementById(STYLE_ID).textContent).toContain("[data-jf-flag]");
    expect(doc.getElementById(STYLE_ID).textContent).toContain("outline");
  });

  it("a second call replaces the first flags (refresh), it does not add to them", () => {
    const { jf, doc, items, id, flagged } = setup();
    jf.highlight(doc, items);
    jf.highlight(doc, [{ id: id("Hobbies"), action: "suggest" }]);
    expect(flagged()).toEqual([["hobbies", "suggest"]]);
  });

  it("clearHighlights removes the style element and every flag", () => {
    const { jf, doc, items, flagged } = setup();
    jf.highlight(doc, items);
    jf.clearHighlights(doc);
    expect(doc.getElementById(STYLE_ID)).toBeNull();
    expect(flagged()).toEqual([]);
    expect(() => jf.clearHighlights(doc)).not.toThrow();
  });

  it("a copy row the applicant has already answered is not highlighted; an unanswered one is", () => {
    const { jf, doc, items, flagged } = setup();
    doc.querySelector("[name=salary]").value = "typed by me";
    jf.highlight(doc, items);
    expect(flagged().map(([name]) => name)).not.toContain("salary");
    doc.querySelector("[name=salary]").value = "";
    jf.highlight(doc, items);
    expect(flagged().map(([name]) => name)).toContain("salary");
  });

  it("clearHighlights reports how many flags it removed", () => {
    const { jf, doc, items } = setup();
    jf.highlight(doc, items);
    expect(jf.clearHighlights(doc)).toEqual({ cleared: 5 });
    expect(jf.clearHighlights(doc)).toEqual({ cleared: 0 });
  });

  it("never alters values, adds no handler, and does not click or submit", () => {
    const { jf, doc, win, items } = setup();
    doc.querySelector("[name=hobbies]").value = "chess";
    const events = [];
    for (const type of ["click", "input", "change", "submit", "focus"]) doc.addEventListener(type, () => events.push(type), true);
    jf.highlight(doc, items);
    expect(doc.querySelector("[name=hobbies]").value).toBe("chess");
    expect(events).toEqual([]);
    expect(doc.querySelector("[onclick],[onfocus],[onerror]")).toBeNull();
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    expect(win.document.querySelector("form").getAttribute("action")).toBeNull();
  });

  it("ignores junk: bad ids, unknown actions, non-arrays, ids that are not on the page", () => {
    const { jf, doc, flagged } = setup();
    expect(jf.highlight(doc, "nope")).toEqual({ flagged: 0 });
    expect(jf.highlight(doc, [null, 5, { id: "x", action: "manual" }, { id: "jf-999", action: "manual" }, { id: "jf-1", action: "evil" }, { id: "jf-1; display:none", action: "manual" }])).toEqual({ flagged: 0 });
    expect(flagged()).toEqual([]);
  });

  it("only the three action names become flag values (never page or server text)", () => {
    const { jf, doc, id } = setup();
    jf.highlight(doc, [{ id: id("Hobbies"), action: "suggest", reason: "<b>x</b>" }]);
    expect(doc.querySelector("[name=hobbies]").getAttribute("data-jf-flag")).toBe("suggest");
    expect(doc.querySelector("b")).toBeNull();
  });
});

describe("highlight on LinkedIn", () => {
  // A scan there only reads: the page gets no outline attribute and no style element, from the page script or the panel.
  it.each(["https://www.linkedin.com/jobs/view/1", "https://www.linkedin.com./jobs/view/1", "https://linkedin.cn/x"])("%s: nothing is added to the page", (url) => {
    const page = loadPage(FORM, { url });
    page.jf.scanForm(page.doc);
    page.doc.querySelectorAll("input, textarea").forEach((el, i) => el.setAttribute("data-jf-id", `jf-${i + 1}`)); // as if tagged, so only highlight itself is under test
    const before = page.doc.documentElement.outerHTML;
    const out = page.jf.highlight(page.doc, [1, 2, 3].map((n) => ({ id: `jf-${n}`, action: "manual" })));
    expect(out).toEqual({ flagged: 0 });
    expect(page.doc.documentElement.outerHTML).toBe(before);
    expect(page.doc.getElementById(STYLE_ID)).toBeNull();
    expect(page.doc.querySelectorAll("[data-jf-flag]")).toHaveLength(0);
  });
});
