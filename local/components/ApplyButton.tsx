"use client";

import { useState } from "react";
import { openApplication, type ChromeLike, type OpenResult } from "@local/lib/apply-open";

export interface ApplyViewProps {
  /** The application URL the page derived, or null when there is none. */
  url: string | null;
  urlHint: "linkedin-only" | "no-url" | null;
  /** Files the application record still lacks (even without a cover letter): shown as "Tailor first". */
  missing: string[];
  busy: boolean;
  result: OpenResult | null;
  onApply: () => void;
}

function UrlHint({ hint }: { hint: NonNullable<ApplyViewProps["urlHint"]> }) {
  return (
    <p className="muted lm-hint">
      {hint === "linkedin-only" ? "Only a LinkedIn link is on file, and Apply does not open LinkedIn postings." : "No application link is on file."}
    </p>
  );
}

/** Presentation only, so a test can render each state. */
export function ApplyView({ url, urlHint, missing, busy, result, onApply }: ApplyViewProps) {
  return (
    <section className="lm-apply" aria-label="Apply" data-testid="apply-section">
      <button type="button" className="lm-apply-button" data-testid="apply-button" disabled={url === null || busy} onClick={onApply}>
        {busy ? "Opening…" : "Apply"}
      </button>
      {url === null && urlHint !== null && <UrlHint hint={urlHint} />}
      {missing.length > 0 && (
        <div className="lm-apply-missing" role="note" data-testid="apply-missing">
          <p>Tailor first: the application record still lacks</p>
          <ul className="lm-list">{missing.map((name, i) => <li key={i}>{name}</li>)}</ul>
        </div>
      )}
      <div aria-live="polite" data-testid="apply-result" data-how={result?.how}>
        {result && <p role="status">{result.message}</p>}
      </div>
    </section>
  );
}

export interface ApplyButtonProps {
  jobId: string;
  url: string | null;
  urlHint: ApplyViewProps["urlHint"];
  missing: string[];
}

/** Opens the application. Saving or changing the link is the Application link form's job, so there is one field for the one URL. */
export function ApplyButton({ jobId, url, urlHint, missing }: ApplyButtonProps) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OpenResult | null>(null);
  const onApply = async () => {
    if (url === null || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const chrome = (globalThis as { chrome?: ChromeLike }).chrome;
      setResult(await openApplication({ jobId, url, chrome, openWindow: (...args) => window.open(...args) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ApplyView
      url={url} urlHint={urlHint} missing={missing} busy={busy} result={result} onApply={onApply}
    />
  );
}
