"use client";

import Link from "next/link";
import { useState } from "react";

export interface RecheckJob { id: string; company: string; title: string }
export interface ValidateResult {
  ok: boolean;
  validated?: boolean;
  valid?: boolean;
  problems?: string[];
  problem_count?: number;
  run_active?: boolean;
  warnings?: string[];
  checked?: number;
  gone?: RecheckJob[];
  outside_filters?: RecheckJob[];
  not_checked?: number;
  unknown?: number;
  recheck_failed?: boolean;
  error?: string;
}

function Jobs({ title, jobs }: { title: string; jobs: readonly RecheckJob[] }) {
  if (jobs.length === 0) return null;
  return (
    <>
      <p><strong>{title} ({jobs.length})</strong></p>
      <ul>{jobs.map((job) => <li key={job.id}><Link href={`/jobs/${encodeURIComponent(job.id)}`}>{job.company}</Link> {job.title}</li>)}</ul>
    </>
  );
}

/** What a check found. Presentation only, so a test can render each state. */
export function ValidateResultView({ result }: { result: ValidateResult }) {
  if (!result.ok) return <p role="alert" data-tone="error">{result.error ?? "The check did not run."}</p>;
  const problems = result.problems ?? [];
  const warnings = result.warnings ?? [];
  const count = result.problem_count ?? problems.length;
  return (
    <div role="status" data-testid="validate-result">
      {result.validated === false
        ? <p data-tone="error">jf validate could not run, so the tracker was not checked. Run `uv run jf validate`.</p>
        : <p data-tone={count > 0 ? "warn" : "ok"}>{count > 0 ? `The tracker has ${count} problem(s).` : "The tracker is valid."}</p>}
      {result.run_active && <p className="muted lm-hint">A Claude run is going, so its own working files are left out of this check.</p>}
      {problems.length > 0 && <ul>{problems.map((line, index) => <li key={index}>{line}</li>)}</ul>}
      {warnings.length > 0 && (
        <details className="lm-more"><summary>{`Warnings (${warnings.length})`}</summary><ul>{warnings.map((line, index) => <li key={index}>{line}</li>)}</ul></details>
      )}
      {result.recheck_failed
        ? <p role="alert">The postings could not be checked.</p>
        : <p className="muted lm-hint">{result.checked ?? 0} open jobs checked. {result.not_checked ?? 0} not checked (LinkedIn or no address it may open; /jf-revalidate reads LinkedIn). {result.unknown ?? 0} could not be reached. A page that answers may still be closed.</p>}
      <Jobs title="Posting gone" jobs={result.gone ?? []} />
      <Jobs title="Outside your title and location filters" jobs={result.outside_filters ?? []} />
    </div>
  );
}

/** Validate the tracker and recheck open jobs from the page, with no terminal. Free: no Claude, and it changes nothing. */
export function ValidateButton({ csrf, job }: { csrf: string; job?: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ValidateResult | null>(null);

  async function run() {
    setBusy(true);
    const res = await fetch("/api/validate", { method: "POST", headers: { "content-type": "application/json", "x-jf-csrf": csrf }, body: JSON.stringify(job ? { job } : {}) }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as ValidateResult | null;
    setResult(body ?? { ok: false });
    setBusy(false);
  }

  return (
    <section className="lm-validate" aria-label="Check the tracker">
      <button type="button" data-testid="validate-run" disabled={busy} onClick={() => void run()}>{busy ? "Checking..." : job ? "Validate and recheck this job" : "Validate and recheck jobs"}</button>
      {result && <ValidateResultView result={result} />}
    </section>
  );
}
