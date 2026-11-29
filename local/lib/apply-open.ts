import { EXTENSION_ID } from "./extension-id";

/** What the Apply button needs from `chrome` in a page: only the externally_connectable messaging API. */
export interface ChromeLike {
  runtime?: {
    sendMessage?: (extensionId: string, message: unknown, callback: (reply: unknown) => void) => void;
    lastError?: { message?: string } | undefined;
  };
}

export type OpenResult = { how: "extension" | "tab"; message: string };

export const OPEN_JOB_TYPE = "jf-open-job";
/** Long enough for the extension to fetch the job list and open the tab; short enough that a missing extension is quick. */
export const EXTENSION_TIMEOUT_MS = 1500;

type Answer = { ok: true; opened: boolean } | { ok: false; reason: string };
const NO_EXTENSION = "no-extension";

/** Fixed sentences for the reason words the extension uses (extension/src/open-job.js). Anything else gets the last one. */
const WHY: Readonly<Record<string, string>> = {
  [NO_EXTENSION]: "extension not detected",
  "not-paired": "the extension is not paired: open the Pair extension page",
  "bad-origin": "the extension is paired to a different server address",
  "server-unreachable": "the extension could not reach this server",
  "server-error": "the extension could not reach this server",
  "unknown-job": "the extension does not know this job",
  "linkedin-only": "only a LinkedIn link is on file",
  "no-url": "no application link is on file",
  "tab-failed": "the extension could not open a tab",
};
const WHY_OTHER = "the extension did not open it";

/** Anything but a well-formed answer counts as "no extension": the reply comes from outside this page. */
function asAnswer(reply: unknown): Answer {
  if (typeof reply !== "object" || reply === null) return { ok: false, reason: NO_EXTENSION };
  const { ok, opened, reason } = reply as { ok?: unknown; opened?: unknown; reason?: unknown };
  if (ok === true) return { ok: true, opened: opened === true };
  if (ok === false) return { ok: false, reason: typeof reason === "string" ? reason : "" };
  return { ok: false, reason: NO_EXTENSION };
}

/** Asks the pinned extension to open the job. Never rejects; a missing, slow or broken extension is a not-ok answer. */
function askExtension(chrome: ChromeLike | undefined, jobId: string, timeoutMs: number): Promise<Answer> {
  return new Promise((resolve) => {
    const runtime = chrome?.runtime;
    if (!runtime || typeof runtime.sendMessage !== "function") return resolve({ ok: false, reason: NO_EXTENSION });
    const timer = setTimeout(() => resolve({ ok: false, reason: NO_EXTENSION }), timeoutMs);
    const settle = (answer: Answer) => {
      clearTimeout(timer);
      resolve(answer);
    };
    try {
      runtime.sendMessage(EXTENSION_ID, { type: OPEN_JOB_TYPE, jobId }, (reply) => {
        settle(runtime.lastError ? { ok: false, reason: NO_EXTENSION } : asAnswer(reply)); // reading lastError marks it handled
      });
    } catch {
      settle({ ok: false, reason: NO_EXTENSION });
    }
  });
}

export interface OpenRequest {
  jobId: string;
  /** Only used for the plain-tab fallback: the extension is sent the job id and nothing else. */
  url: string;
  chrome: ChromeLike | undefined;
  openWindow: (url: string, target: string, features: string) => unknown;
  timeoutMs?: number;
}

export async function openApplication({ jobId, url, chrome, openWindow, timeoutMs = EXTENSION_TIMEOUT_MS }: OpenRequest): Promise<OpenResult> {
  const answer = await askExtension(chrome, jobId, timeoutMs);
  if (answer.ok) {
    const message = answer.opened
      ? "Opened in a new tab. The Job Finder panel is open: check the scan, then press Fill."
      : "Opened in a new tab. Click the Job Finder icon to fill.";
    return { how: "extension", message };
  }
  openWindow(url, "_blank", "noopener,noreferrer");
  return { how: "tab", message: `Opened in a new tab without the extension (${Object.hasOwn(WHY, answer.reason) ? WHY[answer.reason] : WHY_OTHER}).` };
}
