/**
 * The run activity panel's logic, with no React and no node imports (a client component uses it): grouping runs into panel entries,
 * titles, cost, the quiet line, the result link, the outcome sentence and the per-browser list of dismissed runs. Every sentence here
 * is fixed text or a number from the runner's own status: nothing of a run's text can reach the panel through this file.
 */
import { linkedInPosting } from "./apply-url";
import { DOCTOR_ERROR_TEXT, ERROR_TEXT } from "./documents-copy";
import { runModeLabel } from "./find-client";
import type { RunStatus } from "./runner";

/** After this many seconds with no line from the run, the panel says it is quiet (a long model turn is not a hang). */
export const QUIET_AFTER_S = 30;
/** Poll period while any run is running or queued. */
export const ACTIVE_POLL_MS = 1_000;
/** Poll period when nothing is going: slow, to notice a run another door started (the extension, the Doctor schedule). */
export const IDLE_POLL_MS = 10_000;
export const NO_COST = "cost not reported (run stopped early)";
/** How many dismissed run ids the browser keeps. */
export const MAX_DISMISSED = 50;
const DISMISSED_KEY = "jf-run-dismissed";

export const IDLE_RUN: RunStatus = {
  state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null,
  steps: [], steps_dropped: 0, last_event_at: null, run_id: null, entry_id: null, target: null,
};

const KIND_LABELS = { tailor: "Generate documents", "check-email": "Check email", "find-jobs": "Find jobs", doctor: "Doctor check", answer: "Draft an answer", "form-plan": "Plan a form", apply: "Apply with Claude" } as const;

/** One panel entry: a run, or a search with the scoring and link runs that followed it. `sections` is oldest first. */
export interface PanelEntry {
  entry_id: string;
  sections: RunStatus[];
  state: "queued" | "running" | "ended";
}

const isLive = (run: RunStatus): boolean => run.state === "running" || run.state === "queued";

/** How many steps `/api/run/status` sends for a run that has ended: the poll repeats every second, and up to 30 ended runs are listed. */
export const FINISHED_STEP_CAP = 20;

/** The run as the status route sends it: a running run whole, an ended one with at most its last `FINISHED_STEP_CAP` steps (the rest counted in `steps_dropped`). */
export function lightRun(run: RunStatus): RunStatus {
  if (run.state === "running" || run.steps.length <= FINISHED_STEP_CAP) return run;
  const cut = run.steps.length - FINISHED_STEP_CAP;
  return { ...run, steps: run.steps.slice(cut), steps_dropped: run.steps_dropped + cut };
}

/**
 * What the panel shows for a run once the server sends only its last steps: the steps it already had (from while the run ran), plus the ones that
 * came after them. Steps are counted from the start (`steps_dropped` plus what is listed), so the join is exact; when the answer does not reach back
 * far enough to join, the answer stands as it is.
 */
export function keepSteps(had: RunStatus | undefined, next: RunStatus): RunStatus {
  if (had === undefined || next.state === "running" || had.run_id !== next.run_id || had.steps.length <= next.steps.length) return next;
  const hadTotal = had.steps_dropped + had.steps.length;
  const nextTotal = next.steps_dropped + next.steps.length;
  const missing = nextTotal - hadTotal;
  if (missing < 0 || missing > next.steps.length) return next;
  return { ...next, steps: [...had.steps, ...(missing === 0 ? [] : next.steps.slice(next.steps.length - missing))], steps_dropped: had.steps_dropped };
}
const startedMs = (run: RunStatus): number => (run.started_at === null ? Number.NaN : Date.parse(run.started_at));

function entryState(sections: readonly RunStatus[]): PanelEntry["state"] {
  if (sections.some((run) => run.state === "running")) return "running";
  return sections.some((run) => run.state === "queued") ? "queued" : "ended";
}

const RANK = { running: 0, queued: 1, ended: 2 } as const;
const newest = (entry: PanelEntry): number => Math.max(...entry.sections.map((run) => (Number.isNaN(startedMs(run)) ? 0 : startedMs(run))));
const queuePlace = (entry: PanelEntry): number => Math.min(...entry.sections.map((run) => run.queue_position ?? Number.MAX_SAFE_INTEGER));

/** Group the manager's runs by `entry_id`. Running entries first, then queued ones in queue order, then ended ones; newest first within running and ended. */
export function groupEntries(runs: readonly RunStatus[]): PanelEntry[] {
  const byId = new Map<string, RunStatus[]>();
  for (const run of runs) {
    if (run.entry_id === null || run.state === "idle") continue;
    byId.set(run.entry_id, [...(byId.get(run.entry_id) ?? []), run]);
  }
  const entries: PanelEntry[] = [...byId].map(([entry_id, list]) => {
    const sections = [...list].sort((a, b) => (Number.isNaN(startedMs(a)) ? Infinity : startedMs(a)) - (Number.isNaN(startedMs(b)) ? Infinity : startedMs(b)) || 0);
    return { entry_id, sections, state: entryState(sections) };
  });
  return entries.sort((a, b) => RANK[a.state] - RANK[b.state] || (a.state === "queued" ? queuePlace(a) - queuePlace(b) : newest(b) - newest(a)));
}

