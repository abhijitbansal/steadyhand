"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { GIT_CHANGED_EVENT } from "@local/components/GitChip";
import { MAX_COMMIT_PATHS, UNTICKED_BY_DEFAULT, branchRefusal, defaultCommitMessage, isFindScratch, isWriteTemp, parseGitStatus, type GitFile, type GitStatus } from "@local/lib/git-status";

const NOT_HERE = "not committed from here";
const NOTHING_TICKED = "Tick at least one file to commit.";
const FAILED = "That did not go through.";
const MESSAGE_MAX = 120;
const TOO_MANY = `at most ${MAX_COMMIT_PATHS} files at a time`;

/**
 * The files ticked to begin with: those on the allowlist, except the answer bank and its rendering and a find run's scratch files (tick those
 * by hand; the scratch ones hold web or mail text). Everything else is listed and left alone.
 */
export const initialTicks = (files: readonly GitFile[]): string[] =>
  files.filter((file) => file.allowed && !UNTICKED_BY_DEFAULT.includes(file.path) && !isFindScratch(file.path) && !isWriteTemp(file.path)).map((file) => file.path);

/** The paths to send, in the page's order: ticked and allowed only (a stale or forged tick cannot add a path the list does not hold). */
export const tickedPaths = (files: readonly GitFile[], ticked: readonly string[]): string[] =>
  files.filter((file) => file.allowed && ticked.includes(file.path)).map((file) => file.path);

export const toggled = (ticked: readonly string[], path: string): string[] => (ticked.includes(path) ? ticked.filter((p) => p !== path) : [...ticked, path]);

export interface CommitResult {
  tone: "ok" | "error";
  lines: string[];
}

export interface CommitViewProps {
  status: GitStatus | null;
  error: string | null;
  ticked: readonly string[];
  message: string;
  busy: boolean;
  result: CommitResult | null;
  onToggle: (path: string) => void;
  onMessage: (message: string) => void;
  onSubmit: () => void;
  onPush: () => void;
}

function FileRow({ file, checked, locked, onToggle }: { file: GitFile; checked: boolean; locked: boolean; onToggle: () => void }) {
  return (
    <li>
      <label className="lm-commit-file">
        <input type="checkbox" checked={file.allowed && checked} disabled={!file.allowed || locked} onChange={onToggle} data-testid="commit-file" />
        <code className="lm-wrap">{file.path}</code>
        <span className="muted">{file.state}</span>
        {!file.allowed && <span className="muted lm-hint" data-testid="commit-not-here">{NOT_HERE}</span>}
      </label>
    </li>
  );
}

function Result({ result }: { result: CommitResult | null }) {
  if (result === null) return <div data-testid="commit-result" />;
  return (
    <div role={result.tone === "error" ? "alert" : "status"} data-tone={result.tone} data-testid="commit-result">
      {result.lines.map((line, index) => <p key={index}>{line}</p>)}
    </div>
  );
}

/** Presentation only, so a test can render each state. */
export function CommitView(props: CommitViewProps) {
  const { status } = props;
  if (status === null) {
    return (
      <section className="lm-commit" aria-label="Commit and push">
        <p role="alert" data-tone="error" data-testid="commit-unavailable">{props.error ?? "Git status is not available for this workspace."}</p>
      </section>
    );
  }
  const refusal = branchRefusal(status);
  const count = tickedPaths(status.changed, props.ticked).length;
  // Commits already made and not on origin, and nothing ticked: pushing is all there is to do.
  const showPush = status.ahead > 0 && count === 0 && refusal === null;
  return (
    <section className="lm-commit" aria-label="Commit and push" data-testid="commit-panel">
      <p className="lm-hint" data-testid="commit-branch">
        Branch <code>{status.branch ?? "(detached HEAD)"}</code>
        {status.upstream ? <> tracking <code>{status.upstream}</code>: {status.ahead} to push, {status.behind} behind.</> : <>, no upstream yet: the first push sets it.</>}
      </p>
      {refusal && <p role="alert" data-tone="error" data-testid="commit-refusal">{refusal}</p>}
      {status.changed.length === 0 ? (
        <p className="empty" data-testid="commit-empty">Nothing has changed since the last commit.</p>
      ) : (
        <ul className="lm-commit-files" data-testid="commit-files">
          {status.changed.map((file) => (
            <FileRow key={file.path} file={file} checked={props.ticked.includes(file.path)} locked={refusal !== null} onToggle={() => props.onToggle(file.path)} />
          ))}
        </ul>
      )}
      <form
        className="lm-commit-form"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSubmit();
        }}
      >
        <label className="lm-field">
          <span>Commit message</span>
          <input type="text" name="message" value={props.message} maxLength={MESSAGE_MAX} onChange={(event) => props.onMessage(event.target.value)} data-testid="commit-message" />
        </label>
        <p className="lm-hint">Only the ticked files are committed, then the branch is pushed to origin. Nothing is merged and no pull request is opened.</p>
        {count > MAX_COMMIT_PATHS && <p role="alert" data-tone="error" data-testid="commit-too-many">{TOO_MANY}: untick some, commit, then come back for the rest.</p>}
        <div className="lm-buttons">
          <button type="submit" data-testid="commit-submit" disabled={props.busy || refusal !== null || count > MAX_COMMIT_PATHS}>
            {props.busy ? "Working…" : `Commit and push${count > 0 ? ` (${count} ${count === 1 ? "file" : "files"})` : ""}`}
          </button>
          {showPush && (
            <button type="button" data-testid="commit-push-only" disabled={props.busy} onClick={props.onPush}>
              {`Push ${status.ahead} ${status.ahead === 1 ? "commit" : "commits"}`}
            </button>
          )}
        </div>
      </form>
      <Result result={props.result} />
    </section>
  );
}

