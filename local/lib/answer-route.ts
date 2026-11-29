/**
 * The manager's three answer routes, for the job page's Answer a question box: the same service, bodies and answers as the panel's pair-gated routes (ext-answer.ts), behind
 * the UI session and its CSRF token (`authorize(req, "ui")`, the gate of /api/action), with no `confirm` (the page asks by its own button, as Generate does) and no daily
 * limit (the owner's own page; a run still has its budget of one dollar and the lane's two at a time).
 */
import { ActionError } from "./actions";
import { readJson } from "./action-route";
import { checkAnswer, parseAnswerCheck, parseAnswerRef, parseAnswerRequest, readAnswer, startAnswer, type AnswerResult } from "./answers";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { ExtError } from "./ext-input";
import { jsonResponse } from "./http";

const ACCEPTED = 202;
const BAD_REQUEST = 400;
const BAD_GATEWAY = 502;

const respond = (result: AnswerResult, okStatus = 200): Response =>
  result.ok ? jsonResponse({ ok: true, answer: result.answer }, okStatus) : jsonResponse({ ok: false, ...(result.code === undefined ? {} : { code: result.code }), error: result.error }, result.status);

/** The gate, the body and the work, with the same answers for a bad request (400, ok:false and a sentence) and for anything unforeseen (a fixed 502 that carries nothing). */
async function serveUi(req: Request, cfg: LocalConfig, work: (body: unknown) => Promise<Response>): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  try {
    return await work(await readJson(req));
  } catch (error) {
    if (error instanceof ExtError || error instanceof ActionError) return jsonResponse({ ok: false, error: error.message }, BAD_REQUEST);
    return jsonResponse({ ok: false, error: "The answer could not be read." }, BAD_GATEWAY);
  }
}

/** POST /api/answer {job, question, max_chars?}: start one answer. */
export const handleAnswer = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serveUi(req, cfg, async (body) => respond(await startAnswer(cfg, parseAnswerRequest(body, { confirm: false }), "manager"), ACCEPTED));

/** POST /api/answer/status {job, n}: where one answer is. */
export const handleAnswerStatus = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serveUi(req, cfg, async (body) => {
    const { job, n } = parseAnswerRef(body);
    return respond(await readAnswer(cfg, job, n));
  });

/** POST /api/answer/check {job, n, text}: an edit, written as the draft and checked again. */
export const handleAnswerCheck = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serveUi(req, cfg, async (body) => {
    const { job, n, text } = parseAnswerCheck(body);
    return respond(await checkAnswer(cfg, job, n, text));
  });
