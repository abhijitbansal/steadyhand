import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { INJECT_FILES, loadPage } from "./helpers.js";

describe("classic-script loading", () => {
  it("evaluating the files as classic scripts exposes globalThis.__jf.scanForm/applyPlan/readBack", () => {
    const { win, jf } = loadPage("<!doctype html><body><input aria-label='A'></body>");
    expect(win.__jf).toBe(jf);
    for (const name of ["scanForm", "applyPlan", "applyAll", "readBack"]) expect(typeof win.__jf[name]).toBe("function");
  });
  it("works through a script element too (what chrome.scripting does with `files`)", () => {
    const dom = new JSDOM("<!doctype html><body><input aria-label='A'></body>", { runScripts: "dangerously" });
    for (const file of INJECT_FILES) {
      const el = dom.window.document.createElement("script");
      el.textContent = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
      dom.window.document.head.append(el);
    }
    expect(dom.window.__jf.scanForm(dom.window.document)).toHaveLength(1);
  });
  it("leaks no globals except __jf, and re-injecting is harmless", () => {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
    const before = new Set(Object.getOwnPropertyNames(dom.window));
    for (let i = 0; i < 2; i++) for (const file of INJECT_FILES) dom.window.eval(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"));
    const added = Object.getOwnPropertyNames(dom.window).filter((n) => !before.has(n));
    expect(added).toEqual(["__jf"]);
    expect(Object.keys(dom.window.__jf).sort()).toEqual(["CANNOT_TELL", "HOLD_MS", "acceptsFile", "applyAll", "applyPlan", "attachFile", "belongsElsewhere", "chooseConfirmed", "clearHighlights", "closeList", "describeFields", "dom", "drawnAnswer", "fileInfo", "fullQuestion", "givesConsent", "highlight", "holdSubmit", "holdsOnly", "holdsUnread", "isGeneric", "keepPick", "labelOf", "listOptions", "lists", "namesOf", "onUse", "openList", "optionButtonsOf", "ownBlock", "picks", "planTarget", "pressConfirmed", "pressOption", "pressed", "questionOf", "readBack", "readOptions", "rememberPick", "saysSubmit", "scanForm", "settle", "takesSeveral", "toldByAnswers"]);
  });
  it("labels.js and fill.js fail loudly when dom.js was not injected first", () => {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
    expect(() => dom.window.eval(readFileSync(new URL("../src/labels.js", import.meta.url), "utf8"))).toThrow(/dom\.js/);
  });
  it("labels.js fails loudly when question.js was not injected before it", () => {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
    dom.window.eval(readFileSync(new URL("../src/dom.js", import.meta.url), "utf8"));
    expect(() => dom.window.eval(readFileSync(new URL("../src/labels.js", import.meta.url), "utf8"))).toThrow(/question\.js/);
  });
  it("fill.js fails loudly when labels.js was not injected before it", () => {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
    dom.window.eval(readFileSync(new URL("../src/dom.js", import.meta.url), "utf8"));
    expect(() => dom.window.eval(readFileSync(new URL("../src/fill.js", import.meta.url), "utf8"))).toThrow(/labels\.js/);
  });
  it("press.js fails loudly when fill.js was not injected before it", () => {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
    for (const file of ["dom.js", "question.js", "labels.js"]) dom.window.eval(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"));
    expect(() => dom.window.eval(readFileSync(new URL("../src/press.js", import.meta.url), "utf8"))).toThrow(/fill\.js/);
  });
  it("combo.js fails loudly when fill.js was not injected before it", () => {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
    for (const file of ["dom.js", "question.js", "labels.js"]) dom.window.eval(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"));
    expect(() => dom.window.eval(readFileSync(new URL("../src/combo.js", import.meta.url), "utf8"))).toThrow(/fill\.js/);
  });
  it("no source file but press.js uses click(), and none uses submit(), requestSubmit, or form submission APIs", () => {
    for (const file of [...INJECT_FILES, "match.js", "record.js"]) {
      const text = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      if (file !== "press.js") expect(text, file).not.toMatch(/\.click\s*\(/); // what press.js may press is pinned in safety.test.js
      expect(text, file).not.toMatch(/\.submit\s*\(|requestSubmit|dispatchEvent\(\s*new\s+\w*MouseEvent|["']click["']\s*[,)]/);
    }
  });
});

describe("toolbar icons", () => {
  it("manifest declares icons and the action icon", () => {
    const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    for (const declared of [manifest.icons, manifest.action.default_icon]) {
      expect(Object.keys(declared).sort()).toEqual(["128", "16", "32", "48"]);
      for (const [size, rel] of Object.entries(declared)) {
        const png = readFileSync(new URL(`../${rel}`, import.meta.url));
        expect(png.subarray(1, 4).toString(), rel).toBe("PNG");
        expect([png.readUInt32BE(16), png.readUInt32BE(20)], rel).toEqual([Number(size), Number(size)]);
      }
    }
  });
  it("the manifest needs Chrome 123, the first with light-dark() that the panel tokens use", () => {
    const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    expect(manifest.minimum_chrome_version).toBe("123");
    expect(readFileSync(new URL("../src/panel.css", import.meta.url), "utf8")).toContain("light-dark(");
  });
});