/** What a section is called inside its entry. */
export function sectionTitle(run: RunStatus): string {
  if (run.kind === "find-jobs") {
    if (run.find_mode === "score") return "Scoring";
    if (run.find_mode === "links") return "Application links";
    if (run.find_mode === "link") return "Application link";
    return "Search";
  }
  return run.kind === null ? "Run" : KIND_LABELS[run.kind];
}

/** The entry's heading: its first section's kind and target, or the find mode. */
export function entryTitle(entry: PanelEntry): string {
  const first = entry.sections[0];
  if (first.kind === "find-jobs") {
    if (first.find_mode === "link") return first.target === null ? "Find application link" : `Find application link: ${first.target}`;
    if (first.find_mode === "links") return "Looking up company links";
    return `Find jobs: ${runModeLabel(first.find_mode ?? "")}`;
  }
  if (first.kind === null) return "Run";
  const label = KIND_LABELS[first.kind];
  return first.kind === "doctor" || first.target === null ? label : `${label}: ${first.target}`;
}

const dollars = (usd: number): string => `$${usd.toFixed(2)}`;

/** "$0.36"; the no-result text for a run that ended without a result event; empty while the run is still going. */
export function costText(run: RunStatus): string {
  if (run.cost_usd !== null) return dollars(run.cost_usd);
  return isLive(run) || run.state === "idle" ? "" : NO_COST;
}

export function totalCost(entries: readonly PanelEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.sections.reduce((inner, run) => inner + (run.cost_usd ?? 0), 0), 0);
}

/** Seconds since the run's last line when that is over the quiet threshold; null otherwise and for a run that is not running. */
export function quietSeconds(run: RunStatus, nowMs: number): number | null {
  if (run.state !== "running") return null;
  const since = run.last_event_at ?? run.started_at;
  if (since === null) return null;
  const at = Date.parse(since);
  if (Number.isNaN(at)) return null;
  const seconds = Math.floor((nowMs - at) / 1000);
  return seconds > QUIET_AFTER_S ? seconds : null;
}

/** Whole seconds as "0:25", "12:04" or "1:02:05"; never negative. */
export function clockText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** How long a run has been going: "0:25", "12:04"; "0:00" with no usable start. */
export function elapsedText(startedAt: string | null, nowMs: number): string {
  const at = startedAt === null ? Number.NaN : Date.parse(startedAt);
  return clockText(Number.isNaN(at) ? 0 : (nowMs - at) / 1000);
}

/** How long a finished run took, from its start to its last line (the result line); null when either time is missing. */
export function durationText(run: RunStatus): string | null {
  if (run.started_at === null || run.last_event_at === null) return null;
  const start = Date.parse(run.started_at);
  const end = Date.parse(run.last_event_at);
  return Number.isNaN(start) || Number.isNaN(end) ? null : clockText((end - start) / 1000);
}

