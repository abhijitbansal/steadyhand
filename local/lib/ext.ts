import { ActionError, loadEnums, runAction, type ActionRequest } from "./actions";
import { allowedHost, authorize, corsHeaders, forbidden } from "./auth";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { recordExtContact } from "./ext-contact";
import { ExtError, jobRef, object, parseFillPlanBody, parseRecordBody, parseValueKey, readJsonBody } from "./ext-input";
import { withTempFile } from "./ext-temp";
import { EXTENSION_ID } from "./extension-id";
import { MAX_VIEW_BYTES, serveMaterial } from "./file-route";
import { runJf } from "./jf";
import { SITE_OFF_LIVE, checkLinkLive } from "./link-live";
import { runRecord } from "./record-run";
import { activeFindMode, cachedAvailability, extensionRunStatus, withWriteGate } from "./runner";
import { SECURITY_HEADERS } from "./security-headers";
import type { LocalContact } from "./types";
import { isUploadName, looksLikeUploadName, uploadFileProblem, uploadRefusal, type FileProblem } from "./upload-gate";

const API_VERSION = 1;
const NOT_FOUND = 404;
const CONFLICT = 409;
/** The statuses at or after "applied" (and withdrawn): the application is recorded. Mirrors RECORDED_STATUSES in extension/src/record-flow.js (safety.test.js fails when they drift). */
export const RECORDED_STATUSES: ReadonlySet<string> = new Set(["applied", "screen", "interview", "offer", "accepted", "declined", "rejected", "ghosted", "withdrawn"]);
const BAD_GATEWAY = 502;
const NOT_RUN = -1;
const MAX_REASON = 300;
const MAX_OPTION_TEXTS = 10; // a dropdown fill item's candidate option texts (jobfinder/fillplan.py)
const MAX_OPTION_TEXT = 300;
const ATS_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PLAN_ACTIONS = ["fill", "copy", "suggest", "manual"] as const;

const PANEL_SOURCE = "extension";
const MSG_JF = "jf could not be run";
const MSG_BANK = "answer bank unavailable";

export type Done = { status: number; body: unknown } | Response;
export const json = (body: unknown, status = 200): Done => ({ status, body });

/** Every real response: security headers, no caching, and CORS only when the caller is the extension. */
function reply(req: Request, done: Done): Response {
  const cors = corsHeaders(req.headers.get("origin"));
  if (done instanceof Response) {
    const headers = new Headers(done.headers);
    for (const [k, v] of new Headers(cors)) headers.set(k, v);
    return new Response(done.body, { status: done.status, headers });
  }
  return Response.json(done.body, { status: done.status, headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store", ...cors } });
}

/** Denials are bare 403s; a request from the extension's own origin may read the 403 (to say "pair again"). */
function denial(req: Request, cfg: LocalConfig): Response {
  if (!allowedHost(req.headers.get("host"), cfg.port)) return forbidden();
  return new Response("forbidden", { status: 403, headers: { ...SECURITY_HEADERS, ...corsHeaders(req.headers.get("origin")) } });
}

function failure(error: unknown): Done {
  if (error instanceof ExtError) return json({ error: error.message }, error.status);
  if (error instanceof ActionError) return json({ ok: false, error: error.message }, error.message === "job not found" ? NOT_FOUND : 400);
  return json({ error: MSG_JF }, BAD_GATEWAY); // anything else may carry jf text: never forwarded
}

export async function serve(req: Request, cfg: LocalConfig, work: () => Promise<Done>): Promise<Response> {
  if (await authorize(req, "ext", cfg)) return denial(req, cfg);
  recordExtContact(); // the Doctor's "last contact": only after the pair token checked out
  try {
    return reply(req, await work());
  } catch (error) {
    return reply(req, failure(error));
  }
}

/** OPTIONS: Host first, then exactly the extension's origin; no pair token (browsers omit custom headers on preflight). */
export async function handlePreflight(req: Request, cfg: LocalConfig): Promise<Response> {
  const origin = req.headers.get("origin");
  if (!allowedHost(req.headers.get("host"), cfg.port) || origin !== `chrome-extension://${EXTENSION_ID}`) return forbidden();
  return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...corsHeaders(origin) } });
}

