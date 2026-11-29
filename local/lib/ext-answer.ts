/**
 * The panel's three answer routes (the spec's item 5): start a drafted answer, poll it, re-check an edit of it. They start nothing the manager cannot start from
 * its own page: the same runner (its own lane, containment, availability, budget of one dollar) and the same `jf` commands. What is new is the door, so the door is narrow:
 *   - the pair token and the extension's Origin (the gate of every /api/ext/* route), POST only, strict bodies;
 *   - an explicit `confirm: true` on the start, which the panel sends only after its own confirmation;
 *   - a daily limit of their own (JF_EXT_ANSWERS_PER_DAY, default 20, at most 100, 0 or a bad value turns them off), in `ext-answers.log` and not in the billed-run
 *     ledger, reserved BEFORE the start so a ledger that cannot be written means no draft, and given back when the draft does not start or a waiting one is dropped;
 *   - the edit check has a ledger of its own (JF_EXT_ANSWER_CHECKS_PER_DAY, default 60, at most 500), one slot per check taken before `jf` runs and never given back;
 *   - answers carry the structured `AnswerStatus` only: no log line, no path, and no text of a draft held for the comp figure.
 */
import type { LocalConfig } from "./config";
import { checkAnswer, parseAnswerCheck, parseAnswerRef, parseAnswerRequest, readAnswer, startAnswer, type AnswerResult } from "./answers";
import { json, serve, type Done } from "./ext";
import { readJsonBody } from "./ext-input";
import { ANSWERS_ENV, ANSWER_CHECKS_ENV, ANSWER_CHECK_LEDGER, ANSWER_LEDGER, MAX_ANSWERS_PER_DAY, MAX_ANSWER_CHECKS_PER_DAY, answerChecksPerDay, answersPerDay, dayKey, releaseRun, reserveRun } from "./ext-ledger";
import { confirmRequired, methodGuard } from "./ext-run";

const ACCEPTED = 202;
const UNPROCESSABLE = 422;
const TOO_MANY = 429;
const FAIL_CLOSED = "The answer counter could not be read, so no draft was started. Draft it from the manager instead.";
const ANSWERS_OFF = `Answer drafts from the panel are turned off (${ANSWERS_ENV} is 0). Draft it from the manager instead.`;
const CHECKS_FAIL_CLOSED = "The answer check counter could not be read, so the text was not checked. Check it from the manager instead.";
const CHECKS_OFF = `Answer checks from the panel are turned off (${ANSWER_CHECKS_ENV} is 0). Check the text from the manager instead.`;
const CHECKS_INVALID = `${ANSWER_CHECKS_ENV} is not a whole number from 0 to ${MAX_ANSWER_CHECKS_PER_DAY}, so answer checks from the panel are turned off. Fix it and restart the manager, or check from the manager.`;
const ANSWERS_INVALID =`${ANSWERS_ENV} is not a whole number from 0 to ${MAX_ANSWERS_PER_DAY}, so answer drafts from the panel are turned off. Fix it and restart the manager, or draft it from the manager.`;

/** An answer service result as a response: the status and words the service chose, and a `code` only when it has one. */
export function answerDone(result: AnswerResult, okStatus = 200): Done {
  if (result.ok) return json({ ok: true, answer: result.answer }, okStatus);
  return json({ ok: false, ...(result.code === undefined ? {} : { code: result.code }), error: result.error }, result.status);
}

/** POST /api/ext/answer {job, question, max_chars?, confirm: true}: start one answer under the panel's daily limit for answers. */
export const handleExtAnswer = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const request = parseAnswerRequest(await readJsonBody(req), { confirm: true }); // every field is judged first: a 400 names the field
    if (!request.confirmed) return confirmRequired();
    const cap = answersPerDay();
    if (cap.invalid) return json({ ok: false, code: "answers-invalid", error: ANSWERS_INVALID }, UNPROCESSABLE);
    if (cap.limit === 0) return json({ ok: false, code: "answers-disabled", error: ANSWERS_OFF }, UNPROCESSABLE);
    const today = dayKey(new Date());
    const slot = reserveRun(cfg, today, cap.limit, ANSWER_LEDGER); // taken before the draft starts: a ledger that cannot be written means no draft
    if (slot === "unavailable") return json({ ok: false, code: "ledger-unavailable", error: FAIL_CLOSED }, UNPROCESSABLE);
    if (slot === "cap") {
      return json({ ok: false, code: "daily-cap", error: `Daily limit reached: ${cap.limit} answers were drafted from the panel today. Draft more from the manager, or try again tomorrow.` }, TOO_MANY);
    }
    let started = false;
    let withheld = false;
    try {
      const result = await startAnswer(cfg, request, "extension", { onDropped: () => releaseRun(cfg, today, ANSWER_LEDGER), onWithheld: () => { withheld = true; } }); // a waiting request keeps its slot until it runs or is dropped
      if (!result.ok) return answerDone(result);
      started = true;
      return answerDone(result, ACCEPTED);
    } finally {
      if (!started && !withheld) releaseRun(cfg, today, ANSWER_LEDGER); // the draft did not start: the slot goes back, except for a question withheld whole (a free refusal would be an oracle for the figure)
    }
  });

/** POST /api/ext/answer-status {job, n}: where one answer is. Takes no slot. */
export const handleExtAnswerStatus = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { job, n } = parseAnswerRef(await readJsonBody(req));
    return answerDone(await readAnswer(cfg, job, n));
  });

/**
 * POST /api/ext/answer-check {job, n, text}: the applicant's edit, written as the text of its own and checked again. Every check is a guess at the comp figure (the
 * answer says `held` for the one text that touches it), so every check takes one slot of its own daily ledger (`ext-answer-checks.log`, JF_EXT_ANSWER_CHECKS_PER_DAY)
 * BEFORE `jf` runs and never gives it back; a held answer can only be returned after the reservation succeeded. A body that is not valid takes no slot (it asks
 * nothing of `jf`). The manager's own page (`/api/answer/check`) is not counted.
 */
export const handleExtAnswerCheck = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { job, n, text } = parseAnswerCheck(await readJsonBody(req));
    const cap = answerChecksPerDay();
    if (cap.invalid) return json({ ok: false, code: "answer-checks-invalid", error: CHECKS_INVALID }, UNPROCESSABLE);
    if (cap.limit === 0) return json({ ok: false, code: "answer-checks-disabled", error: CHECKS_OFF }, UNPROCESSABLE);
    const slot = reserveRun(cfg, dayKey(new Date()), cap.limit, ANSWER_CHECK_LEDGER); // synchronous: a burst of checks cannot take the same slot twice
    if (slot === "unavailable") return json({ ok: false, code: "ledger-unavailable", error: CHECKS_FAIL_CLOSED }, UNPROCESSABLE);
    if (slot === "cap") {
      return json({ ok: false, code: "daily-cap", error: `Daily limit reached: ${cap.limit} answer checks were made from the panel today. Check this text from the manager, or try again tomorrow.` }, TOO_MANY);
    }
    return answerDone(await checkAnswer(cfg, job, n, text));
  });
