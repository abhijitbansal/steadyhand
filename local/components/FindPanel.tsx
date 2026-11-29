"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ERROR_TEXT } from "@local/lib/documents-copy";
import { MAX_SEARCH_TEXT, SEARCH_LABELS, SEARCH_MODES, beginFind, postJson, type SearchMode } from "@local/lib/find-client";
import { noteRunStarted, useRunStatus } from "@local/lib/run-status-client";
import type { Availability, RunStatus } from "@local/lib/runner";

const BUSY_OTHER = "Claude is busy with another task. Wait for it to finish, then try again.";
const GMAIL_DOWN = "Claude could not reach Gmail. The Gmail connector is not connected or not signed in for Claude, so no alert emails were read.";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const dollars = (cost: number | null) => (cost === null ? "" : ` Cost $${cost.toFixed(2)}.`);

export interface FindViewProps {
  run: RunStatus;
  /** Whether each search could start now, and why not. */
  modes: Record<SearchMode, Availability>;
  busy: boolean;
  /** A start error from the route (409 busy, unavailable) or a missing request text. */
  error: string | null;
  /** The web search request, kept by the panel. */
  text: string;
  onText: (text: string) => void;
  onStart: (mode: SearchMode) => void;
  onCancel: () => void;
}

/** The searches that cannot start, grouped by the reason they give: one line per reason, not one per search. */
function unavailableGroups(modes: Record<SearchMode, Availability>): [string, string[]][] {
  const groups = new Map<string, string[]>();
  for (const mode of SEARCH_MODES) {
    if (modes[mode].available) continue;
    const why = `${modes[mode].reason ?? "not available"}${modes[mode].hint ? ` ${modes[mode].hint}` : ""}`;
    groups.set(why, [...(groups.get(why) ?? []), SEARCH_LABELS[mode]]);
  }
  return [...groups];
}

function runningText(mode: RunStatus["find_mode"]): string {
  if (mode === "score") return "Claude is scoring the results. Saves wait until it ends; you can leave this page.";
  if (mode === "links") return "Looking up company links. Claude is checking the web for each result's own application page. Saves wait until it ends; you can leave this page.";
  return "Claude is searching. This takes a few minutes; you can leave this page.";
}

