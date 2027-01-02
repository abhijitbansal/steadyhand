/**
 * What the job page knows of an apply run (Apply with Claude): its words, the poll of GET /api/apply-run, and Stop. The start is the extension's (apply-open.ts) and the questions are
 * answered in its panel, beside the form. No node imports: this runs in the browser.
 */
import { useEffect, useState } from "react";
import { failureLines, postJson } from "./find-client";
import { ACTIVE_POLL_MS, IDLE_POLL_MS } from "./run-activity";
import type { ApplyReason } from "./runner-state";
import type { RunStep } from "./run-steps";

const URL_PATH = "/api/apply-run";
const STATES = ["starting", "working", "waiting", "paused", "ended"] as const;

/** The answer's `run` (ext-apply-run.ts `progress`). */
export interface ApplyProgress { job: string; n: number | null; state: (typeof STATES)[number]; reason: string | null; page: number; questions: number; open: number; steps: RunStep[] }

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

/** The run of an answer, null when there is none, undefined for anything else (what was shown then stays). */
function parseProgress(body: unknown): ApplyProgress | null | undefined {
  const run = typeof body === "object" && body !== null ? (body as { run?: unknown }).run : undefined;
  if (run === null) return null;
  if (typeof run !== "object") return undefined;
  const one = run as ApplyProgress;
  const sound = typeof one.job === "string" && STATES.includes(one.state) && [one.page, one.questions, one.open].every(isCount) && Array.isArray(one.steps);
  return sound ? one : undefined;
}

const STAYS = "What it filled is still on the page.";
const END_TEXT: Readonly<Record<ApplyReason, string>> = {
  finished: "Claude is done. Check every answer on the form, fill what is yours, and submit it yourself.",
  stopped: `Claude was stopped. ${STAYS}`,
  applicant: `Claude was stopped. ${STAYS}`,
  "stopped-waiting": `Claude stopped after waiting an hour for an answer. ${STAYS}`,
  "hold-lost": "Claude was stopped because the page could not be held for two minutes. Keep the panel open while it works.",
  "tab-closed": "The form's tab was closed, so Claude stopped.",
  "pay-shown": "A page showed your pay, which Claude never sees, so it stopped there. Finish this form yourself.",
  "pay-asked": `Claude was stopped because a question it wrote held your pay figure, which it is never given. ${STAYS}`,
  "page-changes": `The page kept changing its questions or held too many numbers, so Claude was stopped. ${STAYS}`,
  "job-moved": "The job's status changed, so Claude stopped.",
  timeout: `Claude reached its time limit. ${STAYS}`,
  limit: `Claude reached its limit for one form. ${STAYS}`,
  "claude-error": `Claude stopped with an error. ${STAYS}`,
  closed: "The form says this posting is closed.",
  "other-job": "The form is for another job than this one.",
  browser: "Claude could not use the browser. Check that Chrome is open and the Claude extension is signed in, then start again.",
  "no-permission": "The Claude extension may not use the form's site. Allow that site in the Claude extension, then start again.",
  "not-ready": "Claude could not start on this form.",
};

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

/** One sentence for where the run stands. */
export function progressText({ state, reason, page, questions, open }: ApplyProgress): string {
  if (state === "ended") return Object.hasOwn(END_TEXT, reason ?? "") ? END_TEXT[reason as ApplyReason] : END_TEXT["claude-error"];
  if (reason !== null) return "Claude is being stopped.";
  if (state === "paused") return "You have the page. Press I'm done in the panel when Claude may go on.";
  if (state === "waiting") return open > 0 ? `${count(open, "question")} in the panel.` : "Claude waits for you to check the page and go to the next one.";
  return page === 0 ? "Claude is opening the form." : `Claude is working on page ${page} (${count(questions, "question")}).`;
}

export const isGoing = (run: ApplyProgress | null): run is ApplyProgress => run !== null && run.state !== "ended";

/** Follows the one run while the page is open: every second while it is going, else every ten. A hidden page does not ask. */
export function useApplyProgress(): [ApplyProgress | null, () => void] {
  const [run, setRun] = useState<ApplyProgress | null>(null);
  const [round, setRound] = useState(0);
  const going = isGoing(run);
  useEffect(() => {
    let on = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      if (!document.hidden) {
        const next = await fetch(URL_PATH).then(async (res) => (res.ok ? parseProgress(await res.json()) : undefined)).catch(() => undefined); // no answer: what was shown stays
        if (on && next !== undefined) setRun(next);
      }
      if (on) timer = setTimeout(() => void look(), going ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    };
    void look();
    return () => { on = false; clearTimeout(timer); };
  }, [going, round]);
  return [run, () => setRound((n) => n + 1)];
}

/** Stop. Null when it went through, else the reason. */
export async function stopRun(csrf: string, job: string): Promise<string | null> {
  try {
    const { status, body } = await postJson(URL_PATH, csrf, { job, stop: true });
    return status === 200 ? null : failureLines(body)[0];
  } catch {
    return "The manager did not answer, so Claude may still be working. Press Stop again, or Stop in the panel.";
  }
}
