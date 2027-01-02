// api.js: the client for the local manager's /api/ext/* routes. An ES module for the panel.
//
// Every request is a POST (ping, jobs and file included): Chrome always sends the extension's Origin on a POST, but it may
// omit it on a cross-origin GET when the extension has host access to the active tab (the manager's own tab, say), and the
// server's origin gate would then answer 403. A body-less POST needs no content type.
//
// Every request carries the pairing token in `x-jf-pair-token`, never follows a redirect, sends no cookies, is cached
// nowhere and aborts after 15 seconds (Generate and Approve wait longer). A non-2xx answer becomes an ApiError { status, body, kind }; a failure with no
// answer (server down, redirect, abort) is an ApiError with status 0 and kind "network" or "timeout". Nothing here logs.

export const DEFAULT_SERVER = "http://127.0.0.1:4827";
export const REQUEST_TIMEOUT_MS = 15_000;
const SERVER_URL = /^http:\/\/(127\.0\.0\.1):(\d{1,5})\/?$/;
const MAX_PORT = 65_535;
const TOKEN_HEADER = "x-jf-pair-token";
// Approve documents renders a PDF in Chrome on the manager. The server allows 180 s for the render plus 60 s each for validate and
// index, and a little for the queue: the panel waits longer than all of that (safety.test.js compares it with the server's limits).
export const APPROVE_TIMEOUT_MS = 330_000;
// Generate answers once the run has started or is queued. Before that the manager may read the posting from the job board and move the job, and
// each of those is a write, a validate and an index of up to 60 s (safety.test.js compares it with the server's limit).
export const GENERATE_TIMEOUT_MS = 390_000;
// The manager refuses a bigger file than this for the panel's Open button; the panel holds the same line.
export const MAX_VIEW_BYTES = 2 * 1024 * 1024;
// A draft or a note is text: whatever type the server sent, the tab shows it as plain text, so nothing in it can run.
const TEXT_FILE = /\.(md|txt|html?|ya?ml|json|csv)$/i;