function ResultLine({ run }: { run: RunStatus }) {
  if (run.kind !== "find-jobs" || run.state === "running" || run.state === "idle") return null;
  if (run.state === "cancelled") return <p role="status" data-testid="find-result">Cancelled. Anything already stored stays in the list below.</p>;
  const found = run.search?.find ? `The search found ${plural(run.search.find.candidates, "new result", "new results")}.` : null;
  if (run.state === "failed") {
    if (run.search) return <p role="alert" data-testid="find-result">{found ?? "The search finished."} Scoring did not finish; use Score below.{dollars(run.cost_usd)}</p>;
    return <p role="alert" data-testid="find-result">{(run.error && ERROR_TEXT[run.error]) || "The search did not finish."}{dollars(run.cost_usd)}</p>;
  }
  const find = run.find;
  if (run.find_mode === "links") {
    // A link lookup: the count is the rows that gained a suggested link, from the candidate file. Its notes are model text read from web pages and are not shown.
    return (
      <div role="status" data-testid="find-result">
        <p>{find ? `Company links: ${find.candidates} suggested.` : "Company links: lookup finished."} Confirm each on its job page.{dollars(run.cost_usd)}</p>
      </div>
    );
  }
  if (run.search) {
    return (
      <div role="status" data-testid="find-result">
        <p>{found ?? "The search finished."} Claude then scored {plural(find?.candidates ?? 0, "result", "results")}.{dollars(run.cost_usd)}</p>
        {run.search.find?.gmail_unavailable && <p data-testid="find-gmail-down">{GMAIL_DOWN}</p>}
      </div>
    );
  }
  return (
    <div role="status" data-testid="find-result">
      {find && (
        <p>
          Claude finished: {plural(find.candidates, "new result", "new results")} below, {find.skipped} skipped (already tracked, on the ignore list, or repeated).{dollars(run.cost_usd)}
        </p>
      )}
      {!find && <p>Claude finished.{dollars(run.cost_usd)}</p>}
      {find?.gmail_unavailable && <p data-testid="find-gmail-down">{GMAIL_DOWN}</p>}
      {find && find.notes.length > 0 && <ul className="lm-list">{find.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
    </div>
  );
}

/** Presentation only, so a test can render each state. */
export function FindView(props: FindViewProps) {
  const { run, modes } = props;
  const running = run.state === "running";
  const mine = run.kind === "find-jobs";
  const busyElsewhere = running && !mine;
  const locked = props.busy || running;
  const disabled = (mode: SearchMode) => locked || !modes[mode].available || (mode === "free" && props.text.trim() === "");
  return (
    <section className="lm-find" aria-label="Find jobs" data-testid="find-section">
      <div className="lm-find-actions">
        {(["alerts", "boards"] as const).map((mode) => (
          <button key={mode} type="button" data-testid={`find-${mode}`} disabled={disabled(mode)} onClick={() => props.onStart(mode)}>{SEARCH_LABELS[mode]}</button>
        ))}
        <form
          className="lm-find-web"
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled("free")) props.onStart("free");
          }}
        >
          <button type="submit" data-testid="find-free" disabled={disabled("free")}>{SEARCH_LABELS.free}</button>
          <input
            type="text" name="request" value={props.text} maxLength={MAX_SEARCH_TEXT} data-testid="find-text"
            aria-label="What to search the web for" placeholder="For example: VP of Engineering, fintech, remote US"
            onChange={(event) => props.onText(event.target.value)}
          />
        </form>
      </div>
      <p className="muted lm-hint">Each search adds nothing to your tracker. You choose Add or Ignore for every result.</p>
      {unavailableGroups(modes).map(([why, labels]) => (
        <p key={why} className="muted lm-hint" data-testid="find-unavailable">{labels.join(", ")}: {why}</p>
      ))}
      {running && mine && (
        <div className="lm-find-run">
          <p role="status">{runningText(run.find_mode)}{run.via === "extension" ? " Started from the browser panel." : ""}</p>
          <button type="button" data-testid="find-cancel" onClick={props.onCancel}>Cancel</button>
        </div>
      )}
      {busyElsewhere && <p role="status" data-testid="find-busy">{BUSY_OTHER}</p>}
      {props.error && <p role="alert" data-testid="find-error">{props.error}</p>}
      <ResultLine run={run} />
    </section>
  );
}

export interface FindPanelProps {
  csrf: string;
  initialRun: RunStatus;
  modes: Record<SearchMode, Availability>;
}

export function FindPanel(props: FindPanelProps) {
  const router = useRouter();
  // The shared poller also reads at once when the Score button (CandidatesReview) or a start here announces a run.
  const { status: run, refresh } = useRunStatus(undefined, props.initialRun);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A run is told apart by its run_id: a scoring run the search started reuses the search's `job`, but never its run_id.
  const previous = useRef({ state: run.state, runId: run.run_id });
  useEffect(() => {
    const ended = previous.current.state === "running" && run.state !== "running";
    const handedOff = previous.current.state === "running" && run.state === "running" && previous.current.runId !== run.run_id; // a search became its scoring run
    if (ended || handedOff) router.refresh(); // the list is re-read
    previous.current = { state: run.state, runId: run.run_id };
  }, [run.state, run.run_id, router]);

  async function start(mode: SearchMode) {
    setError(null);
    setBusy(true);
    const out = await beginFind({ mode, text, csrf: props.csrf, confirm: (message) => window.confirm(message) });
    setBusy(false);
    if (out.started) noteRunStarted(out.status as RunStatus);
    else setError(out.error);
  }

  async function cancel() {
    // The run is named: with tailor jobs queued a bare cancel would be refused as ambiguous.
    await postJson("/api/run/cancel", props.csrf, run.run_id === null ? {} : { run_id: run.run_id }).catch(() => null);
    refresh();
  }

  return <FindView run={run} modes={props.modes} busy={busy} error={error} text={text} onText={setText} onStart={(mode) => void start(mode)} onCancel={() => void cancel()} />;
}
