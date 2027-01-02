// Test harness for the panel: a fake `chrome`, a scripted fetch (the REAL api.js client runs on top of it) and a page
// whose scripts are injected the way chrome.scripting does it (files evaluated as classic scripts, functions re-created
// from their source text inside the page, so a function that leans on the panel's closure fails here).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { vi } from "vitest";
import { mountPanel } from "../src/panel-app.js";
import { installFileShim } from "./file-shim.js";

export const SERVER = "http://127.0.0.1:4827";
export const TOKEN = "pair-token-pair-token-pair-token-0000";
export const TAB_URL = "https://boards.greenhouse.io/acme/jobs/101?gh_src=abc#apply";
export const FORM_HTML = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Email <input type="email" name="email"></label>
  <label>Expected salary <input name="salary"></label>
  <label>Why this role? <textarea name="why"></textarea></label>
  <label>Hobbies <input name="hobbies"></label>
</form></body>`;

export const JOBS = [
  { id: "acme-ceo", company: "Acme", title: "CEO", status: "tailored", apply_url: "https://boards.greenhouse.io/acme/jobs/101", ats: "greenhouse", urls: [], materials: ["Jordan-Example-Resume-Acme.pdf", "cover.md"], record_missing: [], record_missing_no_cover: [] },
  { id: "globex-cto", company: "Globex", title: "CTO", status: "pursue", apply_url: null, ats: null, urls: [], materials: [], record_missing: ["resume.pdf", "cover.md"], record_missing_no_cover: ["resume.pdf"] },
  { id: "initech-vp", company: "Initech", title: "VP Engineering", status: "pursue", apply_url: "https://careers.initech.example.test/apply/9", ats: "custom", urls: [], materials: [], record_missing: [], record_missing_no_cover: [] },
];

export const PLAN_SPEC = {
  "First name": { action: "fill", key: "first-name", value: "Jordan" },
  Email: { action: "fill", key: "email", value: "a@example.test" },
  "Expected salary": { action: "copy", key: "salary-expectation" },
  "Why this role?": { action: "manual" },
  Hobbies: { action: "suggest", key: "hobbies", reason: "fuzzy match" },
};

/** The bank listing of POST /api/ext/bank (I-1): no value, no comp entry. `has_value` says whether Copy has anything to copy. */
export const BANK_ENTRIES = [
  { key: "first-name", question: "First name", labels: ["first name", "given name"], policy: "fill", has_value: true },
  { key: "email", question: "Email address", labels: ["email", "e-mail"], policy: "fill", has_value: true },
  { key: "hobbies", question: "What are your hobbies?", labels: ["hobbies", "interests"], policy: "fill-if-preauthorised", has_value: true },
  { key: "visa-notes", question: "Visa notes", labels: ["visa"], policy: "always-ask", has_value: false },
];

export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const read = (name) => readFileSync(join(import.meta.dirname, "..", "src", name), "utf8");

function fakeArea(initial = {}) {
  const data = { ...initial };
  const writes = [];
  const listeners = [];
  // Like Chrome: listeners hear only the keys whose value really changed (a set of the same value, or a remove of a missing key, is silent).
  const changed = (keys) => { if (keys.length > 0) listeners.forEach((fn) => fn(Object.fromEntries(keys.map((key) => [key, {}])), "session")); };
  const differs = (key, value) => !(key in data) || JSON.stringify(data[key]) !== JSON.stringify(value);
  return {
    data, writes,
    onChanged: { addListener: (fn) => listeners.push(fn) },
    async get(key) { return typeof key === "string" ? (key in data ? { [key]: structuredClone(data[key]) } : {}) : structuredClone(data); },
    async set(obj) {
      const keys = Object.keys(obj).filter((key) => differs(key, obj[key]));
      writes.push(structuredClone(obj));
      Object.assign(data, structuredClone(obj));
      changed(keys);
    },
    async remove(key) {
      const keys = [].concat(key).filter((k) => k in data);
      for (const k of keys) delete data[k];
      changed(keys);
    },
  };
}

const event = () => {
  const listeners = [];
  return { addListener: (fn) => listeners.push(fn), emit: (...args) => listeners.forEach((fn) => fn(...args)) };
};

export function makeEnv(options = {}) {
  const {
    jobs = JOBS, tabUrl = TAB_URL, html = FORM_HTML, paired = true, planSpec = PLAN_SPEC, values = { "salary-expectation": "250000", hobbies: "chess" },
    extraTabs = [], local: localInit = {}, ping = () => json({ ok: true, version: 1 }),
  } = options;
  const page = new JSDOM(html, { runScripts: "outside-only", url: tabUrl });
  const shim = installFileShim(page.window, options.fileShim ?? {});
  // Embedded frames: makeEnv({ frames: [{ frameId: 7, url, html }] }) gives each its own document, scripts injected into it one by one.
  // The top frame's own <iframe> elements get a 600 x 800 box (jsdom has no layout) unless frameSizes maps a src substring to [w, h].
  const frameDocs = new Map([[0, { url: tabUrl, dom: page }]]);
  const shims = new Map([[0, shim]]); // the file shim of each frame: shims.get(7).filesOf(input)
  for (const frame of options.frames ?? []) {
    const dom = new JSDOM(frame.html ?? "<!doctype html><body></body>", { runScripts: "outside-only", url: frame.url });
    shims.set(frame.frameId, installFileShim(dom.window, options.fileShim ?? {}));
    frameDocs.set(frame.frameId, { url: frame.url, dom });
  }
  for (const { dom } of frameDocs.values()) dom.window.__jf = { holdMs: 50 }; // combo.js waits a second after the last press on a real page
  for (const iframe of page.window.document.querySelectorAll("iframe")) {
    const hit = Object.entries(options.frameSizes ?? {}).find(([part]) => (iframe.getAttribute("src") ?? "").includes(part));
    const [width, height] = hit ? hit[1] : [600, 800];
    iframe.getBoundingClientRect = () => ({ width, height, top: 0, left: 0, right: width, bottom: height });
  }
  const granted = new Set(); // origin patterns granted through permissions.request (grantOnRequest) in this test
  const injections = [];
  const scripts = [];
  const PAGE_TAB_ID = 11; // the tab the fake page belongs to
  const tab = { id: PAGE_TAB_ID, windowId: 3, url: tabUrl, title: "Acme CEO", active: true };
  const tabs = [tab, ...extraTabs];
  let active = tab; // the tab Chrome reports as active: env.activate() moves it, as a click on another tab would
  const local = fakeArea({ ...(paired ? { "jf.server": SERVER, "jf.token": TOKEN } : {}), ...localInit });
  const session = fakeArea();
  const chrome = {
    storage: { local, session },
    tabs: {
      query: vi.fn(async (q) => (q && q.active ? [active] : tabs).map((t) => ({ ...t }))), // fresh objects, like Chrome
      get: vi.fn(async (id) => {
        const found = tabs.find((t) => t.id === id);
        if (!found) throw new Error(`No tab with id: ${id}.`);
        return { ...found };
      }),
      update: vi.fn(async () => ({})), create: vi.fn(async () => ({})),
      onActivated: event(), onUpdated: event(), onRemoved: event(),
    },
    windows: { update: vi.fn(async () => ({})) },
    downloads: { download: vi.fn(async () => 1) },
    runtime: { getURL: (path) => `chrome-extension://test/${path}` },
    action: { setBadgeText: vi.fn(async () => undefined) },
    // By default a request is refused and nothing is granted (hasAccess: true grants every origin). `grantOnRequest: true` grants the origins a request names.
    permissions: {
      request: vi.fn(async (query) => {
        if (options.grantOnRequest !== true) return false;
        for (const origin of query?.origins ?? []) granted.add(origin);
        return true;
      }),
      contains: vi.fn(async (query) => options.hasAccess === true || (query?.origins ?? []).every((origin) => granted.has(origin))),
    },
    scripting: {
      executeScript: vi.fn(async (injection) => {
        scripts.push(injection);
        if (injection.target.tabId !== PAGE_TAB_ID) throw new Error("wrong tab");
        const ids = injection.target.allFrames ? [...frameDocs.keys()] : injection.target.frameIds ?? [0];
        // A frame other than the top one is readable only when its origin was granted (Chrome skips it for allFrames and refuses it for an explicit frame id).
        // topNeedsGrant: true makes the top frame unreadable until its own origin was granted (no activeTab), like a page the extension was not opened on.
        const readable = (id) => (id === 0 && options.topNeedsGrant !== true) || options.hasAccess === true || granted.has(`${new URL(frameDocs.get(id).url).origin}/*`);
        const reach = (id) => {
          if (!frameDocs.has(id)) return false;
          if (readable(id)) return true;
          if (injection.target.allFrames) return false;
          throw new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host.");
        };
        const reachable = ids.filter(reach);
        if (injection.target.allFrames && reachable.length === 0) throw new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host."); // as Chrome does when it may read no frame at all
        if (injection.files) injections.push({ target: injection.target, files: injection.files, world: injection.world });
        return Promise.all(reachable.map(async (id) => {
          const win = frameDocs.get(id).dom.window;
          if (injection.files) {
            for (const file of injection.files) win.eval(read(file.replace(/^src\//, "")));
            return { frameId: id };
          }
          const fn = win.eval(`(${injection.func.toString()})`);
          const result = await fn(...JSON.parse(JSON.stringify(injection.args ?? []))); // chrome.scripting resolves a returned promise
          return { frameId: id, result: result === undefined ? null : JSON.parse(JSON.stringify(result)) };
        }));
      }),
    },
  };
  const calls = [];
  const handlers = {
    "POST /api/ext/ping": ping,
    "POST /api/ext/jobs": () => json({ jobs }),
    "POST /api/ext/bind": () => json({ ok: true, validate: 0, lines: ["updated"] }),
    "POST /api/ext/fillplan": (body) => json(body.fields.map((f) => ({
      id: f.id, label: f.label, widget: f.widget, action: "manual", key: null, value: null, chosen_option: null, reason: "",
      ...(planSpec[f.label] ?? {}),
    }))),
    "POST /api/ext/reveal": () => json({ ok: true }),
    "POST /api/ext/file-path": (body) => json({ ok: true, path: `/Users/me/my-search/tracker/jobs/${body.job}/${body.name}` }),
    "POST /api/ext/bank": () => json({ ok: true, entries: BANK_ENTRIES }),
    "POST /api/ext/value": (body) => (body.key in values ? json({ value: values[body.key] }) : json({ error: "no value stored" }, 404)),
    "POST /api/ext/record": () => json({ ok: true, validate: 0, lines: ["recorded 4 fields", "index updated"] }),
    "POST /api/ext/file": () => new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } }),
    ...(options.handlers ?? {}),
  };
  const fetchImpl = vi.fn(async (url, init) => {
    const parsed = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: parsed.pathname, search: parsed.search, body, headers: new Headers(init.headers) });
    const handler = handlers[`${init.method} ${parsed.pathname}`];
    if (!handler) return new Response("nope", { status: 404 });
    return handler(body, parsed);
  });
  const written = [];
  const clipboard = { writeText: vi.fn(async (text) => { written.push(text); }) };
  const sleeps = [];
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  const urls = { created: [], revoked: [], blobs: [] };
  const polls = [];
  const clock = { now: 1_000_000 };
  const deps = {
    chrome, fetch: fetchImpl, clipboard, retryDelay: vi.fn(async () => undefined), sleep: vi.fn(async (ms) => { sleeps.push(ms); }),
    now: () => clock.now, // the submission watch's clock and its 5 second poll are driven by hand: env.tick()
    schedulePoll: (fn, ms) => { polls.push({ fn, ms }); return () => undefined; },
    createObjectUrl: (blob) => { urls.blobs.push(blob); const url = `blob:chrome-extension://x/${urls.created.length}`; urls.created.push(url); return url; },
    revokeObjectUrl: (url) => urls.revoked.push(url),
    scheduleRevoke: (fn) => fn(), ...(options.deps ?? {}),
  };
  return {
    root, deps, chrome, page, shim, tab, tabs, local, session, calls, written, clipboard, sleeps, injections, scripts, urls, clock, polls,
    /** One poll of the submission watch, as the 5 second timer would run it. */
    tick: async (advanceMs = 0) => { clock.now += advanceMs; await Promise.all(polls.map((p) => p.fn())); },
    /** The applicant switches to another tab (one of extraTabs, or the page's own tab again); Chrome tells the panel. */
    activate: (next) => { active = next; chrome.tabs.onActivated.emit({ tabId: next.id }); },
    /** The tab moves to another address (and title) as a click on the page would make it. The fake page's own document stays. */
    navigate: (url, title) => { tab.url = url; if (title !== undefined) tab.title = title; },
    mount: () => mountPanel(root, deps),
    callsTo: (path) => calls.filter((c) => c.path === path),
    q: (selector) => root.querySelector(selector),
    qa: (selector) => [...root.querySelectorAll(selector)],
    text: () => root.textContent,
    frameDocs, shims, granted,
    pageValue: (name, frameId = 0) => frameDocs.get(frameId).dom.window.document.querySelector(`[name=${name}]`).value,
    typeInPage: (name, value, frameId = 0) => { frameDocs.get(frameId).dom.window.document.querySelector(`[name=${name}]`).value = value; },
  };
}

export const click = (el) => { if (!el) throw new Error("element not found"); el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })); };
export const setValue = (el, value) => { el.value = value; el.dispatchEvent(new window.Event("input", { bubbles: true })); el.dispatchEvent(new window.Event("change", { bubbles: true })); };
export const setChecked = (el, checked) => { el.checked = checked; el.dispatchEvent(new window.Event("change", { bubbles: true })); };
