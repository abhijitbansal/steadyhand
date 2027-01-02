// apply-run-actions.js: an Apply run in the panel (Apply with Claude). Claude fills the form in its own tab; this keeps the page held while it does,
// hands each scanned page to the manager, passes the applicant's answers on, gives them the page when they ask for it, and takes the hold off at the end.
//
// It follows the run's own tab, whichever one is in front. One thing happens at a time (inTurn): a look every three seconds (tick), or one press. The
// manager is the record of where the run is, hold-control.js of which tab it has; a panel that was closed picks both up again (applySync).
//
// Two rules decide everything here:
//   - Claude may act only on a report that the page is held for the scan the manager knows. Every way out of that state first stops the reports.
//   - The page is opened for the applicant only after the manager said "paused" and a call Claude had begun is over; it is held and read again before
//     Claude may go on. A pay answer on the page keeps Claude out until it is gone.

import { ApiError } from "./api.js";
import { applicationUrl } from "./apply-url.js";
import {
  BEAT_MS, EMPTY_LOOKS, HELD_TEXT, MAX_RUN_PAGES, ON_THE_WAY, PERSON_TEXT, REPORT_MS, SETTLE_MS, THEIR_PAGE, canStart, holdList, isAnswered, isSamePage, isTurned, pageMark, refusalText,
} from "./apply-run-flow.js";
import { inventoryOf, isSent, lookAt, pageIn, readShown } from "./apply-run-page.js";
import { createPayMemory, payAnswers, payInBoxes } from "./apply-run-pay.js";
import { createApplyAnswers } from "./apply-run-answers.js";
import { takeApplyAsk } from "./bindings.js";
import { createRunRecord } from "./apply-run-record.js";
import { SUBMIT_STOPPED } from "./fill-actions.js";
import { listEmbeddedFrames } from "./frames.js";
import { addHeldSite, armHold, checkHold, dropHold, holdRun, missingFrame, protectForm, setHold } from "./hold-control.js";
import { isLinkedInUrl } from "./match.js";
import { originPattern } from "./page.js";
import { fieldKeys, planAts } from "./record-flow.js";

/** What the panel shows of a run. Questions and states, and the applicant's own text while they type it; never what the page holds. */
export const emptyApplyRun = () => ({
  stage: "none", // none | live | over
  ask: null, // before the start: { job, contacts, again }
  job: null, n: 0, status: null, form: null, tabId: null, host: "",
  mode: "held", // held | person: who has the page
  turning: false, // the applicant was asked to turn the page
  block: null, // why Claude cannot go on: { kind, host?, origin?, text? }
  facts: new Map(), // question or file id -> whether the page shows an answer there
  isSaved: new Map(), // id of a question Claude fills from the bank -> whether the page shows that saved answer
  changed: new Set(), // labels of held questions that changed while Claude had the page
  legal: new Map(), // name of a legal question -> { question, saved, state, error }
  answers: new Map(), typed: new Map(), drafts: new Map(),
  drafted: new Map(), // question name -> digest of the drafted answer used there (apply-run-record.js)
  gone: false, busy: "", error: "", note: "", end: null,
});

/**
 * What the run needs and the panel never shows: the last scan, the dropdown options read so far, the questions the next page is told from (`before`) and the
 * sign-in the applicant is on (`signInMark`; null: another site).
 */
const freshLocal = () => ({ signInMark: null, fields: null, page: 0, frameId: 0, frameOrigin: "", known: new Map(), before: [], mark: "", looks: 0, endedAt: null, stopBeat: null, reported: false });

const STOPS_CLAUDE = new Set(["no-run", "left-site", "not-held", "frame", "open"]);

/** What the section shows, as text to compare: the log's ticks come last, so a change in them alone can be told apart. */
const FACTS = "\u0000facts";
const viewMark = (run, withFacts = true) => {
  const { facts, isSaved, typed, status, ...rest } = run;
  const shown = JSON.stringify({ ...rest, state: status?.state, reason: status?.reason }, (_key, value) => (value instanceof Map || value instanceof Set ? [...value] : value));
  return withFacts ? `${shown}${FACTS}${JSON.stringify([[...facts], [...isSaved]])}` : shown;
};
const isTyping = () => document.activeElement?.closest?.("[data-section=applyrun]") !== null && document.activeElement?.tagName === "TEXTAREA";

