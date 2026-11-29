"use client";

import { useState } from "react";
import { PairButton } from "@local/components/PairButton";
import { MASK, copyText, type CopyStatus } from "@local/lib/pair-card";

export interface PairCardViewProps {
  server: string;
  /** null when the pairing token file does not exist yet. */
  token: string | null;
  /** The extension's id: with it (and a token) the card offers the one-click Pair button. */
  extensionId?: string;
  revealed: boolean;
  copyStatus: CopyStatus;
  onToggle: () => void;
  onCopy: () => void;
}

const COPY_TEXT: Record<CopyStatus, string> = { idle: "", copied: "Copied", failed: "Copy failed: press Show and copy it by hand." };

/** Presentation only, so a test can render each state. The token is hidden in the rendered page until `revealed`; the page payload carries it (the same session that can press Show). */
export function PairCardView({ server, token, extensionId, revealed, copyStatus, onToggle, onCopy }: PairCardViewProps) {
  return (
    <section className="lm-pair" aria-labelledby="pair-heading" data-testid="pair-card">
      <h2 id="pair-heading">Pair the extension</h2>
      <p className="muted">In the extension panel, open Connection and enter these two values.</p>
      <dl className="lm-facts">
        <div><dt>Server URL</dt><dd><code data-testid="pair-server">{server}</code></dd></div>
        <div>
          <dt>Pairing token</dt>
          <dd>
            {token === null ? (
              <span data-testid="pair-missing">
                No pairing token yet. Run <code>uv run jf local</code> once; it creates the token and prints it.
              </span>
            ) : (
              <>
                <code data-testid="pair-token-value">{revealed ? token : MASK}</code>
                <span className="lm-buttons">
                  <button type="button" onClick={onToggle} aria-pressed={revealed}>{revealed ? "Hide" : "Show"}</button>
                  <button type="button" onClick={onCopy}>Copy</button>
                </span>
              </>
            )}
          </dd>
        </div>
      </dl>
      {token !== null && extensionId !== undefined && <PairButton base={server} token={token} extensionId={extensionId} />}
      <p aria-live="polite" className="muted" data-testid="pair-copy-status">{COPY_TEXT[copyStatus]}</p>
    </section>
  );
}

export function PairCard({ server, token, extensionId }: { server: string; token: string | null; extensionId?: string }) {
  const [revealed, setRevealed] = useState(false);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>("idle");
  const onCopy = async () => {
    if (token === null) return;
    setCopyStatus(await copyText(typeof navigator === "undefined" ? undefined : navigator.clipboard, token));
  };
  return <PairCardView server={server} token={token} extensionId={extensionId} revealed={revealed} copyStatus={copyStatus} onToggle={() => setRevealed((v) => !v)} onCopy={onCopy} />;
}
