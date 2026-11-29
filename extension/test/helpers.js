// Test helpers: load the injected scripts into a jsdom window exactly as chrome.scripting does (classic scripts).
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

/** Injection order: dom.js first, then labels.js and fill.js (both need globalThis.__jf.dom), combo.js (needs fill.js), then attach.js. */
export const INJECT_FILES = ["dom.js", "labels.js", "fill.js", "combo.js", "attach.js"];
const source = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");

export function loadPage(html, { url = "https://boards.example.test/acme/jobs/1" } = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url });
  const win = dom.window;
  for (const file of INJECT_FILES) win.eval(source(file));
  return { dom, win, doc: win.document, jf: win.__jf };
}

export const fixture = (name) => readFileSync(new URL(`../../tests/fixtures/forms/${name}.html`, import.meta.url), "utf8");
export const golden = (name) => JSON.parse(readFileSync(new URL(`./golden/${name}.labels.json`, import.meta.url), "utf8"));
