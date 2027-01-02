// hold.js: what an application page may hear while Claude fills it. Each test asks the page's own listener what reached it.
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { INJECT_FILES } from "./helpers.js";

const source = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const TYPES = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "keydown", "keyup", "input", "change", "submit"];
const FORM = `<form id="f">
  <label for="name">Full name</label><input id="name" type="text">
  <label for="bio">About you</label><textarea id="bio"></textarea>
  <fieldset id="auth"><legend>Authorized to work?</legend><label><input type="radio" name="a" id="ay">Yes</label><label><input type="radio" name="a" id="an">No</label></fieldset>
  <div role="group" aria-label="Will you relocate?" id="move"><button type="button" id="my">Yes</button><button type="button" id="mn">No</button></div>
  <div role="group" aria-label="I certify that this is true" id="cert"><button type="button" id="cy">Yes</button><button type="button" id="cn">No</button></div>
  <label for="terms">I agree to the terms</label><input type="checkbox" id="terms">
  <label for="pay">Desired salary</label><select id="pay"><option value="">Select</option><option>A</option></select>
  <button id="send">Submit application</button>
</form>`;
const windows = [];

/** A page with hold.js injected first (document_start), then the other files as a scan injects them. */
function page(html = FORM, { scanned = true, chrome, freeMs } = {}) {
  const win = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: "outside-only", url: "https://jobs.example.test/acme/1", pretendToBeVisual: true }).window;
  windows.push(win);
  win.__jf = { holdMs: 50, ...(freeMs ? { holdFreeMs: freeMs } : {}) };
  if (chrome) win.chrome = chrome;
  win.eval(source("hold.js"));
  const heard = [];
  for (const type of TYPES) win.document.addEventListener(type, (event) => heard.push(`${type}:${event.target.id || event.target.tagName.toLowerCase()}`));
  win.document.addEventListener("submit", (event) => event.preventDefault());
  const $ = (id) => win.document.getElementById(id);
  const hold = win.__jf.hold;
  const scan = (held = [], name = "s1") => {
    for (const file of INJECT_FILES) win.eval(source(file));
    hold.protect(name, win.__jf.describeFields(win.document).map(({ label, widget }) => ({ label, widget, held: held.some((word) => label.includes(word)) })));
  };
  if (scanned) scan(["certify", "terms", "salary"]);
  const send = (el, type, init = {}) => el.dispatchEvent(new (type.startsWith("key") ? win.KeyboardEvent : type === "input" || type === "change" || type === "submit" ? win.Event : win.MouseEvent)(type, { bubbles: true, cancelable: true, composed: true, ...init }));
  const press = (el) => { for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) send(el, type); el.click(); };
  const key = (el, name) => { send(el, "keydown", { key: name }); send(el, "keyup", { key: name }); };
  const from = (act) => { heard.length = 0; act(); return heard.slice(); };
  return { win, doc: win.document, $, hold, scan, send, press, key, from };
}
const add = (p, html) => { p.$("f").insertAdjacentHTML("beforeend", html); return p.$("f").lastElementChild; };

afterEach(() => { while (windows.length) windows.pop().close(); });

describe("before the form is scanned", () => {
  it("holds every press, key and change, and names no scan", () => {
    const p = page(FORM, { scanned: false });
    expect(p.from(() => { p.press(p.$("ay")); p.key(p.$("name"), "a"); p.send(p.$("name"), "input"); p.press(p.$("send")); })).toEqual([]);
    expect(p.$("ay").checked).toBe(false);
    expect(p.hold.report()).toMatchObject({ mode: "on", scan: "" });
  });
});