const originOf = (url) => new URL(url).origin;
const hostOf = (url) => new URL(url).hostname;
/** The manager ended the run with its refusal: its reason is the one to show. */
const ENDED = new Set(["pay-shown", "no-run"]);
const isGone = (error) => !(error instanceof ApiError) || error.kind !== "http";

export function createApplyRun(app) {
  const { state, deps } = app;
  const { chrome } = deps;
  let local = freshLocal();
  let tail = Promise.resolve();
  let waiting = 0;
  let synced = false;
  let drawn = "";
  const records = createRunRecord(app);
  const pay = createPayMemory(); // outlives a run: the page of a second one may still show it

  const draw = () => {
    drawn = viewMark(state.applyRun);
    app.rerender("applyrun");
  };
  /** After a look: only when something changed, and a log line alone waits while the applicant types an answer. */
  function drawNews() {
    const mark = viewMark(state.applyRun);
    if (mark === drawn || (isTyping() && viewMark(state.applyRun, false) === drawn.split(FACTS)[0])) return;
    draw();
  }
  const set = (change) => { Object.assign(state.applyRun, change); };
  const isLive = () => state.applyRun.stage === "live";

  /** One thing at a time. A failure is shown, never thrown: the next look starts from what the manager and the page say. */
  function inTurn(what, work, show = draw) {
    waiting += 1;
    const next = tail.then(async () => {
      try {
        await work();
      } catch (error) {
        set({ error: refusalText(error, what) });
      } finally {
        waiting -= 1;
        if (state.applyRun.busy !== "stop") set({ busy: "" });
        show();
      }
    });
    tail = next;
    return next;
  }

  /** A press of the applicant: shown as busy at once, done in its turn. */
  function press(name, what, work) {
    if (state.applyRun.busy) return undefined;
    set({ busy: name, error: "", note: "" });
    draw();
    return inTurn(what, work);
  }

  // ---- what the manager says and is told ----------------------------------------------------------------------------

  function take(status) {
    const run = state.applyRun;
    const form = status.form ?? run.form;
    if (form?.pending?.k !== run.form?.pending?.k) set({ answers: new Map(), typed: new Map() });
    if (form?.page !== run.form?.page) set({ legal: new Map(), changed: new Set(), facts: new Map(), isSaved: new Map(), drafts: new Map() });
    set({ status, form, n: status.n ?? run.n });
  }

  const tell = (change) => app.client.applyRunState(state.applyRun.job.id, state.applyRun.n, change);

  /** Claude may not act on this page any more: said at once, not left to run out. */
  async function unreport() {
    if (!local.reported) return;
    await tell({ hold: null });
    local.reported = false;
  }

  function setTab(tabId) {
    if (!Number.isInteger(tabId) || tabId === state.applyRun.tabId) return;
    set({ tabId });
    app.rerender("fill"); // its buttons are off on this tab
  }

  async function cancel(reason) {
    await app.client.applyRunCancel(state.applyRun.job.id, state.applyRun.n, reason);
  }

  // ---- the page -----------------------------------------------------------------------------------------------------

  /** Protects the scanned page for the scan the manager knows, then reports it. `goOn`: the applicant had the page, or this is the first report. */
  async function holdFor(frameId, goOn) {
    const { form, tabId } = state.applyRun;
    await protectForm(chrome, frameId, form.scan, holdList(local.fields, form));
    const first = form.tab === null || form.tab === undefined;
    await tell({ ...(goOn || first ? { state: "working" } : {}), ...(first ? { tab: tabId } : {}), hold: form.scan });
    if (first) form.tab = tabId;
    local.reported = true;
  }

  const noForm = () => set({ block: { kind: "no-form" } });

  /** The turn of the page is told from here. */
  const watchFrom = (looked) => Object.assign(local, { before: looked.fields, mark: "", looks: 0 });
  /** This page is a step on the way to the form: the next page is still told from the last one of the form. */
  const watchSignIn = (looked) => Object.assign(local, { signInMark: looked === null ? null : pageMark(looked.fields), mark: "", looks: 0 });
  const lastPage = () => (local.before.length > 0 ? local.before : (state.applyRun.form?.rows ?? []));
  const hasMoved = ({ fields }) => lastPage().length === 0 || isTurned(lastPage(), fields);

  /** Gives the page to the applicant because of what is on it. Claude is out first. */
  async function takeBack(block, looked) {
    if (ON_THE_WAY.has(block.kind)) watchSignIn(looked);
    else watchFrom(looked);
    if (state.applyRun.status?.state !== "paused") {
      await tell({ state: "paused" });
      await deps.sleep(SETTLE_MS);
    }
    await setHold(chrome, "person", PERSON_TEXT);
    set({ mode: "person", block });
  }

  /** The answers in the page's pay fields. A saved answer is no pay, whatever stands around it; nor is anything Claude was told to fill, while only Claude has the page. */
  function paidIn({ fields, seen, shown }) {
    const { form, mode } = state.applyRun;
    const rows = form?.rows ?? [];
    const sorted = new Map((local.fields ?? []).map((field) => [field.id, field.label])); // the manager may have masked an amount in its own copy of the words
    const mine = rows.filter((row) => row.kind === "fill" || (row.kind === "ask" && mode === "held"));
    const ids = new Set(mine.map((row) => row.id));
    const wordsOf = (some) => some.map((row) => sorted.get(row.id) ?? row.label);
    const theirs = new Set(wordsOf(rows.filter((row) => !ids.has(row.id))));
    const words = new Set(wordsOf(mine).filter((label) => !theirs.has(label))); // two questions may have the same words
    const isSame = form !== null && form !== undefined && isSamePage(fields, form);
    return [...payAnswers(fields.filter(({ id, label }) => !(isSame ? ids.has(id) : words.has(label))), seen), ...payInBoxes(shown.boxes.filter(({ label }) => !words.has(label)))];
  }

  /** The run's page now. Every reading of it goes through here, so a figure in a pay field is known from the first time anything saw it. */
  async function look() {
    const { tabId, job } = state.applyRun;
    if ((await checkHold(chrome)).reason === "left-site") return null; // Chrome lets nobody read it
    const looked = await lookAt(chrome, tabId, (await holdRun(chrome))?.origins ?? []);
    if (looked !== null) pay.learn(job.id, paidIn(looked));
    return looked;
  }

  /** Why Claude must not see this page, or "": it holds an answer in a pay field, or shows a sum the applicant typed into one, here or before. */
  const payOn = (looked) => (paidIn(looked).length > 0 ? "pay" : pay.isIn(state.applyRun.job.id, shownText(looked)) ? "pay-shown" : "");
  const shownText = ({ fields, seen, shown }) => [shown.text, ...fields.map((field) => `${field.label}\n${[seen[field.id] ?? ""].flat().join(" ")}`)].join("\n");

  /** The same for the sorted page Claude has. */
  async function payNow(page, frameId) {
    const fields = local.fields ?? [];
    const seen = fields.length === 0 ? {} : await page.readBack(fields.map((field) => field.id));
    const looked = { fields, seen, shown: await readShown(chrome, state.applyRun.tabId, frameId, (await holdRun(chrome))?.origins) };
    pay.learn(state.applyRun.job.id, paidIn(looked));
    return payOn(looked);
  }

  /** Hands a held, scanned page to the manager, then protects and reports it. */
  async function sort(number, looked, goOn) {
    const { job, n } = state.applyRun;
    const inventory = await inventoryOf(looked, local.known, deps.now);
    if (inventory.tooMany || number > MAX_RUN_PAGES) {
      await cancel("stopped");
      return set({ end: { reason: "too-long" } });
    }
    if (inventory.submitStopped) set({ note: SUBMIT_STOPPED });
    else if (inventory.changed.length > 0) set({ note: `The page changed an answer by itself while its list was read: ${inventory.changed.join(", ")}. Check it.` });
    const { run } = await app.client.applyRunScan(job.id, n, number, { url: looked.tab.url, ats: planAts(job, looked.tab.url), ...inventory.body });
    take(run);
    Object.assign(local, { fields: looked.fields, before: looked.fields, page: number, frameId: looked.frameId, frameOrigin: looked.frameOrigin });
    await holdFor(looked.frameId, goOn);
    set({ block: null, mode: "held", turning: false });
    await answers.loadLegal(looked.page);
    return readFacts(looked.page);
  }

  const isPlannable = (looked) => looked.fields.some((field) => !["checkbox", "unknown"].includes(field.widget));

  /** The held page has no scan, or changed since: read it. Claude, who may be in the middle of something, is stopped first. */
  async function readPage() {
    const { form } = state.applyRun;
    const number = Math.max(1, form?.page ?? 0);
    if (form?.page > 0) {
      local.reported = true; // a panel that was opened again does not know what the last one reported
      await unreport();
      await deps.sleep(SETTLE_MS);
    }
    const looked = await look();
    if (looked === null) return undefined;
    if (looked.signIn) return takeBack({ kind: "sign-in" }, looked);
    if (!isPlannable(looked)) return noForm();
    const theirs = payOn(looked);
    if (theirs) return takeBack({ kind: theirs }, looked);
    return sort(number, looked, false);
  }

  /** What the page shows as answered: yes or no for each question, never the answer. */
  async function readFacts(page) {
    const { form, tabId } = state.applyRun;
    if (!form || form.rows.length + form.slots.length === 0) return;
    const fields = local.fields ?? [];
    const seen = fields.length === 0 ? {} : await page.readBack(fields.map((field) => field.id));
    const info = form.slots.length === 0 ? {} : await page.fileInfo(form.slots.map((slot) => slot.id));
    const shown = await readShown(chrome, tabId, local.frameId);
    answers.checkSaved(seen);
    await records.keepPage({ tab: await chrome.tabs.get(tabId), frameId: local.frameId, frameOrigin: local.frameOrigin, fields, seen, info, shown }, { claude: true });
    const isAttached = ({ id, file }) => info[id]?.hasFile === true || (Boolean(file) && shown.text.includes(file)); // some pages show the name in place of the upload box
    set({ facts: new Map([...form.rows.map((row) => [row.id, isAnswered(seen[row.id])]), ...form.slots.map((slot) => [slot.id, isAttached(slot)])]) });
  }

  // ---- one look ----------------------------------------------------------------------------------------------------

  const TROUBLE = {
    "no-tab": () => set({ block: { kind: "no-tab" } }),
    "tab-closed": () => cancel("tab-closed"),
    "no-run": () => set({ block: { kind: "hold-gone" } }),
    "left-site": () => takeBack({ kind: "left-site" }, null),
    "not-held": () => { local.looks += 1; if (local.looks > 2) set({ block: { kind: "not-held" } }); },
    frame: ({ host, origin }) => set({ block: { kind: "frame", host, origin } }),
    open: () => setHold(chrome, "on", HELD_TEXT),
    unsorted: () => readPage(),
  };

  async function withClaude() {
    const check = await checkHold(chrome);
    setTab(check.tabId);
    if (!check.ok) {
      if (STOPS_CLAUDE.has(check.reason)) await unreport();
      return TROUBLE[check.reason](check);
    }
    local.looks = 0;
    const { form } = state.applyRun;
    for (const label of check.changed) state.applyRun.changed.add(label);
    if (check.scan === "" || !form || form.page === 0) return readPage();
    if (check.scan !== form.scan && !(local.fields && local.page === form.page && isSamePage(local.fields, form))) return readPage();
    const page = pageIn(chrome, await chrome.tabs.get(check.tabId), check.frameId);
    await pickUp(page, form);
    const theirs = await payNow(page, check.frameId); // a summary that opened, a field that got its value late
    if (theirs) {
      local.reported = true;
      await unreport();
      return takeBack({ kind: theirs }, { fields: local.fields ?? [] });
    }
    if (check.scan !== form.scan) await holdFor(check.frameId, false);
    else {
      await tell({ hold: form.scan });
      local.reported = true;
    }
    local.frameId = check.frameId;
    set({ block: null, mode: "held" });
    return readFacts(page);
  }

  /** After the panel was closed: the scan and the legal questions of the page that is held already. The questions keep their ids while the page does. */
  async function pickUp(page, form) {
    if (local.fields === null) {
      const fields = await page.scan();
      if (isSamePage(fields, form)) Object.assign(local, { fields, before: fields, page: form.page });
    }
    await answers.loadLegal(page);
  }

  /** The applicant has the page: the panel reads along for a pay figure and for the turned page. */
  async function withPerson() {
    const run = await holdRun(chrome);
    if (run === null) return set({ block: { kind: "hold-gone" } });
    setTab(run.tabId);
    if (run.mode !== "person") { // the panel was closed between the pause and the opening
      await deps.sleep(SETTLE_MS);
      const { run: now } = await app.client.applyRunStatus();
      if (now?.state !== "paused") return undefined; // it was the pause of another window's panel, for a press of its own
      await setHold(chrome, "person", PERSON_TEXT);
    }
    set({ mode: "person" });
    if (run.tabId === null) return undefined;
    const check = await checkHold(chrome);
    if (check.reason === "tab-closed") return cancel("tab-closed");
    const looked = check.reason === "left-site" ? null : await look();
    if (looked === null) return undefined;
    if (looked.signIn) return onSignIn(looked);
    const kind = state.applyRun.block?.kind;
    if (ON_THE_WAY.has(kind) && (looked.isLogin || pageMark(looked.fields) === local.signInMark)) return undefined;
    await records.keepPage(looked, { claude: false });
    if (paidIn(looked).length > 0) {
      if (kind !== "pay" || isTurned(local.before, looked.fields)) watchFrom(looked);
      return set({ block: { kind: "pay" } });
    }
    if (kind === "pay" && !isTurned(local.before, looked.fields)) return set({ block: null, turning: true }); // cleared: the next page is waited for all the same
    return state.applyRun.turning || kind === "frame" || THEIR_PAGE.has(kind) ? watchTurn(looked) : undefined;
  }

  /** What they sign in with is nothing to keep. A page that says the application was sent may offer an account, too. */
  function onSignIn(looked) {
    const { form, block, turning } = state.applyRun;
    if (form?.page > 0 && hasMoved(looked) && isSent(looked)) return cancel("finished");
    if (block !== null || turning) return undefined;
    watchSignIn(looked);
    return set({ block: { kind: "sign-in" } });
  }

  /** The applicant was asked to turn the page, or to sign in: two looks at the same new questions, and the run goes on. Without questions it goes on waiting, unless this is the end. */
  async function watchTurn(looked) {
    const mark = pageMark(looked.fields);
    local.looks = mark === local.mark ? local.looks + 1 : 1;
    local.mark = mark;
    const isOnTheWay = ON_THE_WAY.has(state.applyRun.block?.kind);
    if (!(isOnTheWay || hasMoved(looked)) || local.looks < (isPlannable(looked) ? 2 : EMPTY_LOOKS)) return undefined;
    const missing = await missingFrame(chrome);
    if (missing) return set({ block: { kind: "frame", ...missing } }); // Allow is theirs to press, and until then nobody knows what that frame shows
    if (isPlannable(looked)) return goOn();
    if (state.applyRun.form?.page > 0 && (isSent(looked) || (looked.shown.canSubmit && !isOnTheWay))) return cancel("finished");
    return isOnTheWay ? undefined : set({ block: { kind: "empty" } });
  }

  /** The applicant is done: hold first, then read, then let Claude go on. */
  async function goOn() {
    const { form, block } = state.applyRun;
    await setHold(chrome, "on", HELD_TEXT);
    const looked = await look();
    const back = async (why) => { await setHold(chrome, "person", PERSON_TEXT); set({ mode: "person", block: why }); return undefined; };
    if (looked === null) return back({ kind: "loading" });
    const page = form?.page ?? 0;
    const isSignIn = looked.signIn && !(page > 0 && looked.maySignIn && (block?.kind === "sign-in" || block?.kind === "empty")); // told once: a press after that says it is none
    if (isSignIn) {
      watchSignIn(looked);
      return back({ kind: "sign-in" });
    }
    const missing = await missingFrame(chrome);
    if (missing) return back({ kind: "frame", ...missing });
    if (looked.signIn) return block.kind === "empty" ? cancel("finished") : back({ kind: "empty" });
    const turned = page > 0 && hasMoved(looked);
    if (!isPlannable(looked)) {
      if (ON_THE_WAY.has(block?.kind)) return back(block);
      if (!turned) return back({ kind: "no-form" });
      return block?.kind === "empty" || looked.shown.canSubmit || isSent(looked) ? cancel("finished") : back({ kind: "empty" }); // a second I'm done is a yes to the end
    }
    const theirs = payOn(looked);
    if (theirs) {
      if (turned || block?.kind !== theirs) watchFrom(looked);
      return back({ kind: theirs });
    }
    try {
      await sort(page === 0 ? 1 : page + (turned ? 1 : 0), looked, true);
    } catch (error) {
      if (state.applyRun.mode === "held" || ENDED.has(error?.body?.code)) throw error; // sorted and reported, or over: the next look does the rest
      set({ turning: false }); // not tried again at every look, which would lock the page each time
      await tell({ state: "paused", hold: null });
      await deps.sleep(SETTLE_MS);
      return back({ kind: "refused", text: `${refusalText(error, "This page could not be read for Claude")} Press I'm done to try again.` });
    }
    return state.applyRun.mode === "held" ? answers.signedIn() : undefined;
  }

  /** The page is the one Claude was given, not one that came after it. */
  const isClaudes = (looked) => state.applyRun.mode === "held" && local.fields !== null && looked !== null && isSamePage(looked.fields, state.applyRun.form);

  async function finish(reason) {
    if (local.endedAt === null) {
      local.endedAt = deps.now();
      set({ end: state.applyRun.end ?? { reason }, block: null, busy: "" });
      try {
        const now = await look();
        if (isClaudes(now)) await readFacts(pageIn(chrome, now.tab, local.frameId));
        await records.keepPage(now, { claude: false }); // what the page shows now is what the confirmation is judged against
      } catch {
        // the tab is closed or shows another site: what was known stays
      }
      return;
    }
    if (deps.now() - local.endedAt >= SETTLE_MS) await release();
  }

  /** The end: every page is free, the clock stops. */
  async function release(end = state.applyRun.end) {
    local.stopBeat?.();
    local.stopBeat = null;
    await dropHold(chrome);
    await records.handOver();
    set({ stage: "over", end, mode: "person", gone: false, block: null, busy: "" });
    app.rerender("fill");
  }

  async function lookOnce() {
    let run;
    try {
      ({ run } = await app.client.applyRunStatus());
    } catch (error) {
      if (state.applyRun.mode === "person" && state.applyRun.tabId !== null) await look().catch(() => null); // pay typed meanwhile is known all the same
      if (!isGone(error)) return set({ block: { kind: "manager", text: refusalText(error, "Claude's progress could not be read") } });
      return set({ gone: true });
    }
    set({ gone: false });
    const { job, n } = state.applyRun;
    if (run === null || run.job !== job.id || (n > 0 && run.n !== null && run.n !== n)) return release({ reason: "lost" });
    take(run);
    if (run.state === "ended") return finish(run.reason);
    if (run.reason !== null) return undefined; // it is being stopped: the hold stays until it is gone
    return run.state === "paused" ? withPerson() : withClaude();
  }

  const tick = () => (!isLive() || waiting > 0 ? undefined : inTurn("Following Claude failed", lookOnce, drawNews));

  // ---- the start ---------------------------------------------------------------------------------------------------

  function follow(job, change = {}) {
    state.applyRun = { ...emptyApplyRun(), stage: "live", job, host: hostOf(applicationUrl(job).url), ...change };
    local.stopBeat = deps.startBeat(tick, BEAT_MS);
    app.rerender("fill");
  }

  const tabStays = async () => {
    try {
      return (await chrome.tabs.get(state.applyRun.tabId)) !== undefined;
    } catch {
      return false;
    }
  };

  const askFor = async (job) => ({
    job, contacts: Array.isArray(job.contacts) ? job.contacts : [], again: state.applyRun.stage === "over" && state.applyRun.job?.id === job.id && (await tabStays()),
  });

  /** The Apply press. What the applicant should know first is shown with its own Start; with nothing to say it starts. */
  async function askApply(jobId) {
    const job = state.jobs.find((one) => one.id === jobId);
    if (!job || isLive() || state.applyRun.busy) return undefined;
    const ask = await askFor(job);
    if (!ask.again && ask.contacts.length === 0) return startApply(jobId);
    set({ ask, error: "" });
    return draw();
  }

  /** Apply with Claude was pressed on the manager's job page: the job waits here for Start, which alone can ask Chrome for the form's site. */
  async function applyAsked() {
    if (state.phase !== "ok" || !state.tab) return;
    const asked = await takeApplyAsk(chrome.storage.session, state.tab.windowId, deps.now()).catch(() => null);
    if (asked === null) return;
    await chrome.action?.setBadgeText({ tabId: asked.tabId, text: "" }).catch(() => undefined); // its tab is closed
    if (isLive() || state.applyRun.busy) return; // the run that is going on shows, with its Stop
    const job = state.jobs.find((one) => one.id === asked.job);
    if (canStart(job)) set({ ask: await askFor(job), error: "" });
    else set({ ask: null, error: "Claude was not started: this job's documents are not approved yet." });
    draw();
  }

  function cancelApply() {
    set({ ask: null });
    draw();
  }

  /** The form's site and, on a posting that embeds its form from a known host, that one: asked for together, in the press. */
  async function getAccess(job, url) {
    const here = state.match?.job.id === job.id && state.tab && !isLinkedInUrl(state.tab.url) ? await listEmbeddedFrames(chrome, state.tab.id).catch(() => []) : [];
    const origins = [...new Set([originOf(url), ...here.filter((frame) => frame.known).map((frame) => frame.origin)])];
    const patterns = origins.map(originPattern);
    const granted = (await chrome.permissions.contains({ origins: patterns })) || (await chrome.permissions.request({ origins: patterns }));
    return granted === true ? origins : null;
  }

  /** Why nothing may be started now, or "". */
  async function busyReason() {
    const { run } = await app.client.applyRunStatus();
    return run !== null && run.state !== "ended" ? "Claude is filling another application. Stop it, or wait until it is done." : "";
  }

  function startApply(jobId) {
    const job = state.jobs.find((one) => one.id === jobId);
    if (!job || isLive()) return undefined;
    return press("start", "Claude was not started", async () => {
      const { url } = applicationUrl(job);
      if (!url || isLinkedInUrl(url)) return set({ ask: null, error: "This job has no application link Claude may open. Save the company's own form address first." });
      const origins = await getAccess(job, url);
      if (origins === null) return set({ error: `Chrome did not give access to ${hostOf(url)}, so nothing was started. Press Apply again and choose Allow.` });
      const busy = await busyReason();
      if (busy) return set({ error: busy });
      if (await holdRun(chrome)) await dropHold(chrome);
      const armed = await armHold(chrome, { runKey: job.id, origins, url });
      if (!armed.ok) return set({ error: "The page could not be held for Claude, so nothing was started." });
      return launch(job);
    });
  }

  async function launch(job) {
    try {
      const { n } = await app.client.applyRun(job.id);
      local = freshLocal();
      follow(job, { n });
    } catch (error) {
      if (isGone(error)) { // it may have started all the same: the next look tells
        local = freshLocal();
        return follow(job);
      }
      await dropHold(chrome);
      throw error;
    }
    return undefined;
  }

  /** The panel was opened (again): picks up the run the manager has, or frees a page whose run is gone. */
  async function applySync() {
    if (synced || isLive()) return;
    let run;
    try {
      ({ run } = await app.client.applyRunStatus());
    } catch {
      return; // an older manager, or none: nothing to follow, and a hold stays until that is sure
    }
    synced = true;
    const held = await holdRun(chrome);
    const job = state.jobs.find((one) => one.id === run?.job);
    if (run !== null && run !== undefined && job && (run.state !== "ended" || held)) {
      local = freshLocal();
      follow(job, { n: run.n ?? 0, tabId: held?.tabId ?? run.form?.tab ?? null });
      await tick();
    } else if (held && run === null) {
      await dropHold(chrome);
    }
  }

  // ---- the applicant's presses -------------------------------------------------------------------------------------

  /** Stop goes out at once, whatever else is going on. */
  async function stopRun() {
    if (!isLive() || state.applyRun.busy === "stop") return;
    set({ busy: "stop", error: "" });
    draw();
    try {
      await cancel("stopped");
    } catch (error) {
      set({ error: refusalText(error, "Claude could not be stopped") });
    }
    set({ busy: "" });
    draw();
  }

  /** The page is wanted: sign-in, a cookie banner, the first Apply button, or Save and Continue when Claude waits for it. */
  const takePage = () => press("page", "You cannot have the page yet", async () => {
    const turning = state.applyRun.form?.pending?.kind === "page";
    await tell({ state: "paused" });
    await deps.sleep(SETTLE_MS);
    const looked = state.applyRun.tabId === null ? null : await look();
    if (isClaudes(looked)) await readFacts(pageIn(chrome, looked.tab, local.frameId)); // the last of Claude's answers, before the applicant changes any
    if (looked !== null) await records.keepPage(looked, { claude: false }); // and what the page says before they turn or send it
    await setHold(chrome, "person", PERSON_TEXT);
    const signIn = looked?.signIn || state.applyRun.form?.pending?.questions?.some((one) => one.kind === "sign-in");
    watchSignIn(looked);
    set({ mode: "person", turning, block: signIn ? { kind: "sign-in" } : null });
    await toFront();
  });

  const donePage = () => press("done", "Claude cannot go on yet", goOn);

  const showPage = () => press("show", "The form's tab could not be shown", toFront);

  async function toFront() {
    const tab = await chrome.tabs.get(state.applyRun.tabId);
    await chrome.tabs.update(tab.id, { active: true });
    if (typeof tab.windowId === "number") await chrome.windows.update(tab.windowId, { focused: true });
  }

  const byHand = () => press("by-hand", "The form's tab could not be shown", async () => {
    set({ ask: null });
    await toFront();
  });

  /** Allow <host>: the form is embedded from a site nobody has allowed yet. */
  function allowSite() {
    const { block } = state.applyRun;
    if (block?.kind !== "frame") return undefined;
    return press("allow", "The site was not allowed", async () => {
      const granted = await chrome.permissions.request({ origins: [originPattern(block.origin)] });
      const added = granted === true ? await addHeldSite(chrome, block.origin) : { ok: false };
      set(added.ok ? { block: null, turning: state.applyRun.mode === "person" } : { error: `Chrome did not give access to ${block.host}, so Claude cannot fill the form there.` });
    });
  }

  const releasePage = () => press("release", "The page could not be released", async () => {
    await deps.sleep(REPORT_MS + SETTLE_MS); // Claude may begin a call on the last report that long, and then it takes a while
    await release({ reason: "released" });
  });

  /** Runs `work` on the page while Claude keeps its hands off it: it waits for an answer anyway, or it is paused for this. */
  async function aside(work) {
    const { status, form } = state.applyRun;
    const acting = status?.state !== "paused" && !form?.pending;
    if (acting) {
      await tell({ state: "paused" });
      await deps.sleep(SETTLE_MS);
    }
    try {
      await toFront(); // a page that is not shown answers a press too slowly
      await work(pageIn(chrome, await chrome.tabs.get(state.applyRun.tabId), local.frameId), local.fields ?? []);
    } finally {
      if (acting) await workAgain(form);
    }
  }

  /** Claude goes on only on a page that is held now: another window's panel may have opened it for the applicant meanwhile. */
  async function workAgain(form) {
    const check = await checkHold(chrome);
    if (check.reason === "open") return;
    await tell({ state: "working", ...(check.ok && check.scan === form.scan ? { hold: form.scan } : {}) });
  }

  const answers = createApplyAnswers(app, { press, take, aside, stopRun, draw, fieldOf: (id) => local.fields?.find((field) => field.id === id) ?? null, nameOf: (id) => fieldKeys([], local.fields ?? []).get(id), listOf: (id) => local.known.get(fieldKeys([], local.fields ?? []).get(id))?.options });

  function applyStop() {
    local.stopBeat?.();
    local.stopBeat = null;
  }

  return { askApply, cancelApply, startApply, applySync, applyTick: tick, stopRun, takePage, donePage, allowSite, releasePage, byHand, showPage, applyStop, applyAsked, ...records.actions, ...answers.actions };
}