export interface CommitPanelProps {
  csrf: string;
  today: string;
  initial: GitStatus | null;
  initialError: string | null;
}

async function postCommit(csrf: string, body: unknown): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const res = await fetch("/api/git/commit", { method: "POST", headers: { "content-type": "application/json", "x-jf-csrf": csrf }, body: JSON.stringify(body) });
  return { ok: res.ok, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function freshStatus(): Promise<GitStatus | null> {
  try {
    const res = await fetch("/api/git/status");
    const body = (await res.json()) as { status?: unknown };
    return res.ok ? parseGitStatus(JSON.stringify(body.status ?? null)) : null;
  } catch {
    return null;
  }
}

const linesOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((line): line is string => typeof line === "string") : []);

export function CommitPanel(props: CommitPanelProps) {
  const router = useRouter();
  const [status, setStatus] = useState<GitStatus | null>(props.initial);
  // On a trunk nothing is ticked: Commit refuses there, so a tick would only invite a click that cannot work.
  const [ticked, setTicked] = useState<string[]>(() => (props.initial === null || branchRefusal(props.initial) !== null ? [] : initialTicks(props.initial.changed)));
  const [message, setMessage] = useState(() => defaultCommitMessage(props.today));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CommitResult | null>(null);

  /** One request: commit the ticked `paths` and push, or push alone when `paths` is empty. Then re-read the status and tell the chip. */
  async function send(paths: string[]) {
    setBusy(true);
    setResult(null);
    try {
      const res = await postCommit(props.csrf, paths.length === 0 ? { paths, push: true } : { paths, message, push: true });
      const lines = linesOf(res.body.lines);
      if (res.ok) setResult({ tone: "ok", lines });
      else setResult({ tone: "error", lines: [...(typeof res.body.sha === "string" ? lines : []), typeof res.body.error === "string" ? res.body.error : FAILED] });
    } catch {
      setResult({ tone: "error", lines: [FAILED] });
    } finally {
      setBusy(false);
    }
    const next = await freshStatus();
    if (next !== null) {
      setStatus(next);
      setTicked((now) => now.filter((path) => next.changed.some((file) => file.path === path)));
    }
    window.dispatchEvent(new Event(GIT_CHANGED_EVENT));
    router.refresh();
  }

  function submit() {
    const paths = tickedPaths(status?.changed ?? [], ticked);
    if (paths.length === 0) return setResult({ tone: "error", lines: [NOTHING_TICKED] });
    if (paths.length > MAX_COMMIT_PATHS) return setResult({ tone: "error", lines: [TOO_MANY] });
    return void send(paths);
  }

  function push() {
    if (status === null || status.ahead === 0 || tickedPaths(status.changed, ticked).length > 0 || branchRefusal(status) !== null) return;
    void send([]);
  }

  return (
    <CommitView
      status={status}
      error={props.initialError}
      ticked={ticked}
      message={message}
      busy={busy}
      result={result}
      onToggle={(path) => setTicked((now) => toggled(now, path))}
      onMessage={setMessage}
      onSubmit={submit}
      onPush={push}
    />
  );
}