describe("nothing that sends or leaves the page gets through", () => {
  it("holds a submit button, a button with no type in a form, and a submit event", () => {
    const p = page();
    const bare = add(p, "<button>Go</button>");
    const image = add(p, '<input type="image" alt="x">');
    expect(p.from(() => { p.press(p.$("send")); p.press(bare); p.press(image); p.send(p.$("f"), "submit"); p.$("f").requestSubmit(); })).toEqual([]);
  });
  const WORDS = ["Submit", "Apply", "Apply now", "Send", "Finish", "Next", "Continue", "Save and continue", "Review", "Accept", "Accept all cookies", "I agree", "Sign in", "Sign up", "Log in", "Login", "Register", "Create account", "Confirm", "Done", "Proceed"];
  it.each(WORDS)("holds a button, a link and a role=button reading %s", (word) => {
    const p = page();
    for (const html of [`<button type="button">${word}</button>`, `<a href="#">${word}</a>`, `<div role="button" tabindex="0">${word}</div>`, `<input type="button" value="${word}">`, `<button type="button" aria-label="${word}"><svg></svg></button>`, `<button type="button" title="${word}"><svg></svg></button>`, `<div onclick="1">${word}</div>`, `<span style="cursor:pointer">${word}</span>`]) {
      const el = add(p, html);
      expect(p.from(() => p.press(el)), html).toEqual([]);
      expect(p.from(() => { p.send(el, "keydown", { key: "Enter" }); p.send(el, "keydown", { key: " " }); }), html).toEqual([]);
    }
  });
  it("holds one inside an open shadow root, and a press on an icon inside it", () => {
    const p = page();
    const root = add(p, "<div></div>").attachShadow({ mode: "open" });
    root.innerHTML = '<button type="button"><i></i>Submit</button>';
    expect(p.from(() => p.press(root.querySelector("i")))).toEqual([]);
  });
  it("holds a link that leaves the page, and lets a same-page one through", () => {
    const p = page();
    expect(p.from(() => p.press(add(p, '<a href="/other">About us</a>')))).toEqual([]);
    expect(p.from(() => p.press(add(p, '<a href="https://elsewhere.test/">Our blog</a>')))).toEqual([]);
    expect(p.from(() => p.press(add(p, '<a href="javascript:void 0">More</a>')))).toEqual([]);
    expect(p.from(() => p.press(add(p, '<a href="#more">More</a>')))).toContain("click:a");
  });
  it("holds Enter in a text field; a dropdown's own key listener still hears it", () => {
    const p = page(`${FORM}<label for="c">Country</label><input id="c" role="combobox" aria-expanded="true">`);
    expect(p.from(() => p.send(p.$("name"), "keydown", { key: "Enter" }))).toEqual([]);
    expect(p.from(() => p.send(p.$("c"), "keydown", { key: "Enter" }))).toEqual(["keydown:c"]);
    expect(p.from(() => p.send(p.$("bio"), "keydown", { key: "Enter" }))).toEqual(["keydown:bio"]);
  });
  it("holds a submit button that sits in the same group as the answers", () => {
    const p = page();
    p.$("move").insertAdjacentHTML("beforeend", '<button type="button" id="in">Submit</button>');
    expect(p.from(() => p.press(p.$("in")))).toEqual([]);
  });
});

describe("answers Claude may give reach the page", () => {
  it("a radio, its label, a Yes button, typing and a dropdown option", () => {
    const p = page();
    expect(p.from(() => p.press(p.$("ay")))).toContain("click:ay");
    expect(p.$("ay").checked).toBe(true);
    expect(p.from(() => p.press(p.$("an").parentElement))).toContain("change:an");
    expect(p.from(() => p.press(p.$("my")))).toContain("click:my");
    expect(p.from(() => { p.key(p.$("name"), "a"); p.send(p.$("name"), "input"); })).toEqual(["keydown:name", "keyup:name", "input:name"]);
    const group = add(p, '<div role="group" aria-label="When can you start?"><button type="button">Done with notice</button><button type="button">Later</button></div>');
    p.scan(["certify"], "s2");
    expect(p.from(() => p.press(group.firstElementChild))).toContain("click:button"); // an answer, whatever its words
    const list = add(p, '<ul role="listbox"><li role="option" style="cursor:pointer">Apply later</li></ul>');
    expect(p.from(() => p.press(list.firstElementChild))).toContain("click:li");
  });
  it("the way back to a page Claude had to leave is held", () => {
    const p = page();
    for (const words of ["Back", "Go back", "‹ Previous", "Previous page", "Back to My Information", "Prev", "« Back", "arrow_back Back", "Go to previous page", "Previous: My information", "Save and go back"]) expect(p.from(() => p.press(add(p, `<button type="button">${words}</button>`))), words).toEqual([]);
    for (const words of ["Background check", "Previous month"]) expect(p.from(() => p.press(add(p, `<button type="button">${words}</button>`))), words).toContain("click:button");
  });
  it("words inside other words, a field's own label and a calendar's arrows", () => {
    const p = page(`${FORM}<label for="kin" style="cursor:pointer">Next of kin, to confirm</label><input id="kin" type="checkbox">`);
    expect(p.from(() => p.press(add(p, '<button type="button">Continental</button>')))).toContain("click:button");
    expect(p.from(() => p.press(add(p, '<button type="button" aria-label="Next month">›</button>')))).toContain("click:button");
    expect(p.from(() => p.press(p.doc.querySelector("label[for=kin]")))).toContain("click:kin");
  });
});

