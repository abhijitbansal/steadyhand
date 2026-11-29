import { execFile as nodeExecFile } from "node:child_process";
import { promisify } from "node:util";
import { ActionError } from "./actions";
import { readJson } from "./action-route";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { actionBody, json, serve, uploadProblemDone, type Done } from "./ext";
import { ExtError, jobRef, readJsonBody } from "./ext-input";
import { resolveMaterial } from "./files";
import { jsonResponse } from "./http";
import type { LocalJob } from "./types";
import { isUploadName, uploadFileProblem, uploadRefusal } from "./upload-gate";

// Show in Finder and Copy path. Both resolve one resume or cover file of one job exactly as the upload gate does (the name
// patterns, the job's own `materials`, no symbolic link, nothing outside the job folder). `reveal` runs `open -R <path>` with
// no shell on macOS only and never answers a path. `file-path` is the one route that answers a path, for one file, and only
// through the upload gate.

const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const INTERNAL_ERROR = 500;
const NOT_IMPLEMENTED = 501;
const BAD_GATEWAY = 502;
const REVEAL_TIMEOUT_MS = 5_000;
const MSG_NAME = "name is not a resume or cover letter file";
const MSG_NOT_FOUND = "not found";
const MSG_UNSUPPORTED = "Show in Finder works on macOS only.";
const MSG_FAILED = "Finder could not be opened.";
const MSG_UNEXPECTED = "Show in Finder could not run. Try again.";

export type SentFile =
  | { ok: true; job: string; name: string; path: string; entry: LocalJob }
  | { ok: false; status: 400 | 404; error: string };

/** The job, the name and the file on disk, or the reason it is not one of the job's resume or cover files. */
export async function resolveSentFile(cfg: LocalConfig, job: unknown, name: unknown): Promise<SentFile> {
  let ref: string;
  try {
    ref = jobRef(job);
  } catch (error) {
    if (error instanceof ExtError) return { ok: false, status: BAD_REQUEST, error: error.message };
    throw error;
  }
  const data = await getData();
  if (typeof name !== "string" || !isUploadName(name, data.owner?.file_stem ?? null)) return { ok: false, status: BAD_REQUEST, error: MSG_NAME };
  const entry = data.jobs.find((j) => j.id === ref);
  if (!entry || !entry.materials.includes(name)) return { ok: false, status: NOT_FOUND, error: MSG_NOT_FOUND };
  const file = await resolveMaterial(cfg.root, ref, name, entry.materials);
  if (file === null) return { ok: false, status: NOT_FOUND, error: MSG_NOT_FOUND };
  return { ok: true, job: ref, name, path: file, entry };
}

type ExecFile = (file: string, args: readonly string[], opts: { timeout: number }) => Promise<unknown>;
type Hooks = { platform?: () => string; execFile?: ExecFile };

let hooks: Hooks = {};

/** Tests only: a fake platform and a fake `execFile`, so no test ever opens Finder. `null` restores the real ones. */
export function setRevealTestHooks(next: Hooks | null): void {
  hooks = next ?? {};
}

const realExecFile = promisify(nodeExecFile) as unknown as ExecFile;

/** `open -R <path>` (macOS only, no shell, 5 second limit). The path is the one `resolveSentFile` returned. */
export async function revealFile(file: string): Promise<"ok" | "unsupported" | "failed"> {
  if ((hooks.platform?.() ?? process.platform) !== "darwin") return "unsupported";
  try {
    await (hooks.execFile ?? realExecFile)("open", ["-R", file], { timeout: REVEAL_TIMEOUT_MS });
    return "ok";
  } catch {
    return "failed"; // the error may carry a path: never forwarded
  }
}

type Answer = { status: number; body: Record<string, unknown> };

async function revealAnswer(cfg: LocalConfig, job: unknown, name: unknown): Promise<Answer> {
  const found = await resolveSentFile(cfg, job, name);
  if (!found.ok) return { status: found.status, body: { error: found.error } };
  const result = await revealFile(found.path);
  if (result === "unsupported") return { status: NOT_IMPLEMENTED, body: { ok: false, code: "unsupported-platform", error: MSG_UNSUPPORTED } };
  if (result === "failed") return { status: BAD_GATEWAY, body: { ok: false, code: "reveal-failed", error: MSG_FAILED } };
  return { status: 200, body: { ok: true } };
}

/** POST /api/ext/reveal {job, name}: Show in Finder for the panel. Pair-gated; answers no path. */
export const handleExtReveal = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, async () => {
    const body = actionBody(await readJsonBody(req), ["job", "name"]);
    const answer = await revealAnswer(cfg, body.job, body.name);
    return json(answer.body, answer.status);
  });

/** POST /api/ext/file-path {job, name}: the absolute path of one file, for the upload dialog. Through the upload gate, like Download. */
export const handleExtFilePath = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, async (): Promise<Done> => {
    const body = actionBody(await readJsonBody(req), ["job", "name"]);
    const found = await resolveSentFile(cfg, body.job, body.name);
    if (!found.ok) return json({ error: found.error }, found.status);
    const refusal = await uploadRefusal(found.entry, await getData());
    if (refusal) return json(refusal.body, refusal.status);
    const problem = await uploadFileProblem(cfg.root, found.job, found.name, found.entry.materials);
    if (problem === "missing") return json({ error: MSG_NOT_FOUND }, NOT_FOUND);
    return uploadProblemDone(problem) ?? json({ ok: true, path: found.path });
  });

const fail = (error: string, status: number) => jsonResponse({ error }, status);

/** POST /api/reveal {job, name}: Show in Finder for the manager's own job page (UI session + CSRF). Any status; answers no path. */
export async function handleReveal(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await readJson(req);
  } catch (error) {
    return fail(error instanceof ActionError ? error.message : "request is not valid JSON", BAD_REQUEST);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).some((k) => k !== "job" && k !== "name")) {
    return fail("request must hold a job and a name", BAD_REQUEST);
  }
  const { job, name } = body as { job?: unknown; name?: unknown };
  try {
    const answer = await revealAnswer(cfg, job, name);
    return jsonResponse(answer.body, answer.status);
  } catch {
    return fail(MSG_UNEXPECTED, INTERNAL_ERROR); // the error may carry a path or job text: never forwarded
  }
}
