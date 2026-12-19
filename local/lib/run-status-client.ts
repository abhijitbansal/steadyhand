/**
 * One shared poller of the manager's runs, for every client component that shows a run (the run activity panel, the Documents section,
 * Find, Check email, the Doctor page). It starts with the first subscriber and stops with the last, reads
 * `/api/run/status?status_only=1` (no git, no settings checks), and each caller derives its own status from the one list. No node
 * imports, and nothing runs at import time (the file is also evaluated while the server renders).
 */
import { useEffect, useState } from "react";
import { FIND_RUN_EVENT } from "./find-client";
import { ACTIVE_POLL_MS, IDLE_POLL_MS, keepSteps, statusFor } from "./run-activity";
import type { RunStatus } from "./runner";

/** Fired on `window` after a page started a run, so the poller reads at once and speeds up. */
export const RUN_STARTED_EVENT = "jf:run-started";
const STATUS_URL = "/api/run/status?status_only=1";
/** How long a run a page just started is kept in the list when the server's answer does not carry it yet (a read that began before the start). */
const PENDING_TTL_MS = 10_000;

export interface Snapshot {
  /** False until the first answer (or the first run a page started): until then a container shows its server-rendered status. */
  loaded: boolean;
  runs: RunStatus[];
}

const EMPTY: Snapshot = { loaded: false, runs: [] };
let snapshot: Snapshot = EMPTY;
const listeners = new Set<() => void>();
const pending = new Map<string, { status: RunStatus; until: number }>();
let timer: ReturnType<typeof setTimeout> | undefined;
let inflight = false;
let again = false;
let lastKey = "";
let detach: (() => void) | undefined;

export const getSnapshot = (): Snapshot => snapshot;

function publish(next: Snapshot): void {
  snapshot = next;
  for (const listener of [...listeners]) listener();
}

const isLive = (run: RunStatus): boolean => run.state === "running" || run.state === "queued";
const isRunStatus = (value: unknown): value is RunStatus =>
  typeof value === "object" && value !== null && typeof (value as RunStatus).state === "string" && typeof (value as RunStatus).run_id === "string" && Array.isArray((value as RunStatus).steps);

/** The `runs` of an answer, each checked for the shape the panel needs; null when the answer carries no list. */
function parseRuns(body: unknown): RunStatus[] | null {
  const list = typeof body === "object" && body !== null ? (body as { runs?: unknown }).runs : undefined;
  return Array.isArray(list) ? list.filter(isRunStatus) : null;
}

/** The server's list plus any run a page started that the answer does not carry yet (until it does, or ten seconds pass). */
function withPending(runs: RunStatus[]): RunStatus[] {
  const now = Date.now();
  const missing: RunStatus[] = [];
  for (const [id, entry] of [...pending]) {
    if (runs.some((run) => run.run_id === id) || now > entry.until) pending.delete(id);
    else missing.push(entry.status);
  }
  return [...missing, ...runs];
}

async function poll(): Promise<void> {
  if (typeof document !== "undefined" && document.hidden) return; // a hidden tab looks again when it is looked at
  if (inflight) {
    again = true;
    return;
  }
  inflight = true;
  try {
    const res = await fetch(STATUS_URL);
    const runs = res.ok ? parseRuns(await res.json().catch(() => null)) : null;
    if (runs !== null && listeners.size > 0) {
      const merged = withPending(runs).map((run) => keepSteps(snapshot.runs.find((had) => had.run_id === run.run_id), run)); // an ended run arrives with its last steps only: keep the ones already shown
      const key = JSON.stringify(merged);
      // An answer identical to the last one changes nothing: no re-render of every subscriber (ten-second idle polls mostly are).
      if (!snapshot.loaded || key !== lastKey) {
        lastKey = key;
        publish({ loaded: true, runs: merged });
      }
    }
  } catch {
    // the server is away: keep what is shown
  } finally {
    inflight = false;
  }
  if (again) {
    again = false;
    void poll();
  }
}

const delay = (): number => (snapshot.runs.some(isLive) ? ACTIVE_POLL_MS : IDLE_POLL_MS);

/** Read now, then wait one period (one second while anything runs or waits, ten when idle) for the next read. */
async function cycle(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  await poll();
  if (listeners.size === 0) return;
  clearTimeout(timer);
  timer = setTimeout(() => void cycle(), delay());
}

function start(): void {
  const onWake = (): void => void cycle();
  const onVisible = (): void => {
    if (typeof document !== "undefined" && !document.hidden) onWake();
  };
  const events = ["focus", RUN_STARTED_EVENT, FIND_RUN_EVENT];
  if (typeof window !== "undefined") for (const name of events) window.addEventListener(name, onWake);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
  detach = () => {
    if (typeof window !== "undefined") for (const name of events) window.removeEventListener(name, onWake);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
  };
  onWake();
}

function stop(): void {
  clearTimeout(timer);
  timer = undefined;
  detach?.();
  detach = undefined;
}

/** Listen for changes; the poller runs while at least one listener is subscribed. Returns the unsubscribe. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) start();
  return () => {
    if (!listeners.delete(listener)) return;
    if (listeners.size === 0) stop();
  };
}

/** Read now (a container that just changed something). */
export const refreshRuns = (): void => void cycle();

/**
 * A page started a run and has its status from the 202: show it at once, keep it until the server's own list carries it, and tell the
 * poller to read (it also speeds up to one second). Without a status it only wakes the poller.
 */
export function noteRunStarted(status?: RunStatus): void {
  if (status !== undefined && isRunStatus(status)) {
    pending.set(status.run_id as string, { status, until: Date.now() + PENDING_TTL_MS });
    lastKey = "";
    publish({ loaded: true, runs: [status, ...snapshot.runs.filter((run) => run.run_id !== status.run_id)] });
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(RUN_STARTED_EVENT));
}

export function resetRunStatusStoreForTests(): void {
  stop();
  listeners.clear();
  pending.clear();
  snapshot = EMPTY;
  lastKey = "";
  inflight = false;
  again = false;
}

/**
 * The runs the manager shows and one status among them: with a `job`, that job's active run (else its newest finished one, else idle);
 * without, the newest active run (else the newest finished). `initial` is what the page rendered; it stands until the first answer.
 */
export function useRunStatus(job?: string, initial?: RunStatus): { status: RunStatus; runs: RunStatus[]; loaded: boolean; refresh: () => void } {
  const [snap, setSnap] = useState<Snapshot>(getSnapshot);
  useEffect(() => {
    const sync = (): void => setSnap(getSnapshot());
    const off = subscribe(sync);
    sync();
    return off;
  }, []);
  const status = snap.loaded ? statusFor(snap.runs, job) : (initial ?? statusFor([], job));
  return { status, runs: snap.runs, loaded: snap.loaded, refresh: refreshRuns };
}