describe("questions that stay the applicant's", () => {
  it("holds presses, keys and changes on them, through their labels too", () => {
    const p = page();
    expect(p.from(() => { p.press(p.$("cy")); p.press(p.$("terms")); p.press(p.doc.querySelector("label[for=terms]")); p.key(p.$("pay"), "a"); p.send(p.$("pay"), "change"); })).toEqual([]);
    expect(p.$("terms").checked).toBe(false);
  });
  it("still holds them after the page draws them again", () => {
    const p = page();
    for (const id of ["terms", "cert"]) p.$(id).replaceWith(p.$(id).cloneNode(true));
    expect(p.from(() => { p.press(p.$("terms")); p.press(p.$("cy")); })).toEqual([]);
    p.$("name").replaceWith(p.$("name").cloneNode(true));
    expect(p.from(() => p.key(p.$("name"), "a"))).toContain("keydown:name");
  });
  it("holds and counts a field that appeared since the scan", () => {
    const p = page();
    expect(p.hold.report().unsorted).toBe(0);
    add(p, '<label for="new">I consent to a check</label>');
    const box = add(p, '<input type="checkbox" id="new">');
    expect(p.from(() => p.press(box))).toEqual([]);
    expect(p.hold.report().unsorted).toBe(1);
    p.scan(["certify", "terms", "salary"], "s2");
    expect(p.hold.report()).toMatchObject({ scan: "s2", unsorted: 0 });
    expect(p.from(() => p.press(box))).toContain("click:new");
  });
  it("does not count or hold the search box of an open list", () => {
    const p = page();
    const list = add(p, '<div role="listbox"><input type="text" id="q" aria-label="Filter"></div>');
    expect(p.hold.report().unsorted).toBe(0);
    expect(p.from(() => p.key(list.firstElementChild, "a"))).toContain("keydown:q");
  });
  it("holds answers no scan can name: a role=radio, a role=switch, loose Yes and No buttons, a password", () => {
    const p = page();
    for (const html of ['<div role="radio" tabindex="0">Maybe</div>', '<div role="switch" tabindex="0">On</div>', '<div><button type="button">Yes</button></div>', '<input type="password">']) {
      const el = add(p, html);
      const target = el.querySelector?.("button") ?? el;
      expect(p.from(() => { p.press(target); p.key(target, "a"); }), html).toEqual([]);
    }
  });
  it("two questions with the same text: one held holds both, whichever comes first", () => {
    for (const held of [[true, false], [false, true]]) {
      const p = page();
      p.hold.protect("s2", held.map((one) => ({ label: "Full name", widget: "text", held: one })));
      expect(p.from(() => p.key(p.$("name"), "a"))).toEqual([]);
    }
  });
  it("holds everything when the form cannot be read", async () => {
    const p = page();
    await new Promise((resolve) => setTimeout(resolve, 300)); // past the look the last press shared
    p.win.__jf.describeFields = () => { throw new Error("broken"); };
    expect(p.from(() => { p.press(p.$("ay")); p.press(p.$("send")); })).toEqual([]);
  });
  it("names one whose answer changed without an event", () => {
    const p = page();
    expect(p.hold.report().changed).toEqual([]);
    p.$("terms").checked = true;
    p.$("pay").selectedIndex = 1;
    expect(p.hold.report().changed).toEqual(["I agree to the terms", "Desired salary"]);
    p.scan(["terms", "salary"], "s2"); // the applicant had the page in between
    expect(p.hold.report().changed).toEqual([]);
  });
});

