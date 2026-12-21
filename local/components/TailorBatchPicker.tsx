"use client";

import { useState } from "react";
import { Block } from "@/components/mc/Block";
import type { Explainer } from "@/lib/explainers";
import type { BatchJob, PostingState } from "@local/lib/batch-jobs";
import { BATCH_FAILED, BATCH_MAX, batchConfirmText } from "@local/lib/documents-copy";
import { failureLines, postJson } from "@local/lib/find-client";
import { noteRunStarted } from "@local/lib/run-status-client";
import type { Availability } from "@local/lib/runner";

export { batchConfirmText };
export type { BatchJob };
export const MAX_BATCH = BATCH_MAX;

/** One job's answer from `/api/run/queue`. */
export interface BatchResult {
  job: string;
  state: string;
  error?: string;
}

/** How a row names its status: a scored job's first draft moves it to Pursuing; a tailored job is redrafted. Any other status reads as itself. */
const BATCH_STATUS_WORDS: Readonly<Record<string, string>> = { scored: "scored (first draft)", tailored: "tailored (redraft)" };
/** What a row says of a job with no posting text; one that has to be pasted cannot be ticked, so the count and the cost in the confirm hold only jobs that can run. */
const POSTING_WORDS: Readonly<Record<PostingState, string>> = { fetch: "the posting is fetched first", missing: "no posting text: paste it into the job's jd.md first" };
const ANSWER_WORDS: Readonly<Record<string, string>> = { running: "started", queued: "queued" };
const jobLabel = (jobs: readonly BatchJob[], id: string): string => {
  const job = jobs.find((candidate) => candidate.id === id);
  return job === undefined ? id : `${job.company} (${job.title})`;
};
const answerText = (result: BatchResult): string => ANSWER_WORDS[result.state] ?? (result.error !== undefined && result.error !== "" ? result.error : "refused");

const isAccepted = (result: BatchResult): boolean => ANSWER_WORDS[result.state] !== undefined;

/** One line per job of the last request; nothing when the list is empty. */
function ResultList({ jobs, results, role, testId }: { jobs: readonly BatchJob[]; results: readonly BatchResult[]; role: "alert" | "status"; testId: string }) {
  if (results.length === 0) return null;
  return (
    <ul className="lm-batch-results" role={role} data-testid={testId}>
      {results.map((result) => <li key={result.job}>{`${jobLabel(jobs, result.job)}: ${answerText(result)}`}</li>)}
    </ul>
  );
}

export interface TailorBatchViewProps {
  jobs: BatchJob[];
  selected: ReadonlySet<string>;
  busy: boolean;
  available: Availability;
  /** The answer of the last request, one line per job. */
  results: BatchResult[] | null;
  /** The request itself failed or was refused (the route's own words, or a fixed sentence). */
  error: string | null;
  onToggle: (id: string) => void;
  onStart: () => void;
  info?: Explainer;
}

/** Presentation only, so a test can render each state. */
export function TailorBatchView(props: TailorBatchViewProps) {
  const { jobs, selected, available } = props;
  const count = selected.size;
  const atCap = count >= MAX_BATCH;
  return (
    <Block id="tailor-batch" title="Generate documents" count={jobs.length} hint="Tick the jobs that are scored, pursuing or already tailored (and not applied to) that you want drafts for. A scored job moves to Pursuing first. A tailored job is redrafted and must be approved again." testId="tailor-batch" info={props.info}>
      <ul className="lm-batch-list">
        {jobs.map((job) => {
          const checked = selected.has(job.id);
          return (
            <li key={job.id}>
              <label className="lm-batch-row">
                <input type="checkbox" checked={checked} disabled={(atCap && !checked) || job.posting === "missing"} onChange={() => props.onToggle(job.id)} data-testid="batch-check" />
                <span className="lm-batch-name"><strong>{job.company}</strong> <span className="muted">{job.title}</span></span>
                {job.posting && <span className="lm-batch-status muted" data-testid="batch-posting">{POSTING_WORDS[job.posting]}</span>}
                <span className="lm-batch-status muted" data-testid="batch-status">{BATCH_STATUS_WORDS[job.status] ?? job.status}</span>
                <span className="lm-batch-score muted">{job.score === null ? "not scored" : `score ${job.score}`}</span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="lm-batch-actions">
        <button type="button" className="lm-primary" data-testid="batch-start" disabled={count === 0 || props.busy || !available.available} onClick={props.onStart}>
          Generate documents for {count} selected
        </button>
        {atCap && <p className="muted lm-hint">Up to {MAX_BATCH} at a time.</p>}
        {!available.available && <p className="muted lm-hint" data-testid="batch-unavailable">{available.reason}{available.hint ? ` ${available.hint}` : ""}</p>}
      </div>
      {props.error && <p role="alert" data-testid="batch-error">{props.error}</p>}
      {props.results && <ResultList jobs={jobs} results={props.results.filter((result) => !isAccepted(result))} role="alert" testId="batch-refused" />}
      {props.results && <ResultList jobs={jobs} results={props.results.filter(isAccepted)} role="status" testId="batch-results" />}
    </Block>
  );
}

/** The route answers `{ results: [{ job, state, error? }] }`; anything off that shape is not shown. */
function parseResults(value: unknown): BatchResult[] | null {
  if (!Array.isArray(value)) return null;
  const rows: BatchResult[] = [];
  for (const row of value) {
    if (typeof row !== "object" || row === null) return null;
    const { job, state, error } = row as Record<string, unknown>;
    if (typeof job !== "string" || typeof state !== "string") return null;
    rows.push({ job, state, ...(typeof error === "string" ? { error } : {}) });
  }
  return rows;
}

export function TailorBatchPicker(props: { csrf: string; jobs: BatchJob[]; budgetUsd: number; availability: Availability; info?: Explainer }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<BatchResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toggle(id: string): void {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else if (next.size < MAX_BATCH) next.add(id);
    setSelected(next);
  }

  async function start(): Promise<void> {
    const chosen = props.jobs.filter((job) => selected.has(job.id));
    if (chosen.length === 0 || busy) return;
    if (!window.confirm(batchConfirmText(chosen, props.budgetUsd))) return;
    setBusy(true);
    setError(null);
    setResults(null);
    const res = await postJson("/api/run/queue", props.csrf, { jobs: chosen.map((job) => job.id) }).catch(() => null);
    setBusy(false);
    if (res === null) return setError(BATCH_FAILED);
    if (res.status !== 202) return setError(failureLines(res.body)[0]);
    const answers = parseResults(res.body.results);
    if (answers === null) return setError(BATCH_FAILED);
    setResults(answers);
    setSelected(new Set());
    noteRunStarted(); // the run panel reads at once and shows each run
  }

  return (
    <TailorBatchView
      jobs={props.jobs} selected={selected} busy={busy} available={props.availability} results={results} error={error} info={props.info}
      onToggle={toggle} onStart={() => void start()}
    />
  );
}
