// Test harness for the Apply run in the panel: panel-env.js plus a run's own tab, the page hold (the real hold.js, in the page) and a small
// manager that answers the six apply-run routes as local/lib/ext-apply-run.ts does. The beat is driven by hand: env.beat().
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { answerMark } from "../src/apply-run-flow.js";
import { answerMode } from "../src/hold-control.js";
import { installFileShim } from "./file-shim.js";
import { JOBS, json, makeEnv } from "./panel-env.js";

const HOLD = readFileSync("src/hold.js", "utf8");
export const RUN_TAB = 11;
export const FORM_URL = "https://boards.greenhouse.io/acme/jobs/101";
export const SALARY = "412,500";
const LEGAL = "I certify that the information in this application is true.";

export const RUN_FORM = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Notice period <select name="notice"><option value="">Select...</option><option>Two weeks</option><option>A month</option></select></label>
  <label>Why do you want to work on this team? <textarea name="why"></textarea></label>
  <fieldset><legend>${LEGAL}</legend><label><input type="radio" name="legal" value="y">Yes</label><label><input type="radio" name="legal" value="n">No</label></fieldset>
  <label>Desired salary <input name="salary"></label>
  <label>Resume <input type="file" name="resume"></label>
  <button id="next" type="button">Save and Continue</button>
