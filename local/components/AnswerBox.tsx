"use client";

import { useEffect, useState, type FormEvent } from "react";
import { failureLines, postJson } from "@local/lib/find-client";
import type { AnswerRule, AnswerStatus } from "@local/lib/answers";

/** The statuses a job may be in to take an answer draft. Repeats `ANSWER_JOB_STATUSES` in lib/answers.ts, which is not loaded here (it starts runs); a drift test compares them. */
export const ANSWER_BOX_JOB_STATUSES: readonly string[] = ["pursue", "tailored", "applied", "screen", "interview"];

/** One plain sentence per rule a finding may name. The rule's own name is never shown. */
export const ANSWER_RULE_TEXT: Readonly<Record<AnswerRule, string>> = {
  "claims-missing": "The draft has no list of the facts it rests on.",
  "claims-invalid": "The list of facts behind the draft is not in the expected form.",
  "source-not-verbatim": "A fact is not quoted word for word from your fact sheet.",
  "source-too-short": "A quoted fact is too short to check.",
  "number-not-in-source": "A number in the answer is not in the fact it cites.",
  "too-long": "The answer is longer than the length you asked for.",
  empty: "The answer is empty.",
  money: "The answer holds an amount of money that is not in your fact sheet.",
  "comp-term": "The answer touches pay.",
  "grievance-term": "The answer reads like a complaint about an employer.",
  "confidential-term": "The answer names something confidential.",
  pronoun: "The answer uses he, she or a similar word for you; write in the first person.",
};

const TRY_AGAIN = "Ask again, or write the answer yourself.";
/** Why a draft failed, in our own words (the runner's error words, never a line of the run). */
export const ANSWER_ERROR_TEXT: Readonly<Record<string, string>> = {
  timeout: `Claude took too long and was stopped. ${TRY_AGAIN}`,
  budget: `Claude reached its spending limit for this draft and was stopped. ${TRY_AGAIN}`,
  "claude-error": `Claude stopped with an error. ${TRY_AGAIN}`,
  "reported-failure": `Claude could not write an answer it could vouch for. ${TRY_AGAIN}`,
  "no-result": `Claude finished without leaving a draft. ${TRY_AGAIN}`,
  "could-not-start": `Claude could not be started. ${TRY_AGAIN}`,
};

export const QUESTION_MAX = 1000;
export const LENGTH_MIN = 100;
export const LENGTH_MAX = 2000;
const DEFAULT_LENGTH = "600";
/** How often a waiting or running draft is asked after. */
export const POLL_MS = 3_000;
const DID_NOT_GO_THROUGH = "That did not go through.";
const COPY_FAILED = "Could not copy. Select the text and copy it by hand.";

const lengthOk = (length: string): boolean => /^\d{3,4}$/.test(length) && Number(length) >= LENGTH_MIN && Number(length) <= LENGTH_MAX;
const inProgress = (answer: AnswerStatus | null): boolean => answer !== null && (answer.state === "queued" || answer.state === "running");
const draftText = (answer: AnswerStatus): string => (answer.state === "ready" || answer.state === "needs-edits" ? answer.text ?? "" : "");

export interface AnswerBoxViewProps {
  jobId: string;
  question: string;
  length: string;
  answer: AnswerStatus | null;
  /** The draft as it stands in the box (the applicant may have edited it). */
  text: string;
  /** True once the text was edited and has not been checked again. */
  dirty: boolean;
  busy: boolean;
  error: string | null;
  copied: boolean;
  onQuestion: (value: string) => void;
  onLength: (value: string) => void;
  onDraft: () => void;
  onText: (value: string) => void;
  onCheck: () => void;
  onCopy: () => void;
}

function Status({ answer }: { answer: AnswerStatus }) {
  switch (answer.state) {
    case "queued": return <p className="muted lm-hint" role="status">Waiting for a free place. It starts by itself.</p>;
    case "running": return <p className="muted lm-hint" role="status">Claude is drafting the answer.</p>;
    case "held": return <p className="lm-hint" role="status">The draft was held because it touched a withheld value.</p>;
    case "cancelled": return <p className="muted lm-hint" role="status">The draft was cancelled.</p>;
    case "failed": return <p className="lm-hint lm-hint-error" role="status">{ANSWER_ERROR_TEXT[answer.error ?? ""] ?? `The draft did not finish. ${TRY_AGAIN}`}</p>;
    default: return null;
  }
}

const claimWords = (claims: readonly number[]): string => (claims.length === 0 ? "" : ` (${claims.length === 1 ? "claim" : "claims"} ${claims.map((i) => i + 1).join(", ")})`);

