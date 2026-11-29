"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { STATUS_TONE, STATUS_WORD, hintText, whenText } from "@local/components/doctor-display";
import type { DoctorCheck } from "@local/lib/doctor";
import { DOCTOR_CONFIRM, DOCTOR_ERROR_TEXT, DOCTOR_GMAIL_UNAVAILABLE } from "@local/lib/documents-copy";
import { postJson, type Post } from "@local/lib/find-client";
import { IDLE_RUN as NO_RUN } from "@local/lib/run-activity";
import { noteRunStarted, useRunStatus } from "@local/lib/run-status-client";
import type { Availability, RunStatus } from "@local/lib/runner";

/** Type-only imports above: this file runs in the browser and must not pull in the checks themselves (node:child_process). */
export interface DoctorBilledView {
  at: string;
  claude: true;
  gmail: "ok" | "unavailable";
}

const BUSY = "Claude is busy with another task. Wait for it to finish, then try again.";
const GENERIC_FAILURE = "That did not go through.";
const REFRESH_FAILED = "The checks could not be refreshed.";
const DAILY = "A short Claude check may also run once a day while the manager is on a branch other than main; JF_DOCTOR_SCHEDULE=0 turns it off.";

const dollars = (cost: number | null) => (cost === null ? "" : ` Cost $${cost.toFixed(2)}.`);

const RUN_STATES: readonly string[] = ["idle", "running", "done", "failed", "cancelled"];
/** A started run's status: an object whose `state` is a known word and whose `kind` is the Doctor. Anything else is not trusted. */
function isRunStatusBody(value: unknown): value is RunStatus {
  if (typeof value !== "object" || value === null) return false;
  const { state, kind } = value as { state?: unknown; kind?: unknown };
  return typeof state === "string" && RUN_STATES.includes(state) && kind === "doctor";
}

export type StartDoctorOutcome = { started: true; status: unknown } | { started: false; error: string | null };

/** Start the billed check after the confirm. `error: null` means the owner declined. */
export async function startDoctor(post: Post, csrf: string, confirm: (message: string) => boolean): Promise<StartDoctorOutcome> {
  if (!confirm(DOCTOR_CONFIRM)) return { started: false, error: null };
  try {
    const res = await post("/api/run", csrf, { kind: "doctor" });
    if (res.status === 202 && isRunStatusBody(res.body.status)) return { started: true, status: res.body.status };
    if (res.status === 202) return { started: false, error: GENERIC_FAILURE }; // accepted, but the answer is not a run status: show nothing of it
    return { started: false, error: typeof res.body.error === "string" && res.body.error !== "" ? res.body.error : GENERIC_FAILURE };
  } catch {
    return { started: false, error: GENERIC_FAILURE };
  }
}

export interface DoctorPanelProps {
  checks: DoctorCheck[];
  billed: DoctorBilledView | null;
  run: RunStatus;
  availability: Availability;
  busy: boolean;
  refreshing: boolean;
  /** A fixed-words error: the page could not run the checks, or a start was refused. */
  error: string | null;
  onRefresh: () => void;
  onRun: () => void;
  onCancel: () => void;
}

