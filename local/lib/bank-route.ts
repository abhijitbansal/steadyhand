import { ActionError, NOT_SINGLE_LINE, runJfWrite } from "./actions";
import { readJson } from "./action-route";
import { authorize, forbidden } from "./auth";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { jsonResponse } from "./http";
import { runJf } from "./jf";
import { withWriteGate } from "./runner";
import type { BankRow } from "./types";

// Bank answers are the most sensitive thing this app can show. Two routes touch them from a page:
//  - value: ONE key's answer on an explicit Show click (UI session, POST only, `no-store`). Every policy but the
//    compensation entry; that one is refused here before `jf` is asked, and again from `jf`'s own `comp` flag.
//  - action: add / set / remove through `jf bank`. The page sends plain label text only; a regex never comes from a page.
// Nothing here logs, and no error text is built from a request or a `jf` answer.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const UNPROCESSABLE = 422;
const BAD_GATEWAY = 502;
const NOT_RUN = -1;

const KEY = /^[a-z0-9-]{1,80}$/;
export const POLICIES = ["fill", "always-ask", "never-fill", "fill-if-preauthorised"] as const;
const MAX_VALUE = 2_000;
const MAX_LABELS = 10;
const MAX_LABEL = 200;
const COMP_REFUSAL = "The compensation answer is never shown here. It lives in <config>/jf-local/private-answers.yaml (jf bank privatize-comp moves it there).";
const BANK_UNAVAILABLE = "the answer bank could not be read";
const JF_UNAVAILABLE = "jf could not be run";

const fail = (error: string, status: number) => jsonResponse({ ok: false, error }, status);

/** A denial from `authorize` is a bare 403 with no body of ours; it still goes out `no-store`, like every answer here. */
const noStore = (denied: Response): Response => {
  const headers = new Headers(denied.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(denied.body, { status: denied.status, headers });
};

function exactly(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ActionError("request must be an object");
  if (Object.keys(raw).some((name) => !allowed.includes(name))) throw new ActionError("request has a field that is not allowed");
  return raw as Record<string, unknown>;
}

function keyOf(value: unknown): string {
  if (typeof value !== "string" || !KEY.test(value)) throw new ActionError("key is not valid");
  return value;
}

function line(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new ActionError(`${field} must be text`);
  if (value.length > max) throw new ActionError(`${field} is too long`);
  if (NOT_SINGLE_LINE.test(value)) throw new ActionError(`${field} must be a single line of plain text`);
  return value;
}

function requiredLine(value: unknown, field: string, max: number): string {
  const text = line(value, field, max);
  if (text.trim() === "") throw new ActionError(`${field} is required`);
  return text;
}

function policyOf(value: unknown): string {
  if (typeof value !== "string" || !(POLICIES as readonly string[]).includes(value)) throw new ActionError("policy is not an allowed value");
  return value;
}

function labelTextsOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_LABELS) throw new ActionError(`labelTexts must hold 1 to ${MAX_LABELS} entries`);
  return value.map((text, index) => requiredLine(text, `labelTexts[${index}]`, MAX_LABEL));
}

type Parsed = { args: string[]; existing: string | null };

/** Validate one bank action and build the finished `jf bank` argv. `--flag=value` keeps text that starts with "-" from being a flag. */
export function parseBankAction(raw: unknown): Parsed {
  const head = exactly(raw, ["action", "key", "value", "question", "policy", "labelTexts"]);
  const key = keyOf(head.key);
  switch (head.action) {
    case "remove": {
      exactly(raw, ["action", "key"]);
      return { args: ["bank", "remove", "--", key], existing: key };
    }
    case "add": {
      const value = head.value === undefined || head.value === "" ? null : line(head.value, "value", MAX_VALUE);
      const args = [
        "bank", "add", `--key=${key}`,
        `--question=${requiredLine(head.question, "question", MAX_VALUE)}`,
        `--policy=${policyOf(head.policy)}`,
        ...(value === null ? [] : [`--value=${value}`]),
        ...labelTextsOf(head.labelTexts).map((text) => `--label-text=${text}`),
      ];
      return { args, existing: null };
    }
    case "set": {
      const flags: string[] = [];
      if (head.value !== undefined) flags.push(`--value=${line(head.value, "value", MAX_VALUE)}`); // empty clears it
      if (head.question !== undefined) flags.push(`--question=${requiredLine(head.question, "question", MAX_VALUE)}`);
      if (head.policy !== undefined) flags.push(`--policy=${policyOf(head.policy)}`);
      if (head.labelTexts !== undefined) flags.push(...labelTextsOf(head.labelTexts).map((text) => `--label-text=${text}`));
      if (flags.length === 0) throw new ActionError("set needs at least one of value, question, policy, labelTexts");
      return { args: ["bank", "set", ...flags, "--", key], existing: key };
    }
    default:
      throw new ActionError("unknown action");
  }
}

