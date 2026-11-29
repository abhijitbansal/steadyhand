import { ActionError, NOT_SINGLE_LINE, runJfWrite } from "./actions";
import { readJson } from "./action-route";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { jsonResponse } from "./http";
import { withWriteGate } from "./runner";
import { FIND_RUN_ID } from "./runner-config";

// Two UI routes write what a search found. Both go through `jf` (validated, serialized behind every other tracker write, refused
// with 409 while a Claude run is active) and neither builds text from the candidate: the page names a run, an item and a decision,
// and `jf` reads the candidate from its own file. Nothing here logs, and no answer quotes a request value or a candidate.

const BAD_REQUEST = 400;
const UNPROCESSABLE = 422;
const BAD_GATEWAY = 502;
const NOT_RUN = -1;
const JF_UNAVAILABLE = "jf could not be run";
const ITEM_ID = /^c\d{1,4}$/;
const IGNORE_ID = /^i\d{1,6}$/;
/** The ignore list keeps a reason of at most 300 characters (`MAX_REASON` in jobfinder/ignored.py). */
const MAX_REASON = 300;

export const DECISIONS = ["accept", "ignore-posting", "ignore-company"] as const;
export type Decision = (typeof DECISIONS)[number];

const fail = (error: string, status: number) => jsonResponse({ ok: false, error }, status);

function exactly(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ActionError("request must be an object");
  if (Object.keys(raw).some((name) => !allowed.includes(name))) throw new ActionError("request has a field that is not allowed");
  return raw as Record<string, unknown>;
}

function shaped(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new ActionError(`${field} is not valid`);
  return value;
}

/** An optional one-line reason; blank is left out of the command. */
function optionalReason(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string") throw new ActionError("reason must be text");
  if (NOT_SINGLE_LINE.test(value)) throw new ActionError("reason must be a single line of plain text");
  const trimmed = value.trim();
  if (trimmed.length > MAX_REASON) throw new ActionError("reason is too long");
  return trimmed === "" ? null : trimmed;
}

/** The finished `jf` argv for one decision. `--flag=value` keeps a reason that starts with "-" from being read as a flag. */
export function parseDecision(raw: unknown): string[] {
  const body = exactly(raw, ["run", "item", "decision", "reason"]);
  const run = shaped(body.run, FIND_RUN_ID, "run");
  const item = shaped(body.item, ITEM_ID, "item");
  const decision = body.decision;
  if (typeof decision !== "string" || !(DECISIONS as readonly string[]).includes(decision)) throw new ActionError("decision is not an allowed value");
  const reason = optionalReason(body.reason);
  if (decision === "accept") {
    if (body.reason !== undefined) throw new ActionError("a reason goes with an ignore decision only");
    return ["candidates", "accept", run, item];
  }
  return ["candidates", "ignore", run, item, `--scope=${decision === "ignore-posting" ? "posting" : "company"}`, ...(reason === null ? [] : [`--reason=${reason}`])];
}

/** The finished `jf` argv for one Undo. */
export function parseUndo(raw: unknown): string[] {
  const body = exactly(raw, ["id"]);
  return ["ignore", "undo", shaped(body.id, IGNORE_ID, "id")];
}

async function handle(req: Request, cfg: LocalConfig, parse: (raw: unknown) => string[]): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  let args: string[];
  try {
    args = parse(await readJson(req));
  } catch (error) {
    return fail(error instanceof ActionError ? error.message : "request is not valid", BAD_REQUEST);
  }
  return withWriteGate(async () => {
    try {
      // jf's refusal ("<field> holds text the exports refuse; ignore this candidate instead") comes back as its own masked line.
      const result = await runJfWrite(args, "manager");
      return jsonResponse(result, !result.ok && result.validate === NOT_RUN ? UNPROCESSABLE : 200);
    } catch {
      return fail(JF_UNAVAILABLE, BAD_GATEWAY);
    }
  }, (message) => fail(message, 409));
}

/** POST /api/candidates/decide {run, item, decision, reason?}: Add (accept) or Ignore a candidate. UI session + CSRF, 409 while a run is active, one write at a time. */
export const handleCandidateDecide = (req: Request, cfg: LocalConfig): Promise<Response> => handle(req, cfg, parseDecision);

/** POST /api/ignore/undo {id}: take one entry off the ignore list. Same gate. */
export const handleIgnoreUndo = (req: Request, cfg: LocalConfig): Promise<Response> => handle(req, cfg, parseUndo);