export const handlePing = (req: Request, cfg: LocalConfig) => serve(req, cfg, async () => json({ ok: true, version: API_VERSION }));

/**
 * Read-only: what the panel may know. `link_live` is only computed for tailored jobs with an active case-study link
 * (null otherwise) and never carries the token. `run` is the headless runner's state and availability: the extension
 * can show it. Starting, cancelling and approving are the four confirmed, capped routes in ext-run.ts (owner override 2026-10-25).
 */
/** The extension knows no queue: a queued run reads as `running` in every answer it gets (this `run` object and `extStatus` in ext-run.ts). */
export const extRunState = (state: string): string => (state === "queued" ? "running" : state);

/** The names of the contacts saved for a company (whole words, as `jf` matches them): the panel shows them before an Apply run starts. Names only. */
function namesAt(company: string, contacts: LocalContact[]): string[] {
  const words = company.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wanted = new RegExp(`(?<![a-z0-9])${words}(?![a-z0-9])`);
  return words === "" ? [] : contacts.filter((c) => wanted.test((c.company ?? "").toLowerCase())).map((c) => c.name);
}

export const handleJobs = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, async () => {
    const { jobs, contacts, site_url: siteUrl, site_on: siteOnField } = await getData();
    const siteOn = siteOnField !== false; // site off: a leftover token is no link to check, and the panel hides the link state
    const live = await Promise.all(jobs.map((j) => (siteOn && j.status === "tailored" && j.link_token ? checkLinkLive({ siteUrl: siteUrl ?? null, token: j.link_token }) : null)));
    const [avail, run] = [await cachedAvailability("tailor", cfg), extensionRunStatus()];
    return json({
      site_on: siteOn,
      jobs: jobs.map((j, i) => ({
        id: j.id, company: j.company, title: j.title, status: j.status, apply_url: j.apply_url, ats: j.ats,
        urls: j.urls, materials: j.materials, record_missing: j.record_missing, record_missing_no_cover: j.record_missing_no_cover,
        link_live: live[i]?.live ?? null, link_live_reason: live[i]?.reason ?? null,
        contacts: j.status === "tailored" ? namesAt(j.company, contacts) : [],
      })),
      run: { state: extRunState(run.state), kind: run.kind, job: run.job, mode: activeFindMode(run), via: run.via, available: avail.available, unavailable_reason: avail.reason },
    });
  });

export function actionBody(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  return object(raw, "request", allowed);
}

/** The claude child writes the tracker too, so the extension's writes wait for it (and a run waits for them). */
export const busyDone = (message: string): Done => json({ error: message }, 409);

const ALREADY_SET = "already-set";

/**
 * The panel's own save (`source: "extension"`) fills a missing link and nothing else: the check runs inside the write queue,
 * against the tracker as it is when the write's turn comes, so a panel with an older job list (a second tab, or a link the
 * owner set or confirmed meanwhile) cannot replace a link. Owner binds (no source: the picker, the manager) overwrite as before.
 */
const keepExistingLink = (job: unknown) => async () => {
  const stored = (await getData()).jobs.find((j) => j.id === job);
  const set = typeof stored?.apply_url === "string" && stored.apply_url !== "";
  return set ? { status: 200, code: ALREADY_SET, error: "the job already has an application link" } : null;
};

export const handleBind = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, () => withWriteGate(async () => {
    const b = actionBody(await readJsonBody(req), ["job", "url", "source"]);
    // The panel records its own saves as "extension"; it cannot claim any other origin.
    if (b.source !== undefined && b.source !== PANEL_SOURCE) throw new ActionError("source is not an allowed value");
    const check = b.source === PANEL_SOURCE ? keepExistingLink(b.job) : undefined;
    const result = await runAction({ action: "bind-apply-url", job: b.job, url: b.url, source: b.source } as ActionRequest, check, "panel");
    if (result.refusal?.code === ALREADY_SET) return json({ ok: true, saved: false, reason: ALREADY_SET });
    if (result.refusal) return json({ ok: false, error: result.refusal.error }, result.refusal.status);
    if (!result.ok && result.validate === NOT_RUN) return json({ ok: false, lines: result.lines }, BAD_GATEWAY);
    return json({ ok: result.ok, validate: result.validate, lines: result.lines });
  }, busyDone));

