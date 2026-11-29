"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ScoreFloorSelect } from "@/components/mc/ScoreFloorSelect";
import { meetsFloor } from "@/lib/rows";
import { sourceLabel } from "@/lib/sources";
import {
  MAX_IGNORE_REASON, SCORE_CONFIRM, failureLines, postJson, runModeLabel, scoreBody, type Post,
} from "@local/lib/find-client";
import { CANDIDATE_SORTS, foundDay, isCandidateSort, rowSources, sortedRows, type CandidateSort } from "@local/lib/find-sort";
import { FAILED, outcomeFor, type Outcome } from "@local/lib/outcome";
import { linkHref } from "@local/lib/apply-url";
import { noteRunStarted } from "@local/lib/run-status-client";
import type { Availability } from "@local/lib/runner";
import type { CandidateItem, CandidateRun } from "@local/lib/types";

export type Decision = "accept" | "ignore-posting" | "ignore-company";

/** The reason Ignore all gives each row: why the row was dropped in the first place. */
const FILTER_REASON = "title filter";
const ADDED = "Added to your tracker.";
const IGNORED = "Ignored.";

/** The body of one decision. A reason goes with an ignore only, and a blank one is left out. */
export function decisionBody(run: string, item: string, decision: Decision, reason: string): Record<string, unknown> {
  const trimmed = reason.trim();
  return { run, item, decision, ...(decision !== "accept" && trimmed !== "" ? { reason: trimmed } : {}) };
}

/**
 * Send one decision and say what happened. A refusal from `jf` (for instance "title holds text the exports refuse; ignore this
 * candidate instead") is shown as it came; nothing here quotes the candidate.
 */
export async function sendDecision(post: Post, csrf: string, run: string, item: string, decision: Decision, reason: string): Promise<Outcome> {
  let res;
  try {
    res = await post("/api/candidates/decide", csrf, decisionBody(run, item, decision, reason));
  } catch {
    return { tone: "error", text: [FAILED] };
  }
  const outcome = outcomeFor(res.status, res.body);
  if (outcome.tone === "error") return outcome;
  const done = decision === "accept" ? ADDED : IGNORED;
  return outcome.tone === "ok" ? { tone: "ok", text: [done] } : { tone: "warn", text: [done, ...outcome.text] };
}

/** Ignore every listed row's posting, one request after the other; the first failure stops it. */
export async function ignoreAll(post: Post, csrf: string, run: string, items: readonly string[]): Promise<Outcome> {
  let done = 0;
  for (const item of items) {
    const outcome = await sendDecision(post, csrf, run, item, "ignore-posting", FILTER_REASON);
    if (outcome.tone === "error") return { tone: "error", text: [`Ignored ${done} of ${items.length}. ${outcome.text[0] ?? ""}`.trim()] };
    done += 1;
  }
  return { tone: "ok", text: [`Ignored ${done} of ${items.length}.`] };
}

/** Start a scoring run over one run's results after the confirm; null when the owner declined it. */
export async function startScore(post: Post, csrf: string, run: string, confirm: (message: string) => boolean): Promise<Outcome | null> {
  if (!confirm(SCORE_CONFIRM)) return null;
  try {
    const res = await post("/api/run", csrf, scoreBody(run));
    if (res.status === 202) return { tone: "ok", text: ["Scoring started. The scores appear here when it ends."] };
    return { tone: "error", text: [failureLines(res.body)[0]] };
  } catch {
    return { tone: "error", text: [FAILED] };
  }
}

const webLink = (url: string | null): string | null => {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
};

