/**
 * The panel's five form-plan routes (Plan with Claude): start a plan, poll it, store the applicant's edits, fetch the executable plan for Fill, cancel. They start nothing the manager cannot
 * start: the same runner (its own lane, containment, availability, budget) and the same `jf form-plan` commands. What is new is the door, so the door is narrow:
 *   - the pair token and the extension's Origin (the gate of every /api/ext/* route), POST only, strict bodies;
 *   - an explicit `confirm: true` on the start, the edit and the values, which the panel sends only after its own confirmation;
 *   - the start needs the whole upload gate (a tailored job, clear readiness, a live case-study link) BEFORE it takes a slot, so a billed plan is never refused at Fill; a LinkedIn
 *     address is a 422 before anything else;
 *   - a daily limit of its own (JF_EXT_FORM_PLANS_PER_DAY, default 20, at most 100, 0 or a bad value turns it off), in `ext-form-plans.log` and not in the billed-run or answer ledgers,
 *     reserved BEFORE the start so a ledger that cannot be written means no plan, and given back when the plan does not start or a waiting one is dropped (it never ran, or the
 *     manager went down); a form with any label withheld (refused whole by `jf form-plan request`) keeps its slot (a free refusal would be an oracle for the figure), and so does a
 *     waiting plan that is cancelled (its form passed that test, so a refund would make a cancel the free probe);
 *   - every text edit (an answer or a draft) takes one slot of the answer-check ledger (JF_EXT_ANSWER_CHECKS_PER_DAY) before `jf` runs and never gives it back: a held edit says
 *     the text touched the comp figure, so each is a guess. An approval and a conflict choice carry no text and take none;
 *   - the values route (the one that carries bank values, for the rows of one checked plan) goes through the upload gate again;
 *   - answers carry the structured `FormPlanStatus` only: no log line, no path, no bank value outside the values route.
 */
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { json, serve, type Done } from "./ext";
import { readJsonBody } from "./ext-input";
import { ANSWER_CHECKS_ENV, ANSWER_CHECK_LEDGER, FORM_PLANS_ENV, FORM_PLAN_LEDGER, MAX_ANSWER_CHECKS_PER_DAY, MAX_FORM_PLANS_PER_DAY, answerChecksPerDay, dayKey, formPlansPerDay, releaseRun, reserveRun } from "./ext-ledger";
import { confirmRequired, methodGuard } from "./ext-run";
import { parseFormPlanEdit, parseFormPlanRef, parseFormPlanRequest, parseFormPlanValues } from "./form-plan-input";
import { cancelFormPlan, editFormPlan, readFormPlan, resolveFormPlan, startFormPlan, type PlanResult, type ValuesResult } from "./form-plans";
import { formPlanInFlight } from "./runner";
import { sharedState } from "./shared-state";
import { uploadRefusal } from "./upload-gate";

const ACCEPTED = 202;
const NOT_FOUND = 404;
const CONFLICT = 409;
const UNPROCESSABLE = 422;
const TOO_MANY = 429;
const FAIL_CLOSED = "The plan counter could not be read, so no plan was started. Fill the form yourself, or try again.";
const PLANS_OFF = `Plans from the panel are turned off (${FORM_PLANS_ENV} is 0). Fill the form yourself.`;
const PLANS_INVALID = `${FORM_PLANS_ENV} is not a whole number from 0 to ${MAX_FORM_PLANS_PER_DAY}, so plans from the panel are turned off. Fix it and restart the manager, or fill the form yourself.`;
const CHECKS_FAIL_CLOSED = "The answer check counter could not be read, so the text was not checked. Check it from the manager instead.";
const CHECKS_OFF = `Answer checks from the panel are turned off (${ANSWER_CHECKS_ENV} is 0). Check the text from the manager instead.`;
const CHECKS_INVALID = `${ANSWER_CHECKS_ENV} is not a whole number from 0 to ${MAX_ANSWER_CHECKS_PER_DAY}, so answer checks from the panel are turned off. Fix it and restart the manager, or check from the manager.`;
const ALREADY = "A plan for this job is already being made. Wait for it to finish, or cancel it.";

/** The jobs whose start is between its gate and its answer (one process-wide set: the runner cannot see a start that is still minting its number, so two starts for one job could both pass). */
const starting = sharedState("ext-form-plan-starting", () => new Set<string>());

/** A plan service result as a response: the status and words the service chose, and a `code` only when it has one. */
export function planDone(result: PlanResult, okStatus = 200): Done {
  if (result.ok) return json({ ok: true, plan: result.plan }, okStatus);
  return json({ ok: false, ...(result.code === undefined ? {} : { code: result.code }), error: result.error }, result.status);
}

function valuesDone(result: ValuesResult): Done {
  if (result.ok) return json({ ok: true, rows: result.rows });
  return json({ ok: false, ...(result.code === undefined ? {} : { code: result.code }), error: result.error }, result.status);
}

/** The upload gate for one job, as `/api/ext/file-path` applies it: the job is there, tailored, its records are ready and its case-study link is live. A refusal as a response; null when clear. */
async function gateRefusal(job: string): Promise<Done | null> {
  const data = await getData();
  const entry = data.jobs.find((j) => j.id === job);
  if (!entry) return json({ ok: false, error: "job not found" }, NOT_FOUND);
  const refusal = await uploadRefusal(entry, data);
  return refusal ? json({ ok: false, ...refusal.body }, refusal.status) : null;
}