type PlanItem = {
  id: string; label: string; widget: string; action: string; key: string | null;
  value: unknown; chosen_option: string | null; option_texts: string[] | null; reason: string;
};

const textOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** A fill item's option texts (react-select, typeahead): strings only, capped in count and length; null when jf sent none. */
const textsOrNull = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.filter((t): t is string => typeof t === "string").slice(0, MAX_OPTION_TEXTS).map((t) => t.slice(0, MAX_OPTION_TEXT)) : null;

/** Only the promised keys come back, and a value or chosen option only on a `fill` item. */
function planItem(raw: unknown): PlanItem {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const action = PLAN_ACTIONS.find((a) => a === r.action);
  if (!action || typeof r.id !== "string" || typeof r.label !== "string" || typeof r.widget !== "string") throw new Error("malformed plan");
  const fill = action === "fill";
  const value = fill && ["string", "number", "boolean"].includes(typeof r.value) ? r.value : null;
  return {
    id: r.id, label: r.label, widget: r.widget, action, key: textOrNull(r.key), value,
    chosen_option: fill ? textOrNull(r.chosen_option) : null, option_texts: fill ? textsOrNull(r.option_texts) : null, reason: (textOrNull(r.reason) ?? "").slice(0, MAX_REASON),
  };
}

async function jobAts(job: string): Promise<string | null> {
  try {
    const ats = (await getData()).jobs.find((j) => j.id === job)?.ats;
    return typeof ats === "string" && ATS_NAME.test(ats) ? ats : null;
  } catch {
    return null; // the plan does not depend on it
  }
}

export const handleFillPlan = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, async () => {
    const plan = parseFillPlanBody(await readJsonBody(req));
    const ats = plan.ats ?? (await jobAts(plan.job));
    const result = await withTempFile("fields.json", JSON.stringify(plan.fields), (file) =>
      runJf(["fill-plan", "--fields", file, ...(ats ? [`--ats=${ats}`] : [])]));
    if (result.code !== 0) return json({ error: MSG_BANK }, BAD_GATEWAY);
    let items: PlanItem[];
    try {
      const parsed: unknown = JSON.parse(result.stdout);
      if (!Array.isArray(parsed) || parsed.length !== plan.fields.length) throw new Error("length");
      items = parsed.map(planItem);
    } catch {
      return json({ error: MSG_BANK }, BAD_GATEWAY);
    }
    return json(items);
  });

export const handleValue = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, async () => {
    const key = parseValueKey(await readJsonBody(req));
    // `--key=K`: a key that starts with "-" cannot be read as a flag, and `bank show` is never run without a key.
    // `--value-only`: key, comp and value only; jf prints a laundered comp figure as comp with no value.
    const result = await runJf(["bank", "show", `--key=${key}`, "--value-only"]);
    if (result.code === 1) return json({ error: "unknown key" }, NOT_FOUND);
    if (result.code !== 0) return json({ error: MSG_BANK }, BAD_GATEWAY);
    let entry: unknown;
    try {
      entry = JSON.parse(result.stdout);
    } catch {
      return json({ error: MSG_BANK }, BAD_GATEWAY);
    }
    if (typeof entry !== "object" || entry === null || !("value" in entry)) return json({ error: MSG_BANK }, BAD_GATEWAY);
    const { value } = entry as { value: unknown };
    if (value === null) return json({ error: "no value stored" }, NOT_FOUND);
    return json({ value });
  });

export const handleRecord = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, () => withWriteGate(async () => {
    const raw = await readJsonBody(req);
    const job = jobRef(typeof raw === "object" && raw !== null ? (raw as { job?: unknown }).job : undefined);
    const entry = (await getData()).jobs.find((j) => j.id === job);
    if (!entry) return json({ error: "job not found" }, NOT_FOUND);
    // The one-tap record of the extension's banner works from a panel that may hold an old job list: a job that is already
    // applied (or later) is not recorded a second time from it. Mark applied (no basis) is unchanged.
    const basis = typeof raw === "object" && raw !== null ? (raw as { basis?: unknown }).basis : undefined;
    if (basis === "pre-submit" && RECORDED_STATUSES.has(entry.status)) return json({ error: "already recorded", code: "already-recorded" }, CONFLICT);
    // A submission made without a cover letter is held to the no-cover list; jf apply-record re-checks either way.
    const cover = typeof raw === "object" && raw !== null ? (raw as { cover_letter?: unknown }).cover_letter : undefined;
    const missing = cover === "none" ? entry.record_missing_no_cover : entry.record_missing;
    if (missing.length > 0) return json({ missing }, 409);
    const request = parseRecordBody(raw, (await loadEnums()).apply_methods);
    return runRecord(request, "panel");
  }, busyDone));