</form></body>`;

/** How the manager's `jf` sorts the questions of RUN_FORM; any other label is asked. */
export const KINDS = {
  "First name": { kind: "fill", key: "first-name", why: "saved answer", marks: [answerMark("Jordan")] },
  [LEGAL]: { kind: "confirm", key: "truthfulness-terms", why: "a legal answer: the applicant confirms it in the panel" },
  "Desired salary": { kind: "yours", why: "pay" },
};

const refuse = (status, code, error) => json({ ok: false, code, error }, status);

/** The manager's side of one run. `log` names what it was told, in order; `run` is the state the tests move on by hand. */
function fakeManager({ kinds = KINDS, startRefusal = null } = {}) {
  const m = { log: [], run: null, gone: false, refusal: startRefusal, scans: [], yours: new Set(), payShown: false, answered: [] };
  let scans = 0;
  const sort = (field) => {
    const found = m.yours.has(field.label) ? { kind: "yours", why: "the applicant answers this" } : (kinds[field.label] ?? { kind: "ask", why: "no saved answer" });
    return { id: field.id, label: field.label, widget: field.widget, required: field.required === true, options: field.options ?? null, ...found };
  };
  const status = () => (m.run === null ? null : structuredClone({ ...m.run, state: m.run.state === "working" && m.run.form?.pending ? "waiting" : m.run.state }));
  const route = (name, handle) => (body) => {
    if (m.gone) throw new TypeError("Failed to fetch");
    if (name !== "start" && name !== "status" && (m.run === null || m.run.state === "ended" || m.run.n !== body.n)) return refuse(409, "no-run", "That apply run is not active any more.");
    return handle(body);
  };
  const takeForm = (page, fields, slots) => {
    const rows = fields.map(sort);
    const same = m.run.form !== null && m.run.form.page === page && JSON.stringify(m.run.form.rows) === JSON.stringify(rows);
    scans += same ? 0 : 1;
    m.run.form = { page, scan: same ? m.run.form.scan : `scan-${scans}`, tab: m.run.form?.tab ?? null, pending: same ? m.run.form.pending : null, rows, slots: slots.map((slot) => ({ id: slot.id, label: slot.label, file: /resume/i.test(slot.label) ? "Jordan-Example-Resume-Acme.pdf" : null })) };
  };
  m.handlers = {
    "POST /api/ext/apply-run": route("start", (body) => {
      m.log.push("start");
      if (m.refusal) return refuse(409, ...m.refusal);
      m.run = { job: body.job, n: (m.run?.n ?? 0) + 1, state: "starting", reason: null, started_at: "2027-01-01T10:00:00Z", form: { page: 0, scan: "", tab: null, pending: null, rows: [], slots: [] } };
      return json({ ok: true, job: body.job, n: m.run.n }, 202);
    }),
    "POST /api/ext/apply-run-status": route("status", () => json({ ok: true, run: status() })),
    "POST /api/ext/apply-run-scan": route("scan", (body) => {
      m.log.push(`scan ${body.page}`);
      m.scans.push(body);
      if (m.refuseScan?.()) return refuse(422, "bad-site", "This page is not on the site of the application form.");
      if (m.payShown) {
        Object.assign(m.run, { state: "ended", reason: "pay-shown" });
        return refuse(409, "pay-shown", "This page shows your pay answer, so Claude was stopped before it could see it. Finish this form yourself.");
      }
      takeForm(body.page, body.fields, body.slots);
      return json({ ok: true, run: status() });
    }),
    "POST /api/ext/apply-run-answer": route("answer", (body) => {
      m.log.push("answer");
      m.answered.push(body);
      const { page, rows, slots } = m.run.form;
      m.run.form.pending = null;
      takeForm(page, rows, slots);
      return json({ ok: true, run: status() });
    }),
    "POST /api/ext/apply-run-state": route("state", (body) => {
      m.log.push([body.state, body.tab && `tab ${body.tab}`, "hold" in body && `hold ${body.hold}`].filter(Boolean).join(" "));
      if (body.state) m.run.state = body.state;
      if (body.tab) m.run.form.tab = body.tab;
      return json({ ok: true, held: m.run.state !== "paused" && !!body.hold && body.hold === m.run.form.scan });
    }),
    "POST /api/ext/apply-run-cancel": route("cancel", (body) => {
      m.log.push(`cancel ${body.reason ?? "stopped"}`);
      Object.assign(m.run, { state: "ended", reason: body.reason ?? "stopped" });
      return json({ ok: true });
    }),
  };
  /** Claude asks: question file `k` with these questions. */
  m.ask = (k, questions) => { m.run.form.pending = { kind: "ask", k, questions: questions.map((one) => ({ label: null, options: null, ...one })) }; };
  m.askAbout = (k, ...labels) => m.ask(k, labels.map((label) => {
    const row = m.run.form.rows.find((one) => one.label === label);
    return { id: row.id, kind: row.options ? "choice" : "text", label, text: `About: ${label}`, options: row.options };
  }));
  m.waitForPage = () => { m.run.form.pending = { kind: "page" }; };
  m.end = (reason) => Object.assign(m.run, { state: "ended", reason });
  return m;
}

/** What Chrome adds for the hold: registered content scripts, and a page script that can ask the worker. */
function addHoldApis(env) {
  const registered = new Map();
  env.registered = registered;
  Object.assign(env.chrome.runtime, { id: "ext" });
  Object.assign(env.chrome.scripting, {
    getRegisteredContentScripts: async ({ ids }) => ids.filter((id) => registered.has(id)).map((id) => registered.get(id)),
    registerContentScripts: async (list) => { for (const one of list) registered.set(one.id, one); },
    updateContentScripts: async (list) => { for (const one of list) registered.set(one.id, { ...registered.get(one.id), ...one }); },
    unregisterContentScripts: async ({ ids }) => { for (const id of ids) registered.delete(id); },
  });
}

export async function makeRunEnv(options = {}) {
  const manager = options.manager ?? fakeManager(options);
  const beats = [];
  const job = { ...JOBS[0], contacts: options.contacts ?? [] };
  const other = { id: 5, windowId: 3, url: options.startUrl ?? FORM_URL, title: "Acme CEO", active: true, status: "complete" };
  const env = makeEnv({
    jobs: [job, ...JOBS.slice(1)], tabUrl: FORM_URL, html: RUN_FORM, extraTabs: [other], grantOnRequest: true, topNeedsGrant: true,
    values: { "first-name": "Jordan", "truthfulness-terms": "Yes", "salary-expectation": "250000" }, ...options,
    handlers: { ...manager.handlers, "POST /api/ext/bank-add": () => json({ ok: true, key: "notice-period" }), ...options.handlers },
    deps: { startBeat: (fn) => { beats.push(fn); return () => beats.splice(beats.indexOf(fn), 1); }, ...options.deps },
  });
  addHoldApis(env);
  const runTab = env.tabs.shift(); // it opens later: openTab()
  runTab.status = "complete";
  env.activate(other);

  /** hold.js as Chrome injects it: into every frame of a registered site, before the page's own scripts. */
  async function injectHold(frameId) {
    const { url, dom } = env.frameDocs.get(frameId);
    const patterns = [...env.registered.values()].flatMap((one) => one.matches);
    if (!patterns.includes(`${new URL(url).origin}/*`)) return;
    dom.window.chrome = { runtime: { id: "ext", sendMessage: () => answerMode(env.chrome, { id: "ext", tab: { id: RUN_TAB }, frameId, url }) } };
    dom.window.eval(HOLD);
    await new Promise((done) => setTimeout(done, 0));
  }
  async function openTab() {
    env.tabs.push(runTab);
    for (const frameId of env.frameDocs.keys()) await injectHold(frameId);
  }
  /** A full page load in the run's tab. */
  async function load(html, url = `${FORM_URL}/step-2`) {
    const dom = new JSDOM(html, { runScripts: "outside-only", url });
    installFileShim(dom.window, {});
    dom.window.__jf = { holdMs: 50 };
    env.frameDocs.set(0, { url, dom });
    runTab.url = url;
    await injectHold(0);
  }
  /** jsdom has no layout: every embedded frame of the page gets a form's size. */
  const sizeFrames = () => { for (const frame of env.frameDocs.get(0).dom.window.document.querySelectorAll("iframe")) frame.getBoundingClientRect = () => ({ width: 600, height: 800, top: 0, left: 0, right: 600, bottom: 800 }); };
  function addFrame(frameId, url, html) {
    const dom = new JSDOM(html, { runScripts: "outside-only", url });
    installFileShim(dom.window, {});
    dom.window.__jf = { holdMs: 50 };
    env.frameDocs.set(frameId, { url, dom });
  }
  const beat = async (times = 1) => { for (let i = 0; i < times; i += 1) { env.clock.now += 3000; await Promise.all(beats.map((fn) => fn())); } };
  const doc = () => env.frameDocs.get(0).dom.window.document;
  manager.refuseScan = () => env.refuseScan === true;
  return Object.assign(env, {
    manager, beats, runTab, other, openTab, load, sizeFrames, addFrame, beat, doc, injectHold,
    hold: () => env.frameDocs.get(0).dom.window.__jf.hold.report(),
    field: (name) => doc().querySelector(`[name=${name}]`),
    section: () => env.q("[data-section=applyrun]"),
    button: (action, text) => env.qa(`[data-section=applyrun] [data-action=${action}]`).find((one) => text === undefined || one.textContent === text) ?? null,
    press(action, text) {
      const found = env.button(action, text);
      if (!found) throw new Error(`no button ${action} ${text ?? ""} in: ${env.section()?.textContent}`);
      if (found.disabled) throw new Error(`${action} is off`);
      found.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    },
    async go(action, text) { env.press(action, text); await settle(); },
  });
}

/** One beat after the press: the run is started, its tab is open and its form is sorted. */
export async function startedEnv(options = {}) {
  const env = await makeRunEnv(options);
  env.app = await env.mount();
  env.press("apply-run");
  await settle();
  await env.openTab();
  env.manager.run.state = "working";
  await env.beat();
  return env;
}

export const settle = async (rounds = 40) => { for (let i = 0; i < rounds; i += 1) await new Promise((done) => setTimeout(done, 1)); };
export { LEGAL };
