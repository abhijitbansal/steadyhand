// Test helpers: load the injected scripts into a jsdom window exactly as chrome.scripting does (classic scripts).
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

/** Injection order: dom.js first, then question.js, labels.js and fill.js (each needs the ones before it), press.js and combo.js (need fill.js), then attach.js. */
export const INJECT_FILES = ["dom.js", "question.js", "labels.js", "fill.js", "press.js", "combo.js", "attach.js"];
const source = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");

export function loadPage(html, { url = "https://boards.example.test/acme/jobs/1" } = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url });
  const win = dom.window;
  win.__jf = { holdMs: 50 }; // combo.js waits a second after the last press on a real page
  for (const file of INJECT_FILES) win.eval(source(file));
  return { dom, win, doc: win.document, jf: win.__jf };
}

export const fixture = (name) => readFileSync(new URL(`../../tests/fixtures/forms/${name}.html`, import.meta.url), "utf8");
export const golden = (name) => JSON.parse(readFileSync(new URL(`./golden/${name}.labels.json`, import.meta.url), "utf8"));