const PAYLOAD_TOO_LARGE = 413;

const BAD_REQUEST = 400;

/**
 * The job material as bytes for the panel's attach flow (`purpose=upload`): only the resume PDF and the cover letter
 * pass, only for a tailored, ready job whose case-study link is live, and only a plain file (upload-gate.ts).
 */
async function uploadFile(cfg: LocalConfig, job: string | null, name: string | null): Promise<Done> {
  const notFound = () => serveMaterial(cfg, null, null);
  if (job === null || name === null || !looksLikeUploadName(name)) return notFound();
  const data = await getData();
  if (!isUploadName(name, data.owner?.file_stem ?? null)) return notFound();
  const entry = data.jobs.find((j) => j.id === job);
  if (!entry || !entry.materials.includes(name)) return notFound();
  const refusal = await uploadRefusal(entry, data);
  if (refusal) return json(refusal.body, refusal.status);
  const problem = await uploadFileProblem(cfg.root, job, name, entry.materials);
  if (problem === "missing") return notFound();
  const stopped = uploadProblemDone(problem);
  return stopped ?? serveMaterial(cfg, job, name);
}

/** The refusal for a file the upload gate will not hand over (size, unreadable, not a plain file); null when it is clear. Shared with `/api/ext/file-path`. */
export function uploadProblemDone(problem: FileProblem | null): Done | null {
  if (problem === null) return null;
  if (problem === "too-large") return json({ error: "That file is too large to attach.", code: "too-large" }, PAYLOAD_TOO_LARGE);
  if (problem === "unreadable") return json({ error: "That file could not be read to check it, so it was not attached. Check that it is a readable file in the job folder.", code: "bad-file" }, CONFLICT);
  return json({ error: "That file cannot be attached: it is not a plain PDF or text file in the job folder.", code: "bad-file" }, CONFLICT);
}

/**
 * `purpose=upload` is gated (above). `purpose=view` serves any listed material ungated: it is the panel's Open button, a
 * human reading the file. A resume or cover name with no purpose is a 400, so the attach flow cannot skip the gate by
 * leaving the purpose out. This is a protocol guard for the panel, not a defence against a malicious paired client
 * (which can ask for `view`); other material names work with or without a purpose, as before.
 */
export const handleExtFile = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, async () => {
    const params = new URL(req.url).searchParams;
    const purpose = params.get("purpose");
    const name = params.get("name");
    if (purpose === "upload") return uploadFile(cfg, params.get("job"), name);
    if (purpose === "view") return serveMaterial(cfg, params.get("job"), name, MAX_VIEW_BYTES);
    if (purpose !== null) return json({ error: "unknown purpose" }, BAD_REQUEST);
    if (name !== null && looksLikeUploadName(name)) return json({ error: "purpose is required for this file: upload or view", code: "purpose-required" }, BAD_REQUEST);
    return serveMaterial(cfg, params.get("job"), name, MAX_VIEW_BYTES);
  });

/** "Check again" for the panel: the same two HEAD requests as the manager's button, never from the cache, never the token. */
export const handleExtLinkCheck = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, async () => {
    const { job } = actionBody(await readJsonBody(req), ["job"]);
    const ref = jobRef(job);
    const data = await getData();
    const entry = data.jobs.find((j) => j.id === ref);
    if (!entry) return json({ error: "job not found" }, NOT_FOUND);
    const result = data.site_on === false ? SITE_OFF_LIVE : await checkLinkLive({ siteUrl: data.site_url ?? null, token: entry.link_token ?? null }, { force: true });
    return json({ live: result.live, reason: result.reason });
  });