/** Presentation only, so a test can render each state: the question and length, the status of the draft, then the draft in an editable box with its findings. */
export function AnswerBoxView(p: AnswerBoxViewProps) {
  const { answer } = p;
  const reading = answer !== null && (answer.state === "ready" || answer.state === "needs-edits");
  const canDraft = !p.busy && !inProgress(answer) && p.question.trim() !== "" && lengthOk(p.length);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    p.onDraft();
  };
  return (
    <details className="lm-change" data-testid="answer-box" open={answer !== null}>
      <summary>Answer a question</summary>
      <form onSubmit={submit} aria-label="Answer a question">
        <label htmlFor={`answer-question-${p.jobId}`}>Question</label>
        <textarea
          id={`answer-question-${p.jobId}`} name="question" rows={4} maxLength={QUESTION_MAX} required value={p.question} data-testid="answer-question"
          onChange={(e) => p.onQuestion(e.target.value)}
        />
        <p className="lm-hint">{`${p.question.length}/${QUESTION_MAX}. Paste the question as the form asks it. Claude drafts from your fact sheet and this posting, and you read the draft before you use it.`}</p>
        <label htmlFor={`answer-length-${p.jobId}`}>Length (characters)</label>
        <input
          id={`answer-length-${p.jobId}`} name="length" type="number" min={LENGTH_MIN} max={LENGTH_MAX} value={p.length} data-testid="answer-length"
          onChange={(e) => p.onLength(e.target.value)}
        />
        <button type="submit" className="lm-primary" disabled={!canDraft}>Draft answer</button>
      </form>
      {p.error !== null && <p className="lm-hint lm-hint-error" role="alert">{p.error}</p>}
      {answer !== null && <Status answer={answer} />}
      {answer !== null && reading && (
        <div>
          <label htmlFor={`answer-text-${p.jobId}`}>Draft</label>
          <textarea
            id={`answer-text-${p.jobId}`} name="draft" rows={8} value={p.text} data-testid="answer-text"
            onChange={(e) => p.onText(e.target.value)}
          />
          <p className="lm-hint">{`${p.text.length}/${answer.max_chars}`}</p>
          {answer.findings.length > 0 && (
            <ul className="lm-list">
              {answer.findings.map((finding) => <li key={finding.rule}>{`${ANSWER_RULE_TEXT[finding.rule]}${claimWords(finding.claims)}`}</li>)}
            </ul>
          )}
          <button type="button" disabled={p.busy || !p.dirty || p.text.trim() === ""} onClick={p.onCheck}>Check again</button>
          <button type="button" disabled={p.busy || p.dirty || answer.state !== "ready"} onClick={p.onCopy}>Copy</button>
          {p.copied && <span className="muted lm-hint" role="status"> Copied.</span>}
          <p className="lm-hint">{`Saved as answers/draft-${answer.n}.md in this job's folder.`}</p>
        </div>
      )}
    </details>
  );
}

/** The box with its state: the question, the length, the draft, and the poll while the draft waits or runs. */
export function AnswerBoxLive({ csrf, jobId }: { csrf: string; jobId: string }) {
  const [question, setQuestion] = useState("");
  const [length, setLength] = useState(DEFAULT_LENGTH);
  const [answer, setAnswer] = useState<AnswerStatus | null>(null);
  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  /** A new answer from the server: the box shows its draft (an edit is over: what is shown is what was checked). */
  const take = (next: AnswerStatus): void => {
    setAnswer(next);
    setText(draftText(next));
    setDirty(false);
  };

  // Ask after a waiting or running draft every 3 seconds, and stop when it is anything else (or the box goes away).
  const polling = inProgress(answer);
  const n = answer?.n ?? 0;
  useEffect(() => {
    if (!polling) return undefined;
    let stopped = false;
    let asking = false;
    const timer = setInterval(async () => {
      if (asking) return;
      asking = true;
      try {
        const res = await postJson("/api/answer/status", csrf, { job: jobId, n });
        if (stopped) return;
        if (res.status === 200 && typeof res.body.answer === "object" && res.body.answer !== null) {
          setError(null);
          take(res.body.answer as AnswerStatus);
        } else setError(failureLines(res.body)[0]);
      } catch {
        if (!stopped) setError(DID_NOT_GO_THROUGH);
      } finally {
        asking = false;
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // `take` only sets state; the poll is keyed by the answer it is for
  }, [polling, n, csrf, jobId]);

  async function draft(): Promise<void> {
    if (busy || inProgress(answer) || question.trim() === "" || !lengthOk(length)) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const res = await postJson("/api/answer", csrf, { job: jobId, question: question.trim(), max_chars: Number(length) });
      if (res.status === 202 && typeof res.body.answer === "object" && res.body.answer !== null) take(res.body.answer as AnswerStatus);
      else setError(failureLines(res.body)[0]);
    } catch {
      setError(DID_NOT_GO_THROUGH);
    } finally {
      setBusy(false);
    }
  }

  async function check(): Promise<void> {
    if (answer === null || busy || !dirty || text.trim() === "") return;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const res = await postJson("/api/answer/check", csrf, { job: jobId, n: answer.n, text });
      if (res.status === 200 && typeof res.body.answer === "object" && res.body.answer !== null) take(res.body.answer as AnswerStatus);
      else setError(failureLines(res.body)[0]); // what was typed stays, still unchecked
    } catch {
      setError(DID_NOT_GO_THROUGH);
    } finally {
      setBusy(false);
    }
  }

  async function copy(): Promise<void> {
    if (answer === null || answer.state !== "ready" || dirty || busy) return; // only a draft that has passed the check is copied
    try {
      await navigator.clipboard.writeText(text);
      setError(null);
      setCopied(true);
    } catch {
      setCopied(false);
      setError(COPY_FAILED);
    }
  }

  return (
    <AnswerBoxView
      jobId={jobId} question={question} length={length} answer={answer} text={text} dirty={dirty} busy={busy} error={error} copied={copied}
      onQuestion={setQuestion} onLength={setLength} onDraft={() => void draft()}
      onText={(value) => { setText(value); setDirty(true); setCopied(false); }}
      onCheck={() => void check()} onCopy={() => void copy()}
    />
  );
}

/**
 * "Answer a question" on a job's page (the manager's door to the same drafted answer the panel offers): paste a question, get a draft that is checked against your
 * fact sheet, edit it, check it again, copy it. Nothing here types into a page. Not shown for a job in a status that takes no answer.
 */
export function AnswerBox({ csrf, jobId, status }: { csrf: string; jobId: string; status: string }) {
  return ANSWER_BOX_JOB_STATUSES.includes(status) ? <AnswerBoxLive csrf={csrf} jobId={jobId} /> : null;
}