function CandidateRow({ run, item, busy, onDecide }: { run: string; item: CandidateItem; busy: boolean; onDecide: CandidatesViewProps["onDecide"] }) {
  const [reason, setReason] = useState("");
  const href = webLink(item.url);
  const suggestedText = typeof item.apply_url_suggested === "string" && item.apply_url_suggested !== "" ? item.apply_url_suggested : null;
  const suggested = linkHref(suggestedText, false); // a suggestion is a link only when it is https
  const key = typeof item.source_id === "string" && item.source_id.startsWith("linkedin:") ? item.source_id : null; // only a LinkedIn key: another source's key is that site's own id
  return (
    <li className="lm-cand" data-testid="cand-row">
      <h4 className="lm-cand-head"><span className="lm-cand-company">{item.company}</span> <span className="lm-cand-title">{item.title}</span></h4>
      <p className="lm-cand-meta">
        {item.location !== "" && <span>{item.location}</span>}
        <span data-testid="cand-pay">{item.pay_text ?? "No pay posted"}</span>
        {rowSources(run, item).map((seen, index) => (
          <span key={index} className="chip" title="How and when this was found" data-testid="cand-source">{sourceLabel(seen.source)} · {seen.found}</span>
        ))}
        <span data-testid="cand-row-score">{item.score === null ? "Not scored yet" : <>Score <span className="row-score">{item.score}</span>{item.band ? ` (${item.band})` : ""}</>}</span>
        {key !== null && <span className="chip" title="The posting's key on LinkedIn" data-testid="cand-key">{key}</span>}
        {href ? <a className="case-link" href={href} target="_blank" rel="noreferrer noopener">Open posting</a> : <span className="muted">Link withheld</span>}
      </p>
      {suggestedText !== null && (
        <p className="lm-cand-suggested" data-testid="cand-suggested">
          Application link found by search, please check:{" "}
          {suggested !== null
            ? <a className="case-link" data-testid="cand-suggested-link" href={suggested} target="_blank" rel="noopener noreferrer">{new URL(suggested).host}</a>
            : <span className="lm-wrap">{suggestedText}</span>}
        </p>
      )}
      {item.reason && <p className="lm-cand-reason" data-testid="cand-reason">{item.reason}</p>}
      <div className="lm-cand-actions">
        <button type="button" className="lm-primary" data-testid="cand-add" disabled={busy} onClick={() => onDecide(run, item.id, "accept", "")}>Add</button>
        <button type="button" data-testid="cand-ignore-posting" disabled={busy} onClick={() => onDecide(run, item.id, "ignore-posting", reason)}>Ignore posting</button>
        <button type="button" data-testid="cand-ignore-company" disabled={busy} onClick={() => onDecide(run, item.id, "ignore-company", reason)}>Ignore company</button>
        <input
          type="text" value={reason} maxLength={MAX_IGNORE_REASON} data-testid="cand-reason-input" aria-label={`Reason to ignore ${item.company} (optional)`}
          placeholder="Reason to ignore (optional)" onChange={(event) => setReason(event.target.value)}
        />
      </div>
    </li>
  );
}

export interface CandidatesViewProps {
  runs: readonly CandidateRun[];
  /** How many runs could not be read and are not in `runs`. */
  unreadable: number;
  /** A decision or a scoring start is in flight: every button waits. */
  busy: boolean;
  outcome: Outcome | null;
  /** Whether a scoring run could start now (the Score button). */
  scoreAvailability: Availability;
  /** The chosen order of the one list of every run's rows. */
  sort?: CandidateSort;
  onSort?: (sort: CandidateSort) => void;
  /** Rows under this score are not drawn. */
  floor?: number;
  onFloor?: (floor: number) => void;
  onDecide: (run: string, item: string, decision: Decision, reason: string) => void;
  onIgnoreAll: (run: string, items: string[]) => void;
  onScore: (run: string) => void;
}

/** One search's own business: its Score button and its filtered rows. Its open rows are in the one list above; nothing to show, no section. */
function RunSection({ run, props }: { run: CandidateRun; props: CandidatesViewProps }) {
  const open = run.items.filter((item) => item.filtered === null);
  const filtered = run.items.filter((item) => item.filtered !== null);
  const needsScore = open.some((item) => item.score === null);
  const day = foundDay(run.run);
  if (!needsScore && filtered.length === 0) return null;
  return (
    <section className="lm-cand-run" aria-label={`${runModeLabel(run.mode)}, ${day}`} data-testid="cand-run">
      <h3 className="lm-cand-run-head">{runModeLabel(run.mode)} <span className="muted">{day}</span></h3>
      {needsScore && (
        <p className="lm-cand-score">
          <button type="button" data-testid="cand-score" disabled={props.busy || !props.scoreAvailability.available} onClick={() => props.onScore(run.run)}>Score</button>
          <span className="muted lm-hint"> Some results have no score yet.{!props.scoreAvailability.available ? ` ${props.scoreAvailability.reason ?? ""}` : ""}</span>
        </p>
      )}
      {filtered.length > 0 && (
        <details className="lm-more lm-cand-filtered">
          <summary>{`Filtered by title (${filtered.length})`}</summary>
          <p className="muted lm-hint">These titles did not match what you search for. Ignore them so later searches skip them, or Add one you want.</p>
          <p><button type="button" data-testid="cand-ignore-all" disabled={props.busy} onClick={() => props.onIgnoreAll(run.run, filtered.map((item) => item.id))}>Ignore all</button></p>
          <ul className="lm-cands" role="list">{filtered.map((item) => <CandidateRow key={item.id} run={run.run} item={item} busy={props.busy} onDecide={props.onDecide} />)}</ul>
        </details>
      )}
    </section>
  );
}

