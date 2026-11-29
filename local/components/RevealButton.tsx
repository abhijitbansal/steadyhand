"use client";

import { useState } from "react";
import { postJson, type Post } from "@local/lib/find-client";

const GENERIC_FAILURE = "That did not go through.";

/** Ask the manager to reveal one job file in Finder. Null on success, else the server's error text (a fixed sentence, never a path). */
export async function revealFile(post: Post, csrf: string, job: string, name: string): Promise<string | null> {
  try {
    const res = await post("/api/reveal", csrf, { job, name });
    if (res.status === 200 && res.body.ok === true) return null;
    return typeof res.body.error === "string" && res.body.error !== "" ? res.body.error : GENERIC_FAILURE;
  } catch {
    return GENERIC_FAILURE;
  }
}

export interface RevealViewProps {
  busy: boolean;
  error: string | null;
  onReveal: () => void;
}

/** Presentation only, so a test can render each state. */
export function RevealView({ busy, error, onReveal }: RevealViewProps) {
  return (
    <span className="lm-reveal">
      <button type="button" data-testid="reveal-file" disabled={busy} onClick={onReveal}>Show in Finder</button>
      {error && <span className="muted lm-hint" role="alert" data-testid="reveal-error"> {error}</span>}
    </span>
  );
}

/** Show in Finder for one approved file of a job (the manager runs `open -R`; macOS only). */
export function RevealButton({ csrf, jobId, name }: { csrf: string; jobId: string; name: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reveal() {
    setBusy(true);
    setError(await revealFile(postJson, csrf, jobId, name));
    setBusy(false);
  }

  return <RevealView busy={busy} error={error} onReveal={() => void reveal()} />;
}