function ChecksTable({ checks }: { checks: DoctorCheck[] }) {
  return (
    <div className="table-wrap">
      <table className="stack lm-doctor-table" data-testid="doctor-table">
        <thead>
          <tr>
            {["Check", "Status", "Detail", "Used for", "What to do", "Checked"].map((name) => <th key={name} scope="col">{name}</th>)}
          </tr>
        </thead>
        <tbody>
          {checks.map((row) => (
            <tr key={row.id} data-testid={`doctor-row-${row.id}`} data-status={row.status}>
              <td data-label="Check">{row.label}</td>
              <td data-label="Status"><span className="chip" data-tone={STATUS_TONE[row.status]}>{STATUS_WORD[row.status]}</span></td>
              <td data-label="Detail">{row.detail}</td>
              <td data-label="Used for">{row.usedFor}</td>
              <td data-label="What to do">{row.hint === null ? null : hintText(row.hint)}</td>
              <td data-label="Checked">{whenText(row.checkedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BilledResult({ billed }: { billed: DoctorBilledView | null }) {
  if (billed === null) return <p className="muted" data-testid="doctor-billed-none">No billed check has run yet.</p>;
  return (
    <div data-testid="doctor-billed">
      <p>Last checked {whenText(billed.at)}. Claude signed in. {billed.gmail === "ok" ? "Gmail answered." : DOCTOR_GMAIL_UNAVAILABLE}</p>
    </div>
  );
}

function RunResult({ run }: { run: RunStatus }) {
  if (run.kind !== "doctor" || run.state === "running" || run.state === "idle") return null;
  if (run.state === "cancelled") return <p role="status" data-testid="doctor-result">Cancelled.</p>;
  if (run.state === "failed") return <p role="alert" data-testid="doctor-result">{(run.error && DOCTOR_ERROR_TEXT[run.error]) || "The check did not finish."}{dollars(run.cost_usd)}</p>;
  return <p role="status" data-testid="doctor-result">Claude finished the check.{dollars(run.cost_usd)}</p>;
}

/** Presentation only, so a test can render each state. */
export function DoctorPanelView(props: DoctorPanelProps) {
  const { run, availability } = props;
  const running = run.state === "running";
  const mine = run.kind === "doctor";
  const canRun = availability.available && !props.busy && !running;
  return (
    <section className="lm-doctor" aria-label="Doctor" data-testid="doctor-section">
      <div className="lm-doctor-head">
        <h2>Free checks</h2>
        <button type="button" data-testid="doctor-refresh" disabled={props.refreshing} onClick={props.onRefresh}>Check again</button>
      </div>
      <p className="muted lm-hint">Nothing here uses Claude or changes a file.</p>
      {props.checks.length > 0 && <ChecksTable checks={props.checks} />}
      {props.checks.length === 0 && props.error === null && <p className="muted" data-testid="doctor-empty">No checks to show.</p>}
      <h2>Claude and Gmail</h2>
      <BilledResult billed={props.billed} />
      {running && mine ? (
        <div className="lm-doctor-run">
          <p role="status">Claude is checking that it can sign in and reach Gmail. This takes a minute; you can leave this page.</p>
          <button type="button" data-testid="doctor-cancel" onClick={props.onCancel}>Cancel</button>
        </div>
      ) : (
        <div className="lm-doctor-billed-actions">
          <button type="button" data-testid="doctor-run" disabled={!canRun} onClick={props.onRun}>Check Gmail and Claude</button>
          <p className="muted lm-hint">{DOCTOR_CONFIRM}</p>
          {!availability.available && <p className="muted lm-hint" data-testid="doctor-unavailable">{availability.reason}{availability.hint ? ` ${availability.hint}` : ""}</p>}
        </div>
      )}
      {running && !mine && <p role="status" data-testid="doctor-busy">{BUSY}</p>}
      {props.error && <p role="alert" data-testid="doctor-error">{props.error}</p>}
      <RunResult run={run} />
      <p className="muted lm-hint" data-testid="doctor-daily">{DAILY}</p>
    </section>
  );
}

export interface DoctorViewProps {
  checks: DoctorCheck[];
  billed: DoctorBilledView | null;
  csrf: string;
  runAvailability: Availability;
  /** The run in progress when the page loaded (a Doctor run may already be going). */
  initialRun?: RunStatus;
  /** Fixed words when the page could not run the checks. */
  initialError?: string | null;
}

interface DoctorBody {
  ok?: boolean;
  checks?: DoctorCheck[];
  billed?: DoctorBilledView | null;
}

/** The Doctor page's client part: the table, Check again (re-reads `/api/doctor?refresh=1`), the billed button and its run line. */
export function DoctorView(props: DoctorViewProps) {
  const [checks, setChecks] = useState(props.checks);
  const [billed, setBilled] = useState(props.billed);
  const { status: run, refresh } = useRunStatus(undefined, props.initialRun ?? NO_RUN);
  const [availability, setAvailability] = useState(props.runAvailability);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(props.initialError ?? null);

  const reload = useCallback(async (refresh: boolean) => {
    setRefreshing(true);
    const res = await fetch(refresh ? "/api/doctor?refresh=1" : "/api/doctor").catch(() => null);
    const body = (await res?.json().catch(() => null)) as DoctorBody | null;
    setRefreshing(false);
    if (res?.ok && body?.ok && Array.isArray(body.checks)) {
      setChecks(body.checks);
      setBilled(body.billed ?? null);
      setError(null);
    } else setError(REFRESH_FAILED);
  }, []);

  // The shared poller carries the status; whether a billed check could start comes only from the full route, read once when a run has ended.
  const readAvailability = useCallback(async () => {
    const res = await fetch("/api/run/status").catch(() => null);
    const body = (await res?.json().catch(() => null)) as { availability?: Record<string, Availability> | null } | null;
    const next = body?.availability?.doctor;
    if (next) setAvailability(next);
  }, []);

  const previous = useRef(run.state);
  useEffect(() => {
    if (previous.current === "running" && run.state !== "running") {
      void reload(false); // a run just ended: its saved result is read back
      void readAvailability();
    }
    previous.current = run.state;
  }, [run.state, reload, readAvailability]);

  async function start() {
    setError(null);
    setBusy(true);
    const out = await startDoctor(postJson, props.csrf, (message) => window.confirm(message));
    setBusy(false);
    if (out.started) noteRunStarted(out.status as RunStatus);
    else if (out.error !== null) setError(out.error);
  }

  async function cancel() {
    // The run is named: with tailor jobs queued a bare cancel would be refused as ambiguous.
    await postJson("/api/run/cancel", props.csrf, run.run_id === null ? {} : { run_id: run.run_id }).catch(() => null);
    refresh();
  }

  return (
    <DoctorPanelView
      checks={checks} billed={billed} run={run} availability={availability} busy={busy} refreshing={refreshing} error={error}
      onRefresh={() => void reload(true)} onRun={() => void start()} onCancel={() => void cancel()}
    />
  );
}