/** Presentation only, so a test can render each state. */
export function CandidatesView(props: CandidatesViewProps) {
  const sort = props.sort ?? "score";
  const shownRows = sortedRows(props.runs, sort).filter((row) => meetsFloor(row.item.score, props.floor ?? 0));
  return (
    <section className="lm-cand-list" aria-label="Results waiting for you" data-testid="cand-section">
      {props.unreadable > 0 && <p role="alert" data-tone="warn" data-testid="cand-unreadable">Some results could not be read; run jf validate</p>}
      {props.runs.length === 0 && props.unreadable === 0 && <p className="empty">No results waiting. Start a search above.</p>}
      {props.runs.length > 0 && (
        <p className="lm-cand-sort">
          <label>Sort by{" "}
            <select data-testid="cand-sort" value={sort} onChange={(event) => { if (isCandidateSort(event.target.value)) props.onSort?.(event.target.value); }}>
              {CANDIDATE_SORTS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </p>
      )}
      {props.runs.length > 0 && <ScoreFloorSelect value={props.floor ?? 0} onChange={(next) => props.onFloor?.(next)} />}
      {props.runs.length > 0 && shownRows.length === 0 && <p className="empty">No results at this score.</p>}
      <ul className="lm-cands" role="list" data-testid="cand-flat">
        {shownRows.map((row) => <CandidateRow key={`${row.run}/${row.item.id}`} run={row.run} item={row.item} busy={props.busy} onDecide={props.onDecide} />)}
      </ul>
      {props.runs.map((run) => <RunSection key={run.run} run={run} props={props} />)}
      <div className="lm-outcome" aria-live="polite" data-testid="cand-outcome">
        {props.outcome && props.outcome.text.length > 0 && (
          <div role={props.outcome.tone === "error" ? "alert" : "status"} data-tone={props.outcome.tone}>
            {props.outcome.text.map((line, index) => <p key={index}>{line}</p>)}
          </div>
        )}
      </div>
    </section>
  );
}

export interface CandidatesReviewProps {
  csrf: string;
  runs: readonly CandidateRun[];
  unreadable: number;
  scoreAvailability: Availability;
}

export function CandidatesReview({ csrf, runs, unreadable, scoreAvailability }: CandidatesReviewProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [sort, setSort] = useState<CandidateSort>("score");
  const [floor, setFloor] = useState(0);

  async function finish(work: Promise<Outcome | null>) {
    setBusy(true);
    const result = await work;
    setBusy(false);
    setOutcome(result);
    if (result !== null && result.tone !== "error") router.refresh(); // the decided rows leave the list
  }

  return (
    <CandidatesView
      runs={runs} unreadable={unreadable} busy={busy} outcome={outcome} scoreAvailability={scoreAvailability} sort={sort} onSort={setSort} floor={floor} onFloor={setFloor}
      onDecide={(run, item, decision, reason) => void finish(sendDecision(postJson, csrf, run, item, decision, reason))}
      onIgnoreAll={(run, items) => void finish(ignoreAll(postJson, csrf, run, items))}
      onScore={(run) => void finish(startScore(postJson, csrf, run, (message) => window.confirm(message)).then((result) => {
        if (result !== null && result.tone === "ok") noteRunStarted(); // the run panel and the run line read at once
        return result;
      }))}
    />
  );
}