export class ApiError extends Error {
  constructor(status, body = null, kind = "http") {
    super(kind === "http" ? `request failed with status ${status}` : `request failed: ${kind}`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.kind = kind;
  }
}

/**
 * The only server URLs the panel accepts and the token is ever sent to: http://127.0.0.1:<port>. `localhost` is refused on
 * purpose: the server listens on 127.0.0.1 only, so the extension accepts exactly that host (as its CSP connect-src does).
 */
export function validateServerUrl(raw) {
  if (typeof raw !== "string") return { ok: false, error: "Server URL must be text." };
  const match = raw.trim().match(SERVER_URL);
  const port = match ? Number(match[2]) : 0;
  if (!match || port < 1 || port > MAX_PORT) {
    return { ok: false, error: "Server URL must look like http://127.0.0.1:4827 (http, 127.0.0.1 and a port)." };
  }
  return { ok: true, url: `http://${match[1]}:${port}` };
}

/**
 * The port of a valid local server URL as a number, or null. Read from the URL text with the same pattern as
 * validateServerUrl: `new URL(...).port` is "" for the default port 80, which would show as "127.0.0.1:".
 */
export function serverPort(raw) {
  const match = typeof raw === "string" ? raw.trim().match(SERVER_URL) : null;
  const port = match ? Number(match[2]) : 0;
  return port >= 1 && port <= MAX_PORT ? port : null;
}

async function readBody(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function createClient(base, token, fetchImpl = (...args) => fetch(...args), urlApi = URL) {
  const checked = validateServerUrl(base);
  if (!checked.ok) throw new TypeError(checked.error);
  if (typeof token !== "string" || token.trim() === "") throw new TypeError("A pairing token is required.");
  const root = checked.url;

  async function send(path, { method = "POST", body, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const headers = { [TOKEN_HEADER]: token };
    if (body !== undefined) headers["content-type"] = "application/json";
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      return await fetchImpl(`${root}${path}`, {
        method, headers, redirect: "error", credentials: "omit", cache: "no-store", signal: controller.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(0, null, timedOut ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
    }
  }

  async function json(path, options) {
    const response = await send(path, options);
    const body = await readBody(response);
    if (!response.ok || body === null) throw new ApiError(response.status, body);
    return body;
  }

  const post = (path, body) => json(path, { method: "POST", body });

  async function jobsAndRun() {
    const body = await json("/api/ext/jobs");
    // `site_on` false: the case-study site is off (site_url unset), so the panel hides the link state and the merge and deploy words. Anything else reads as on.
    return { jobs: Array.isArray(body.jobs) ? body.jobs : [], run: body.run !== null && typeof body.run === "object" ? body.run : null, siteOn: body.site_on !== false };
  }

  return {
    /** The manager answers { ok: true, version }; any other 200 body is some other service on that port, not a connection. */
    ping: async () => {
      const body = await json("/api/ext/ping");
      if (body === null || typeof body !== "object" || body.ok !== true) throw new ApiError(502, null);
      return body;
    },
    jobs: async () => (await jobsAndRun()).jobs,
    /** The jobs and the runner's state (`run`: state, kind, job, available, unavailable_reason), or null when the server sent none. */
    jobsAndRun,
    /** Sets the job's apply_url. `source` is the origin word the panel stamps ("extension"); a manual pick sends none and stays the owner's. */
    bind: (job, url, source) => post("/api/ext/bind", { job, url, ...(source === undefined ? {} : { source }) }),
    fillPlan: (job, ats, fields) => post("/api/ext/fillplan", { job, ...(ats ? { ats } : {}), fields }),
    value: (key) => post("/api/ext/value", { key }),
    /**
     * Show in Finder and Copy path for one resume or cover letter file of a job. The answer to reveal carries no path; file-path is the one route
     * that returns a path, for the one file, through the same gate as the upload (the manager refuses with its own words).
     */
    reveal: (job, name) => post("/api/ext/reveal", { job, name }),
    filePath: (job, name) => post("/api/ext/file-path", { job, name }),
    /**
     * Draft answer. A draft starts only from the panel's own confirmation (answer-actions.js); the server refuses it without confirm: true and counts
     * it against its own daily limit. The status carries the draft text only when it is ready or needs edits; a held draft carries none.
     */
    answerStart: (job, question, maxChars) => post("/api/ext/answer", { job, question, max_chars: maxChars, confirm: true }),
    answerStatus: (job, n) => post("/api/ext/answer-status", { job, n }),
    answerCheck: (job, n, text) => post("/api/ext/answer-check", { job, n, text }),
    /**
     * Plan with Claude. A plan starts only from the panel's own confirmation (form-plan-actions.js startPlan); the server refuses it without
     * confirm: true and counts it against its own daily limit. `body` is { url, ats, fields, slots } as form-plan-flow.js builds it (never
     * sent to the fill-plan route, which refuses the keys a plan needs). The answers carry the plan's status and checked rows, never a bank
     * value; only formPlanValues does, for the rows of one checked plan, on the applicant's Fill with plan press.
     */
    formPlan: (job, body) => post("/api/ext/form-plan", { job, ...body, confirm: true }),
    formPlanStatus: (job, n) => post("/api/ext/form-plan-status", { job, n }),
    /** `edit` is { kind: "answer" | "draft", id, text } or { kind: "approve" | "choice", id, value }. A text edit takes one answer-check slot on the server. */
    formPlanEdit: (job, n, edit) => post("/api/ext/form-plan-edit", { job, n, ...edit, confirm: true }),
    formPlanValues: (job, n) => post("/api/ext/form-plan-values", { job, n, confirm: true }),
    formPlanCancel: (job, n) => post("/api/ext/form-plan-cancel", { job, n }),
    /**
     * Apply with Claude. A start comes only from the applicant's press in the panel; the server refuses it without confirm: true and counts it
     * against its own daily limit. `page` of a scan is the form's page number and `body` is { url, ats, fields, slots }, where url is the address
     * of the run's tab and a field may say cut: true. `change` is any of { state: "working" | "paused", tab, hold }: hold names the scan the page
     * is held for, or is null when it is not held. No answer carries a saved value, a path or log text.
     */
    applyRun: (job) => post("/api/ext/apply-run", { job, confirm: true }),
    applyRunStatus: () => post("/api/ext/apply-run-status", {}),
    applyRunScan: (job, n, page, body) => post("/api/ext/apply-run-scan", { job, n, page, ...body }),
    applyRunAnswer: (job, n, k, answers) => post("/api/ext/apply-run-answer", { job, n, k, answers }),
    applyRunState: (job, n, change) => post("/api/ext/apply-run-state", { job, n, ...change }),
    applyRunCancel: (job, n, reason) => post("/api/ext/apply-run-cancel", { job, n, ...(reason ? { reason } : {}) }),
    /** The Answers tab: every bank entry's key, question, labels, policy and whether a value is stored. Never a value; the comp entry is not listed. */
    bank: async () => {
      const body = await post("/api/ext/bank", {});
      return Array.isArray(body.entries) ? body.entries : [];
    },
    record: (payload) => post("/api/ext/record", payload),
    /**
     * The bytes of one resume or cover-letter file, for Fill and attach (the server serves nothing else with purpose=upload
     * and refuses unless the job is tailored, ready and its case-study link is live: a refusal is an ApiError with its body).
     */
    uploadFile: async (job, name) => {
      const response = await send(`/api/ext/file?job=${encodeURIComponent(job)}&name=${encodeURIComponent(name)}&purpose=upload`);
      if (!response.ok) throw new ApiError(response.status, await readBody(response));
      return response.arrayBuffer();
    },
    /**
     * Generate, Cancel and Approve documents (owner override 2026-10-25). The server refuses a run or an approval without
     * `confirm: true`; the panel sends it only after its own two-step confirmation (docs-actions.js).
     */
    runStart: (job) => json("/api/ext/run", { method: "POST", body: { job, confirm: true }, timeoutMs: GENERATE_TIMEOUT_MS }),
    /** With a job: how that job's own newest run stands, whatever else has started since. */
    runStatus: (job) => post("/api/ext/run-status", job ? { job } : {}),
    runCancel: (job) => post("/api/ext/run-cancel", { job }),
    approve: (job) => json("/api/ext/approve", { method: "POST", body: { job, confirm: true }, timeoutMs: APPROVE_TIMEOUT_MS }),
    /**
     * Find jobs (polish wave). A search starts only from the panel's own two-step confirmation (find-actions.js); the server refuses it
     * without `confirm: true`, and it counts against the same daily cap as Generate. `findStatus` and `findCancel` are the run-status
     * and run-cancel routes (a find run's "job" is its run id). The candidates come back masked, without any description.
     */
    findRun: (mode, text) => post("/api/ext/find-run", { mode, ...(text ? { text } : {}), confirm: true }),
    findStatus: () => post("/api/ext/run-status", {}),
    findCancel: (run) => post("/api/ext/run-cancel", { job: run }),
    candidates: () => post("/api/ext/candidates", {}),
    candidateDecide: (run, item, decision, reason) => post("/api/ext/candidate-decide", { run, item, decision, ...(reason ? { reason } : {}), confirm: true }),
    /** "Add this page as a job": one candidate from the tab's title, company, address and the page text read on the applicant's click. No run. */
    pageCandidate: ({ title, company, url, text }) => post("/api/ext/page-candidate", { title, company, url, text, confirm: true }),
    /**
     * Save to bank (owner request 2026-11-28): one new bank entry for a form question no entry matches, from the applicant's own answer
     * on their click. The manager makes the key, refuses pay and sensitive questions and caps the day; it answers { ok, key }, never the value.
     */
    bankAdd: (label, value) => post("/api/ext/bank-add", { label, value, confirm: true }),
    /** "Check again": the server asks the hosted site whether the job's case-study link is live (never from its cache). */
    linkCheck: (job) => post("/api/ext/link-check", { job }),
    /**
     * A job material as an object URL (fetched with the token header) for the applicant to read: `purpose=view`, which the
     * manager serves without the attach gate. The caller revokes it with URL.revokeObjectURL.
     */
    fileBlobUrl: async (job, name) => {
      const response = await send(`/api/ext/file?job=${encodeURIComponent(job)}&name=${encodeURIComponent(name)}&purpose=view`);
      if (!response.ok) throw new ApiError(response.status, null);
      const blob = await response.blob();
      if (blob.size > MAX_VIEW_BYTES) throw new ApiError(413, { code: "too-large" });
      return urlApi.createObjectURL(TEXT_FILE.test(name) ? new Blob([blob], { type: "text/plain;charset=utf-8" }) : blob);
    },
  };
}