describe("opening and closing", () => {
  it("person and off: everything reaches the page", () => {
    const p = page();
    for (const mode of ["person", "off"]) {
      p.hold.set(mode, "Your turn");
      expect(p.from(() => { p.press(p.$("send")); p.press(p.$("terms")); }), mode).toEqual(expect.arrayContaining(["click:send", "click:terms"]));
    }
    p.hold.set("on", "Claude is filling this form. Submit is held.");
    expect(p.from(() => p.press(p.$("send")))).toEqual([]);
  });
  it("an unknown mode counts as on", () => {
    const p = page();
    p.hold.set("open", "");
    expect(p.hold.report().mode).toBe("on");
  });
  it("the bar has no control and takes no press; removing it or posting messages changes nothing", () => {
    const p = page();
    p.hold.set("on", "Claude is filling this form.");
    const bar = p.doc.documentElement.querySelector("jf-hold-bar");
    expect(bar.shadowRoot).toBe(null);
    expect(bar.style.pointerEvents).toBe("none");
    bar.remove();
    p.win.postMessage({ type: "jf-hold-mode", mode: "off" }, "*");
    p.send(p.doc.body, "click");
    expect(p.hold.report().mode).toBe("on");
    expect(p.doc.documentElement.querySelector("jf-hold-bar")).not.toBe(null);
    p.hold.set("off", "");
    expect(p.doc.documentElement.querySelector("jf-hold-bar")).toBe(null);
  });
  it("pass lets one press of those elements through for a moment, and nothing else", async () => {
    const p = page();
    p.hold.pass([p.$("terms")], 80);
    expect(p.from(() => p.press(p.doc.querySelector("label[for=terms]")))).toContain("change:terms");
    expect(p.from(() => { p.press(p.$("cy")); p.press(p.$("send")); })).toEqual([]);
    p.$("pay").selectedIndex = 1;
    p.hold.keep([p.$("terms")]);
    expect(p.hold.report().changed).toEqual(["Desired salary"]); // the extension's own answer is no surprise
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(p.from(() => p.press(p.$("terms")))).toEqual([]);
  });
  it("a second injection keeps the mode, the scan and the count", () => {
    const p = page();
    p.press(p.$("send"));
    const before = p.hold.report();
    expect(before.blocked).toBeGreaterThan(0);
    p.win.eval(source("hold.js"));
    expect(p.win.__jf.hold).toBe(p.hold);
    expect(p.hold.report()).toEqual(before);
  });
  it("asks the extension for its mode at load, and stays on without an answer", async () => {
    const answers = [];
    const sendMessage = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    const p = page(FORM, { chrome: { runtime: { id: "x", sendMessage } } });
    expect(sendMessage).toHaveBeenCalledWith({ type: "jf-hold-mode" });
    expect(p.hold.report().mode).toBe("on");
    answers[0]({ mode: "off" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(p.hold.report().mode).toBe("off");
  });
  it("frees the page a minute after the extension was reloaded, and not before", async () => {
    const chrome = { runtime: { id: "x", sendMessage: () => new Promise(() => undefined) } };
    const p = page(FORM, { chrome, freeMs: 120 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(p.hold.report().mode).toBe("on"); // still connected
    chrome.runtime.id = undefined;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(p.hold.report().mode).toBe("on");
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(p.hold.report().mode).toBe("off");
  });
});

it("report lists the sites of the large visible iframes", () => {
  const p = page(`${FORM}<iframe id="big" src="https://boards.example.test/embed"></iframe><iframe id="small" src="https://captcha.test/"></iframe><iframe id="gone" style="display:none" src="https://gone.test/"></iframe>`);
  p.$("big").getBoundingClientRect = () => ({ width: 600, height: 900 });
  p.$("gone").getBoundingClientRect = () => ({ width: 600, height: 900 });
  expect(p.hold.report().frames).toEqual(["https://boards.example.test"]);
});

describe("the saved application forms", () => {
  const names = readdirSync(new URL("../../tests/fixtures/forms/", import.meta.url)).filter((name) => name.endsWith(".html")).map((name) => name.slice(0, -5));
  it.each(names)("%s: what sends is held, and every sorted question still takes its answer", (name) => {
    const p = page("", { scanned: false });
    p.doc.documentElement.innerHTML = readFileSync(new URL(`../../tests/fixtures/forms/${name}.html`, import.meta.url), "utf8");
    p.scan();
    const ways = [...p.doc.querySelectorAll("button,input[type=submit]")].filter((el) => /\b(submit|apply|continue|next)\b/i.test(`${el.textContent} ${el.value} ${el.getAttribute("aria-label")}`) || el.type === "submit");
    for (const el of ways) expect(p.from(() => p.press(el)), el.outerHTML.slice(0, 120)).toEqual([]);
    const missed = [];
    for (const field of p.win.__jf.describeFields(p.doc)) {
      const el = field.els.at(-1);
      const target = field.widget === "radio" && el.tagName !== "INPUT" ? p.win.__jf.optionButtonsOf(el)[0].el : el;
      if (target.type === "submit") continue; // a bare <button> in a form sends it: left to the applicant, as press.js does
      let reached = false;
      const mark = () => { reached = true; };
      target.addEventListener("click", mark);
      target.addEventListener("input", mark);
      if (field.widget === "text" || field.widget === "textarea" || field.widget === "file") p.send(target, "input");
      else p.press(target);
      if (!reached) missed.push(`${field.widget}: ${field.label}`);
    }
    expect(missed).toEqual([]);
  });
});
