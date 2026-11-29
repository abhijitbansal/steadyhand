/**
 * POST /api/ext/bank-add {label, value, confirm: true} (owner request 2026-11-28): the panel's answer to a form question that no bank
 * entry matches, saved as one new bank entry so the next scan can fill it. Pair-gated like every /api/ext route, sent `no-store`.
 *
 * - One entry per request through `jf bank add` (policy fill, the label as its question and as its one plain label text, matched
 *   literally), stamped via panel. jf's own pre-write check stays in force: it refuses a value that equals the comp figure.
 * - A pay question, a sensitive identifier, or an answer AGENTS.md keeps with the applicant (consents, attestations, legal agreements,
 *   criminal history, self-identification) is refused here before jf is asked (bank-add-labels.ts; it and the panel's own check share
 *   one test table, tests/fixtures/bank-add-labels.json): the bank must not gain a fill entry for one from the panel.
 * - The key is made here from the label (`panel-<words>`), never sent by the panel, and never one the bank already has.
 * - At most JF_EXT_BANK_ADDS_PER_DAY a day (default 30, at most 200; 0 or a bad value turns it off), the slot reserved before jf runs
 *   and given back when nothing was stored.
 * - The answer never echoes the value, a jf line or jf's stderr: only `{ ok, key }` or a fixed sentence.
 */
import { NOT_SINGLE_LINE, invalidateTrackerCaches, runJfWrite } from "./actions";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { actionBody, busyDone, json, serve, type Done } from "./ext";
import { ExtError, readJsonBody } from "./ext-input";
import { BANK_ADDS_ENV, BANK_ADD_LEDGER, MAX_BANK_ADDS_PER_DAY, bankAddsPerDay, dayKey, releaseRun, reserveRun } from "./ext-ledger";
import { confirmRequired, methodGuard } from "./ext-run";
import { isProtectedLabel } from "./bank-add-labels";
import { withWriteGate } from "./runner";

const MAX_LABEL = 200; // the manager's own bank route allows the same length of label text
const MAX_VALUE = 2_000;
const MAX_SLUG = 52;
const MAX_SUFFIX = 99;
const KEY_PREFIX = "panel-";
const UNPROCESSABLE = 422;
const TOO_MANY = 429;
const BAD_GATEWAY = 502;
const NOT_RUN = -1;

const PROTECTED = "This question is about pay, a sensitive identifier, or an answer that stays yours (a consent, a legal or criminal-history question, self-identification), so it is never saved from the panel. Answer it on the form yourself.";
const REFUSED = "jf did not save this answer. Check it on the manager's Answer bank page, and add it there if it belongs in the bank.";
const JF_UNAVAILABLE = "jf could not be run";
const ADDS_OFF = `Saving answers from the panel is turned off (${BANK_ADDS_ENV} is 0). Add it from the manager's Answer bank page instead.`;
const ADDS_INVALID = `${BANK_ADDS_ENV} is not a whole number from 0 to ${MAX_BANK_ADDS_PER_DAY}, so saving answers from the panel is turned off. Fix it and restart the manager.`;
const ADDS_FAIL_CLOSED = "The answer counter could not be read, so nothing was saved. Add it from the manager's Answer bank page instead.";

function requiredLine(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || value.length > max || NOT_SINGLE_LINE.test(value) || value.trim() === "") {
    throw new ExtError(400, `${field} must be one line of text, at most ${max} characters`);
  }
  return value;
}

/** `panel-` and the label's first words, lowercase ASCII letters and digits joined by hyphens; `panel-question` when none are left. */
export function keyFor(label: string, taken: ReadonlySet<string>): string {
  const words = label.toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  let slug = "";
  for (const word of words) {
    const next = slug === "" ? word : `${slug}-${word}`;
    if (next.length > MAX_SLUG) break;
    slug = next;
  }
  const base = `${KEY_PREFIX}${slug || words[0]?.slice(0, MAX_SLUG) || "question"}`;
  if (!taken.has(base)) return base;
  for (let n = 2; n <= MAX_SUFFIX; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  throw new ExtError(UNPROCESSABLE, "too many saved answers share this question's key; add it from the manager");
}

function takeSlot(cfg: LocalConfig, today: string): Done | null {
  const cap = bankAddsPerDay();
  if (cap.invalid) return json({ ok: false, code: "bank-adds-invalid", error: ADDS_INVALID }, UNPROCESSABLE);
  if (cap.limit === 0) return json({ ok: false, code: "bank-adds-disabled", error: ADDS_OFF }, UNPROCESSABLE);
  const slot = reserveRun(cfg, today, cap.limit, BANK_ADD_LEDGER);
  if (slot === "unavailable") return json({ ok: false, code: "ledger-unavailable", error: ADDS_FAIL_CLOSED }, UNPROCESSABLE);
  if (slot === "cap") return json({ ok: false, code: "daily-cap", error: `Daily limit reached: ${cap.limit} answers were saved from the panel today. Add more from the manager.` }, TOO_MANY);
  return null;
}

export const handleExtBankAdd = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const body = actionBody(await readJsonBody(req), ["label", "value", "confirm"]);
    const label = requiredLine(body.label, "label", MAX_LABEL);
    const value = requiredLine(body.value, "value", MAX_VALUE);
    if (body.confirm !== true) return confirmRequired();
    if (isProtectedLabel(label)) return json({ ok: false, code: "protected", error: PROTECTED }, UNPROCESSABLE);
    const today = dayKey(new Date());
    const refused = takeSlot(cfg, today);
    if (refused) return refused;
    let stored = false;
    try {
      return await withWriteGate(async (): Promise<Done> => {
        try {
          const key = keyFor(label, new Set((await getData()).bank.map((row) => row.key)));
          // `--flag=value` keeps a label or value that starts with "-" from being read as a flag (as the manager's bank route does).
          const result = await runJfWrite(["bank", "add", `--key=${key}`, `--question=${label}`, "--policy=fill", `--value=${value}`, `--label-text=${label}`], "panel", { index: false });
          if (!result.ok && result.validate === NOT_RUN) return json({ ok: false, code: "refused", error: REFUSED }, UNPROCESSABLE);
          stored = true;
          return json({ ok: true, key });
        } catch (error) {
          if (error instanceof ExtError) throw error;
          return json({ ok: false, error: JF_UNAVAILABLE }, BAD_GATEWAY);
        } finally {
          invalidateTrackerCaches(); // the next fill plan and bank listing see the new entry
        }
      }, busyDone);
    } finally {
      if (!stored) releaseRun(cfg, today, BANK_ADD_LEDGER);
    }
  });
