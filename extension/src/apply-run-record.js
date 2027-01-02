// apply-run-record.js: what an Apply run leaves for the record (record-actions.js, watch-actions.js).
//
// Claude fills the form, so the panel keeps no list of what was written: it reads the page instead. Each look keeps that page's answers in the tab's
// record snapshot (bindings.js), one page beside the other, with where each came from:
//   bank       a saved answer: a question Claude fills from the bank, when the page holds that answer, or a legal answer the applicant confirmed
//   generated  a drafted answer, as long as the page holds exactly the draft the manager checked
//   user       everything else, and whatever the applicant changed while they had the page
// An answer keeps its source while its value stays. At the hand-over the submission watch starts on the run's tab; until a confirmation page shows, the
// page is read again on every poll, so what the applicant changes is what is recorded. Nothing here records anything.

import { MAX_RUN_PAGES, isAnswered, isSamePage } from "./apply-run-flow.js";
import { legalRows } from "./apply-run-answers.js";
import { lookAt, pageIn, readShown, signInOf } from "./apply-run-page.js";
import { namesPay } from "./apply-run-pay.js";
import { getRecordSnapshot, saveRecordSnapshot } from "./bindings.js";
import { matchTab, normalizeUrl } from "./match.js";
import { coverModeFor, defaultAts, fieldKeys } from "./record-flow.js";
import { WITHHELD, buildRecordRows, rowsFromSnapshot, snapshotRows, textDigest } from "./record.js";

const NOT_KEPT = "The answers on this page could not be kept for the record. Use Mark applied before you leave the page.";
/** The reasons `jf` gives for a question whose answer is never kept (jobfinder/applyrun_form.py): pay, and a saved answer only the applicant types. */
const NEVER_KEPT = new Set(["pay", "a saved answer the applicant types"]);
const KEPT_SOURCES = new Set(["bank", "generated"]);

/** At least half of a page's questions are here: it is that page (the applicant may have gone back to it). */
const isPage = (names, now) => names.length > 0 && names.filter((name) => now.has(name)).length * 2 >= names.length;

/** What the applicant signs in with is nothing to keep. A page with a password box that Claude was given to fill is a form. */
const isPrivate = (looked, form) => looked.signIn || (looked.isAccount && !((form?.rows.length ?? 0) > 0 && isSamePage(looked.fields, form)));

/** What the manager said about the questions of this very page. Ids count from the top, so a new question moves them and a new page starts them again: the words decide. */
function ofThisPage(form, fields) {
  if (!form) return form;
  const byId = new Map(fields.map((field) => [field.id, field]));
  const findFor = (row) => {
    const isIt = (field) => field !== undefined && (row.widget === undefined || field.widget === row.widget) && (field.label === row.label || (field.id === row.id && row.label.includes("[amount]")));
    return isIt(byId.get(row.id)) ? byId.get(row.id) : fields.find(isIt);
  };
  const here = (rows) => rows.map((row) => ({ row, field: findFor(row) })).filter(({ field }) => field).map(({ row, field }) => ({ ...row, id: field.id }));
  return { ...form, rows: here(form.rows), slots: here(form.slots) };
}

const pagesOf = (rows) => {
  const pages = new Map();
  for (const row of rows) pages.set(row.page, [...(pages.get(row.page) ?? []), row.field]);
  return pages;
};

/** Where the answer now in a field came from, as a plan item for record.js, or null for the applicant's own. */
function sourceOf({ field, value, earlier, row, legal, draft, claude, isSaved }) {
  const item = (source, key, text) => ({ id: field.id, label: field.label, widget: field.widget, action: "fill", source, ...(key ? { key } : {}), digests: [textDigest(text)] });
  if (claude && row?.kind === "fill") return isSaved === true ? item("bank", row.key, value) : null;
  if (earlier && earlier.value === value) return KEPT_SOURCES.has(earlier.source) ? item(earlier.source, earlier.canonical_key, value) : null;
  if (legal?.state === "done" && !earlier) return item("bank", row.key, value);
  if (!claude) return null;
  return draft !== undefined && draft === textDigest(value) ? item("generated", null, value) : null;
}