/** Where the result lives. A find run's `job` is its run id, not a job; a single-job link run names its job in `link_job`. */
export function resultHref(run: RunStatus): string | null {
  switch (run.kind) {
    case "tailor": return run.job === null ? null : `/jobs/${encodeURIComponent(run.job)}#documents`;
    case "check-email": return run.job === null ? null : `/jobs/${encodeURIComponent(run.job)}`;
    case "find-jobs":
      if (run.find_mode !== "link") return "/find";
      return run.link_job ? `/jobs/${encodeURIComponent(run.link_job)}#application` : null;
    case "doctor": return "/doctor";
    default: return null;
  }
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const GENERIC_FAILURE = "The run did not finish.";

function findDone(run: RunStatus): string {
  const find = run.find;
  if (run.find_mode === "score") return find === null ? "Scoring finished." : `Scored ${plural(find.candidates, "result", "results")}.`;
  if (run.find_mode === "links") {
    if (find === null) return "Link lookup finished.";
    return find.candidates === 0 ? "No application links found." : `Suggested ${plural(find.candidates, "application link", "application links")}. Confirm each on its job page.`;
  }
  // The single-job link run reports no count today (jf stores its link, the summary adds none), so no result is claimed.
  if (run.find_mode === "link") return "Finished. A link it found waits on the job page for you to confirm.";
  return find === null ? "Search finished." : `Found ${plural(find.candidates, "new result", "new results")}, ${find.skipped} skipped.`;
}

/** One fixed sentence per kind, state and error word. Never built from the run's own text. */
export function outcomeText(run: RunStatus): string {
  switch (run.state) {
    case "queued": return "Waiting in the queue.";
    case "cancelled":
      if (run.kind === "tailor") return "Cancelled. Nothing was published.";
      return run.kind === "find-jobs" ? "Cancelled. Anything already stored stays in the list." : "Cancelled.";
    case "failed": {
      if (run.refusal) return run.refusal;
      const words = run.kind === "doctor" ? DOCTOR_ERROR_TEXT : ERROR_TEXT;
      return (run.error !== null && words[run.error]) || GENERIC_FAILURE;
    }
    case "done":
      if (run.kind === "tailor") return run.outcome === "ok" ? "Drafted. Review the documents on the job page, then approve." : "Finished without a result that could be read. Check the files.";
      if (run.kind === "check-email") return "Mail check finished. What it found is on the job page.";
      if (run.kind === "doctor") return run.outcome === "ok" ? "Claude and Gmail answered." : "The check ran, but the answer was not what it expects.";
      return findDone(run);
    default: return "";
  }
}

/** The status one caller sees: with a job, that job's active run, else its newest finished run, else idle; without one, the list's first (the newest active, else the newest finished). */
export function statusFor(runs: readonly RunStatus[], job?: string): RunStatus {
  if (job === undefined) return runs[0] ?? IDLE_RUN;
  const mine = runs.filter((run) => run.job === job && run.kind !== "find-jobs");
  return mine.find(isLive) ?? mine[0] ?? IDLE_RUN;
}

/** True once the run with this id is in the list and is no longer running or queued (its page may re-read what it changed). */
export function linkRunEnded(runs: readonly RunStatus[], runId: string | null): boolean {
  if (runId === null) return false;
  const found = runs.find((run) => run.run_id === runId);
  return found !== undefined && !isLive(found);
}

/** Whether data read at `readAtMs` (before the read began) was read after the run ended, so it holds what the run stored. */
export function readAfter(run: RunStatus, readAtMs: number | undefined): boolean {
  if (readAtMs === undefined || run.last_event_at === null) return true;
  return !(readAtMs <= Date.parse(run.last_event_at));
}

/** What a job's own link search has to say on the job's page; null for nothing. */
export type LinkRunNote = { state: "looking" | "reading" | "miss" } | { state: "failed"; text: string };

/** From the job's newest single-job link run, so the line follows the run and not the button that started it. */
export function linkRunNote(runs: readonly RunStatus[], job: string, hasSuggestion: boolean, readAtMs?: number): LinkRunNote | null {
  const own = runs.filter((run) => run.kind === "find-jobs" && run.find_mode === "link" && run.link_job === job);
  if (own.some(isLive)) return { state: "looking" };
  const latest = [...own].sort((a, b) => (startedMs(b) || 0) - (startedMs(a) || 0))[0];
  if (latest === undefined) return null;
  if (latest.state === "failed") return { state: "failed", text: outcomeText(latest) };
  if (latest.state !== "done" || hasSuggestion) return null;
  return { state: readAfter(latest, readAtMs) ? "miss" : "reading" };
}

/** What the panel may show of a job's application link: one that waits for the owner's Confirm, or the saved one; and the LinkedIn posting. */
export interface FoundLink {
  suggested: string | null;
  saved: string | null;
  posting: string | null;
  /** `jf local-data` left one of the job's links out, so "none" cannot be claimed. */
  withheld?: true;
}

/** By job id, from `jf local-data` (masked there), never from a run's own text. A job with none of the three is left out. */
export function foundLinks(jobs: readonly { id: string; apply_url: string | null; apply_url_suggested: string | null; urls: readonly string[]; links_withheld?: boolean }[]): Record<string, FoundLink> {
  const found: Record<string, FoundLink> = {};
  for (const job of jobs) {
    const saved = job.apply_url || null;
    const suggested = saved === null ? job.apply_url_suggested || null : null;
    const posting = linkedInPosting(job.urls);
    const withheld = job.links_withheld === true;
    if (saved !== null || suggested !== null || posting !== null || withheld) found[job.id] = { suggested, saved, posting, ...(withheld ? { withheld } : {}) };
  }
  return found;
}

/** The panel hides an entry only after it ended and every one of its runs was dismissed: a run that joins it later (scoring after a search) shows it again. */
export function isDismissedEntry(entry: PanelEntry, dismissed: ReadonlySet<string>): boolean {
  return entry.state === "ended" && entry.sections.every((run) => run.run_id !== null && dismissed.has(run.run_id));
}

const browserStorage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined; // some browsers throw on the access itself
  }
};

/** The dismissed run ids this browser kept; [] when there is none, the value is off its shape, or the storage throws. */
export function readDismissed(storage: Pick<Storage, "getItem"> | undefined = browserStorage()): string[] {
  if (storage === undefined) return [];
  try {
    const raw = storage.getItem(DISMISSED_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Keep the newest fifty. A storage that is full or blocked loses the list; it never throws. */
export function writeDismissed(ids: readonly string[], storage: Pick<Storage, "setItem"> | undefined = browserStorage()): void {
  if (storage === undefined) return;
  try {
    storage.setItem(DISMISSED_KEY, JSON.stringify(ids.slice(-MAX_DISMISSED)));
  } catch {
    // without storage the panel reappears on reload until dismissed again
  }
}