async function body(req: Request): Promise<unknown | Response> {
  try {
    return await readJson(req);
  } catch (error) {
    return fail(error instanceof ActionError ? error.message : "request is not valid JSON", BAD_REQUEST);
  }
}

async function listedRow(key: string): Promise<BankRow | undefined> {
  return (await getData()).bank.find((row) => row.key === key);
}

type Shown = { status: "ok"; value: string | null } | { status: "comp" | "missing" | "unusable" };

function parseShown(stdout: string, key: string): Shown {
  let entry: unknown;
  try {
    entry = JSON.parse(stdout);
  } catch {
    return { status: "unusable" };
  }
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return { status: "unusable" };
  const { key: shownKey, comp, value } = entry as { key?: unknown; comp?: unknown; value?: unknown };
  if (shownKey !== key || typeof comp !== "boolean") return { status: "unusable" };
  if (comp) return { status: "comp" }; // jf's own flag, whatever the cached listing said
  if (value === null) return { status: "ok", value: null };
  if (typeof value === "string") return { status: "ok", value };
  if (typeof value === "number" && Number.isFinite(value)) return { status: "ok", value: String(value) };
  return { status: "unusable" };
}

/** The bare 403 of an unconfigured server (the route files' fail-closed answer), also no-store. */
export const forbiddenNoStore = (): Response => noStore(forbidden());

/** POST /api/bank/value {key}: UI session + CSRF. Returns `{ ok, key, value }` for one non-comp key and nothing else from the entry. */
export async function handleBankValue(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return noStore(denied);
  const raw = await body(req);
  if (raw instanceof Response) return raw;
  let key: string;
  try {
    key = keyOf(exactly(raw, ["key"]).key);
  } catch (error) {
    return fail(error instanceof ActionError ? error.message : "key is not valid", BAD_REQUEST);
  }
  try {
    const row = await listedRow(key);
    if (!row) return fail("unknown key", NOT_FOUND);
    if (row.comp) return fail(COMP_REFUSAL, FORBIDDEN); // before `jf bank show` is ever run
    // `--key=K`: a key that starts with "-" cannot be read as a flag, and `bank show` is never run without a key.
    // `--value-only`: jf prints key, comp and value, so the rest of the entry never reaches this process.
    const result = await runJf(["bank", "show", `--key=${key}`, "--value-only"]);
    if (result.code === 1) return fail("unknown key", NOT_FOUND);
    if (result.code !== 0) return fail(BANK_UNAVAILABLE, BAD_GATEWAY);
    const shown = parseShown(result.stdout, key);
    if (shown.status === "comp") return fail(COMP_REFUSAL, FORBIDDEN);
    if (shown.status !== "ok") return fail(BANK_UNAVAILABLE, BAD_GATEWAY);
    return jsonResponse({ ok: true, key, value: shown.value });
  } catch {
    return fail(BANK_UNAVAILABLE, BAD_GATEWAY);
  }
}

/** POST /api/bank/action: add, set or remove one bank entry. UI session + CSRF, 409 while a run is active, writes one at a time. */
export async function handleBankAction(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return noStore(denied);
  const raw = await body(req);
  if (raw instanceof Response) return raw;
  let parsed: Parsed;
  try {
    parsed = parseBankAction(raw);
  } catch (error) {
    return fail(error instanceof ActionError ? error.message : "request is not valid", BAD_REQUEST);
  }
  return withWriteGate(async () => {
    try {
      if (parsed.existing !== null) {
        const row = await listedRow(parsed.existing);
        if (!row) return fail("unknown key", NOT_FOUND);
        if (row.comp) return fail(COMP_REFUSAL, FORBIDDEN); // set and remove on the compensation entry never reach jf
      }
      const result = await runJfWrite(parsed.args, "manager", { index: false });
      return jsonResponse(result, !result.ok && result.validate === NOT_RUN ? UNPROCESSABLE : 200);
    } catch {
      return fail(JF_UNAVAILABLE, BAD_GATEWAY);
    }
  }, (message) => fail(message, 409));
}