/**
 * Files that were attached where the page (Greenhouse) put their name in place of the upload box, so no question is left to read. `before`: this page's
 * rows of the last look, for when the run's form is not known any more. `known`: rows that name their file already.
 */
function attachedRows(text, form, before, known) {
  const isKnown = (file) => known.some((row) => row.type === "file" && [row.value].flat().includes(file));
  const slots = [...(form?.slots ?? []).filter((slot) => slot.file), ...before.filter((row) => row.type === "file" && typeof row.value === "string").map((row) => ({ label: row.label, file: row.value }))];
  return slots.filter(({ file }, index) => text.includes(file) && !isKnown(file) && slots.findIndex((one) => one.file === file) === index)
    .map(({ label, file }) => ({ label, type: "file", value: file, source: "user", read_back: true, field: `file ${label}` }));
}

export function createRunRecord(app) {
  const { state, deps } = app;
  const { chrome } = deps;
  const session = () => chrome.storage.session;
  const known = new Map(); // tab -> the questions of each page seen (a page may hold none that is answered yet)
  const bases = new Map(); // tab -> what its last page with questions already showed, for the watch

  const ofRun = async (tabId, jobId) => {
    const kept = await getRecordSnapshot(session(), tabId);
    return kept?.run && kept.job === jobId ? kept : null;
  };

  function pageNumber(tabId, rows, names) {
    if (!known.has(tabId)) known.set(tabId, pagesOf(rows));
    const pages = known.get(tabId);
    const now = new Set(names);
    const number = [...pages].find(([, questions]) => isPage(questions, now))?.[0] ?? Math.max(0, ...pages.keys()) + 1;
    pages.set(number, names);
    return number;
  }

  /** The rows of one page, and the questions whose answer is never kept (pay and other copy-only ones). */
  function rowsOf({ fields, seen }, names, earlier, { form, claude }) {
    const { legal, drafted, isSaved } = state.applyRun;
    const kinds = new Map((form?.rows ?? []).map((row) => [row.id, row]));
    const confirmed = new Map(legalRows(form).map(({ row, name }) => [row.id, legal.get(name)]));
    const rows = [];
    for (const field of fields) {
      const value = seen[field.id];
      if (!isAnswered(value)) continue;
      const name = names.get(field.id);
      const item = typeof value === "string" ? sourceOf({ field, value: value.trim(), earlier: earlier.get(name), row: kinds.get(field.id), legal: confirmed.get(field.id), draft: drafted.get(name), claude, isSaved: isSaved.get(field.id) }) : null;
      for (const row of buildRecordRows(item ? [item] : [], seen, [field], { filled: [field.id] })) rows.push({ ...row, field: name });
    }
    const hidden = fields.filter((field) => {
      const row = kinds.get(field.id);
      return (row?.kind === "yours" && NEVER_KEPT.has(row.why)) || (row?.kind !== "fill" && namesPay(field.label));
    }).map((field) => names.get(field.id));
    return { rows, hidden };
  }

  /** Puts one page's answers beside those of the other pages. True when that changed anything. */
  async function save(tabId, job, looked, { form: sorted, claude }) {
    if (isPrivate(looked, sorted)) return false;
    const about = { form: ofThisPage(sorted, looked.fields), claude };
    const kept = await ofRun(tabId, job.id);
    const others = kept?.rows ?? [];
    const names = fieldKeys([], looked.fields);
    const page = pageNumber(tabId, others, [...names.values()]);
    const earlier = new Map(others.filter((row) => row.page === page).map((row) => [row.field, row]));
    const { rows, hidden } = rowsOf(looked, names, earlier, about);
    rows.push(...attachedRows(looked.shown.text, sorted, [...earlier.values()], [...rows, ...others.filter((row) => row.page !== page)]));
    if (rows.length === 0 || page > MAX_RUN_PAGES) return false; // a form that was cleared after it was sent takes nothing away
    const secret = new Set([...(kept?.run.hidden ?? []), ...hidden]);
    const now = snapshotRows(rows, []).map((row) => ({ ...row, page, ...(secret.has(row.field) ? { value: WITHHELD } : {}) }));
    const all = [...others.filter((row) => row.page < page), ...now, ...others.filter((row) => row.page > page)];
    const uploadedNames = [...new Set(all.filter((row) => row.type === "file").flatMap((row) => row.value))];
    if (kept && JSON.stringify([kept.rows, kept.uploadedNames, kept.run.hidden]) === JSON.stringify([all, uploadedNames, [...secret]])) return false;
    await saveRecordSnapshot(session(), tabId, {
      job: job.id, tabUrl: kept?.tabUrl ?? normalizeUrl(looked.tab.url), how: "apply_url", ats: defaultAts(job, looked.tab.url), rows: all, filledLabels: [], uploadedNames, run: { hidden: [...secret] },
    });
    return true;
  }

  const snapOf = (tabId, job, { tab, frameId, frameOrigin }) => ({ tabId, url: tab.url, title: tab.title ?? "", job, fill: { frameId, frameOrigin } });

  /** One look at the run's page: `claude` is true while only Claude could have changed it. Never stops the run. */
  async function keepPage(looked, { claude }) {
    const { job, tabId, form } = state.applyRun;
    if (looked === null || looked.fields.length === 0 || isPrivate(looked, form)) return;
    try {
      await save(tabId, job, looked, { form, claude });
      if (!claude) bases.set(tabId, { snap: snapOf(tabId, job, looked), base: await app.actions.watchBaseline(snapOf(tabId, job, looked)) });
    } catch {
      state.applyRun.note = NOT_KEPT;
    }
  }

  /** The run is over and the page is the applicant's: from here on the tab is watched for the confirmation page. */
  async function handOver() {
    const { job, tabId } = state.applyRun;
    if (tabId === null || (await ofRun(tabId, job.id)) === null) return;
    const last = bases.get(tabId);
    if (last) await app.actions.watchStart(last.snap, last.base);
  }

  /** What the page of an ended run holds now. The Fill step may have numbered the questions of this tab itself: then its numbers stay. */
  async function lookAgain(tabId, origins) {
    const { fill, tab } = state;
    if (tab?.id !== tabId || !fill.scanned) return lookAt(chrome, tabId, origins);
    const now = await chrome.tabs.get(tabId);
    const seen = fill.fields.length === 0 ? {} : await pageIn(chrome, now, fill.frameId).readBack(fill.fields.map((field) => field.id));
    const shown = await readShown(chrome, tabId, fill.frameId);
    return { tab: now, frameId: fill.frameId, frameOrigin: fill.frameOrigin, fields: fill.fields, seen, shown, info: {}, ...signInOf(fill.fields, shown) };
  }

  /** On every poll of the watch, until the confirmation page shows: keeps what the applicant changed, and the watch goes on from there. */
  async function keepAfterRun(tabId, watcher) {
    const job = state.jobs.find((one) => one.id === watcher.job);
    if (!job || state.fill.busy || (await ofRun(tabId, job.id)) === null) return;
    const looked = await lookAgain(tabId, watcher.frameOrigin ? [watcher.frameOrigin] : []);
    if (looked === null || looked.fields.length === 0) return;
    const shown = matchTab(looked.tab.url, state.jobs)?.job.id;
    if (shown !== undefined && shown !== job.id) return; // another job's form was opened in this tab
    const form = state.applyRun.tabId === tabId ? state.applyRun.form : null;
    if (await save(tabId, job, looked, { form, claude: false })) await app.actions.watchStart(snapOf(tabId, job, looked), { ids: watcher.baseline, textWatch: watcher.textWatch });
  }

  /** For Mark applied: the answers of every page of a run in this tab, read once more. Null when no run filled it. */
  async function runAnswers(tabId, job) {
    if ((await ofRun(tabId, job.id)) === null) return null;
    await keepAfterRun(tabId, { job: job.id, baseline: [], textWatch: false }).catch(() => undefined); // the form is gone: what was kept is what was sent
    const kept = await ofRun(tabId, job.id);
    const count = rowsFromSnapshot(kept?.rows ?? []).rows.length;
    return count > 0 ? { count, cover: coverModeFor(kept.uploadedNames, job.materials) } : null;
  }

  return { keepPage, handOver, actions: { keepAfterRun, runAnswers } };
}
