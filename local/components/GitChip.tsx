"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { chipIsAlert, chipText, parseGitCounts, type GitCounts } from "@local/lib/git-status";

export const GIT_POLL_MS = 30_000;
/** The Commit page fires this on `window` after it writes, so the chip does not wait for its next poll. */
export const GIT_CHANGED_EVENT = "jf-git-changed";
/** What the placeholder is sized by: the widest the chip usually gets, so the header does not move when the first read lands. */
const PLACEHOLDER = chipText({ branch: null, ahead: 0, behind: 0, changed: 0 });

/** `undefined` is "not read yet" (a hidden placeholder keeps the room); `null` is "no git status here" (nothing at all). */
export type ChipState = GitCounts | null | undefined;

/** Presentation only, so a test can render each state. */
export function GitChipView({ counts }: { counts: ChipState }) {
  if (counts === null) return null;
  if (counts === undefined) return <span className="lm-git lm-git-pending" data-testid="git-chip-pending" aria-hidden="true">{PLACEHOLDER}</span>;
  return (
    <Link
      className="lm-git"
      href="/commit"
      prefetch={false}
      data-testid="git-chip"
      data-tone={chipIsAlert(counts) ? "alert" : undefined}
      title="Uncommitted files, commits not pushed, and commits you are behind. Opens Commit and push."
    >
      {chipText(counts)}
    </Link>
  );
}

/** Counts only: this route carries no file name, so the header never holds one. */
async function readCounts(): Promise<GitCounts | null> {
  try {
    const res = await fetch("/api/git/counts");
    if (!res.ok) return null;
    const body = (await res.json()) as { counts?: unknown };
    return parseGitCounts(body.counts);
  } catch {
    return null; // not a git workspace, or the server is away: no chip
  }
}

export function GitChip() {
  const [counts, setCounts] = useState<ChipState>(undefined);
  useEffect(() => {
    let live = true;
    const refresh = () => void readCounts().then((next) => live && setCounts(next));
    refresh();
    const timer = setInterval(refresh, GIT_POLL_MS);
    window.addEventListener(GIT_CHANGED_EVENT, refresh);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener(GIT_CHANGED_EVENT, refresh);
    };
  }, []);
  return <GitChipView counts={counts} />;
}
