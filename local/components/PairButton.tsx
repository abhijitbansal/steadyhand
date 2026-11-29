"use client";

import { useState } from "react";

/** The slice of the page's `chrome` the pairing message needs. */
export interface PairChrome {
  runtime?: {
    sendMessage?: (extensionId: string, message: unknown, callback: (reply?: unknown) => void) => void;
    lastError?: { message?: string };
  };
}

export type PairStatus = "idle" | "sent" | "refused" | "failed" | "no-answer" | "no-chrome";

/** The extension's replies that mean it does not trust this page (pair-message.js pairProblem); any other refusal is a plain failure. */
const PAGE_REFUSALS = new Set(["bad-origin", "bad-page"]);

const statusText = (status: Exclude<PairStatus, "idle">, base: string): string => {
  switch (status) {
    case "sent": return "Sent. Open the extension panel and confirm the pairing.";
    case "refused": return `The extension refused this page. Open it from the manager's own address (${base}/pair).`;
    case "failed": return "The extension could not take the pairing. Try again.";
    case "no-answer": return "The extension did not answer. Is it installed and enabled?";
    case "no-chrome": return `Open this page in Chrome with the extension installed at ${base}/pair, or paste the values by hand.`;
  }
};

/**
 * Sends { type: "pair", base, token } to the extension and nothing else. The token goes into the message only; the
 * extension asks in its panel before it saves anything, and its reply never carries the token back.
 */
export function sendPairMessage(chrome: PairChrome | undefined, extensionId: string, base: string, token: string): Promise<Exclude<PairStatus, "idle">> {
  const send = chrome?.runtime?.sendMessage;
  if (typeof send !== "function") return Promise.resolve("no-chrome");
  return new Promise((resolve) => {
    try {
      send.call(chrome!.runtime, extensionId, { type: "pair", base, token }, (reply) => {
        void chrome!.runtime!.lastError; // read it so Chrome does not log an unchecked error when nothing is listening
        const answer = typeof reply === "object" && reply !== null ? (reply as { ok?: unknown; reason?: unknown }) : {};
        if (answer.ok === true) resolve("sent");
        // too-fast: this page's earlier request is still waiting in the panel, so it was sent
        else if (answer.ok === false && answer.reason === "too-fast") resolve("sent");
        else if (answer.ok === false) resolve(typeof answer.reason === "string" && PAGE_REFUSALS.has(answer.reason) ? "refused" : "failed");
        else resolve("no-answer");
      });
    } catch {
      resolve("no-answer");
    }
  });
}

export interface PairButtonViewProps {
  status: PairStatus;
  /** The manager's own address: named in the refusal text. */
  base: string;
  busy: boolean;
  onPair: () => void;
}

/** Presentation only, so a test can render each state. It holds no token: the click handler closes over it. */
export function PairButtonView({ status, base, busy, onPair }: PairButtonViewProps) {
  return (
    <div className="lm-pair-send">
      <button type="button" data-testid="pair-button" disabled={busy} onClick={onPair}>Pair the extension</button>
      <p aria-live="polite" className="muted" data-testid="pair-send-status">{status === "idle" ? "" : statusText(status, base)}</p>
    </div>
  );
}

export interface PairButtonProps {
  base: string;
  /** Rendered nowhere: it only rides the message. Keep this component inside PairCard's subtree. */
  token: string;
  extensionId: string;
}

export function PairButton({ base, token, extensionId }: PairButtonProps) {
  const [status, setStatus] = useState<PairStatus>("idle");
  const [busy, setBusy] = useState(false);
  const onPair = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setStatus(await sendPairMessage((globalThis as { chrome?: PairChrome }).chrome, extensionId, base, token));
    } finally {
      setBusy(false);
    }
  };
  return <PairButtonView status={status} base={base} busy={busy} onPair={onPair} />;
}