/** POST /api/ext/form-plan {job, url, ats, fields, slots, confirm: true}: start one plan under the panel's daily limit for plans. */
export const handleExtFormPlan = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const request = parseFormPlanRequest(await readJsonBody(req)); // every field is judged first (a LinkedIn address is a 422 here): a 400 names the field
    if (!request.confirmed) return confirmRequired();
    const cap = formPlansPerDay();
    if (cap.invalid) return json({ ok: false, code: "form-plans-invalid", error: PLANS_INVALID }, UNPROCESSABLE);
    if (cap.limit === 0) return json({ ok: false, code: "form-plans-disabled", error: PLANS_OFF }, UNPROCESSABLE);
    const stopped = await gateRefusal(request.job); // before the slot: a billed plan is never refused at Fill
    if (stopped) return stopped;
    const running = formPlanInFlight(request.job);
    if (running !== null || starting.has(request.job)) return json({ ok: false, code: "running", error: ALREADY, ...(running === null ? {} : { n: running }) }, CONFLICT);
    starting.add(request.job); // no await between the check above and this line
    const today = dayKey(new Date());
    let reserved = false;
    let started = false;
    let withheld = false;
    try {
      const slot = reserveRun(cfg, today, cap.limit, FORM_PLAN_LEDGER); // taken before the plan starts: a ledger that cannot be written means no plan
      if (slot === "unavailable") return json({ ok: false, code: "ledger-unavailable", error: FAIL_CLOSED }, UNPROCESSABLE);
      if (slot === "cap") {
        return json({ ok: false, code: "daily-cap", error: `Daily limit reached: ${cap.limit} plans were made from the panel today. Fill the form yourself, or try again tomorrow.` }, TOO_MANY);
      }
      reserved = true;
      const result = await startFormPlan(cfg, request, "extension", { onDropped: () => releaseRun(cfg, today, FORM_PLAN_LEDGER), onWithheld: () => { withheld = true; } }); // a waiting request keeps its slot until it runs or is dropped
      if (!result.ok) return planDone(result);
      started = true;
      return planDone(result, ACCEPTED);
    } finally {
      if (reserved && !started && !withheld) releaseRun(cfg, today, FORM_PLAN_LEDGER); // the plan did not start: the slot goes back, except for a form refused for a withheld label
      starting.delete(request.job);
    }
  });

/** POST /api/ext/form-plan-status {job, n}: where one plan is. Takes no slot. */
export const handleExtFormPlanStatus = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { job, n } = parseFormPlanRef(await readJsonBody(req));
    return planDone(await readFormPlan(cfg, job, n));
  });

/**
 * POST /api/ext/form-plan-edit {job, n, kind, id, text?, value?, confirm: true}: one thing the applicant did, stored. A text edit (an answer or a draft) is a guess at the comp figure (the answer
 * says `held` for the one text that touches it), so it takes one slot of the answer-check ledger BEFORE `jf` runs and never gives it back; a held answer can only be returned after the
 * reservation succeeded. A body that is not valid takes no slot. An approval and a choice take none.
 */
export const handleExtFormPlanEdit = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { job, n, edit, confirmed } = parseFormPlanEdit(await readJsonBody(req));
    if (!confirmed) return confirmRequired();
    if (edit.kind === "answer" || edit.kind === "draft") {
      const cap = answerChecksPerDay();
      if (cap.invalid) return json({ ok: false, code: "answer-checks-invalid", error: CHECKS_INVALID }, UNPROCESSABLE);
      if (cap.limit === 0) return json({ ok: false, code: "answer-checks-disabled", error: CHECKS_OFF }, UNPROCESSABLE);
      const slot = reserveRun(cfg, dayKey(new Date()), cap.limit, ANSWER_CHECK_LEDGER); // synchronous: a burst of edits cannot take the same slot twice
      if (slot === "unavailable") return json({ ok: false, code: "ledger-unavailable", error: CHECKS_FAIL_CLOSED }, UNPROCESSABLE);
      if (slot === "cap") {
        return json({ ok: false, code: "daily-cap", error: `Daily limit reached: ${cap.limit} answer checks were made from the panel today. Check this text from the manager, or try again tomorrow.` }, TOO_MANY);
      }
    }
    return planDone(await editFormPlan(cfg, job, n, edit));
  });

/** POST /api/ext/form-plan-values {job, n, confirm: true}: the executable plan of one ready plan, through the upload gate. The one route that carries bank values, for the rows of one checked plan. */
export const handleExtFormPlanValues = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { job, n, confirmed } = parseFormPlanValues(await readJsonBody(req));
    if (!confirmed) return confirmRequired();
    const stopped = await gateRefusal(job);
    if (stopped) return stopped;
    return valuesDone(await resolveFormPlan(cfg, job, n));
  });

/** POST /api/ext/form-plan-cancel {job, n}: stops a waiting or running plan (a waiting one keeps its slot and loses its folder); `ok` whether there was one or not. */
export const handleExtFormPlanCancel = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { job, n } = parseFormPlanRef(await readJsonBody(req));
    cancelFormPlan(job, n);
    return json({ ok: true });
  });
