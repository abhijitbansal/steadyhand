"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";
import { FAILED, outcomeFor, type Outcome } from "@local/lib/outcome";

export type Send = (payload: Record<string, unknown>) => Promise<boolean>;

interface ScopeValue {
  pending: boolean;
  outcome: Outcome | null;
  send: Send;
}

/** Posts one action to /api/action (or `url`) with the csrf value; shared by the forms here and the Apply button's URL field. */
export function useAction(csrf: string, url = "/api/action"): ScopeValue {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  async function send(payload: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-jf-csrf": csrf },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as Parameters<typeof outcomeFor>[1];
      setOutcome(outcomeFor(res.status, body));
      if (res.ok) router.refresh();
      return res.ok;
    } catch {
      setOutcome({ tone: "error", text: [FAILED] });
      return false;
    } finally {
      setPending(false);
    }
  }
  return { pending, outcome, send };
}

const ScopeContext = createContext<ScopeValue | null>(null);

/** One shared action state for every form inside it, so a page can lay the forms out in separate sections and still show one result. */
export function ActionScope({ csrf, children }: { csrf: string; children: ReactNode }) {
  const value = useAction(csrf);
  return (
    <ScopeContext.Provider value={value}>
      <div className="lm-scope" data-pending={value.pending}>{children}</div>
    </ScopeContext.Provider>
  );
}

export function useScope(): ScopeValue {
  const value = useContext(ScopeContext);
  if (value === null) throw new Error("This form must sit inside an ActionScope");
  return value;
}

/** The result of the last action. Sticks to the bottom of the viewport while the scope is on screen. */
export function ActionOutcome() {
  return <ActionOutcomeView outcome={useScope().outcome} />;
}

/** Presentation only, so a test can render each tone. */
/** `inline` is the result under one row (Dismiss, Undo): it sits in the row instead of sticking to the viewport. */
export function ActionOutcomeView({ outcome, inline = false }: { outcome: Outcome | null; inline?: boolean }) {
  const body = outcome && (
    <div data-tone={outcome.tone} data-testid={outcome.tone === "warn" ? "validate-warning" : undefined}>
      {outcome.text.map((line, i) => <p key={i}>{line}</p>)}
    </div>
  );
  // Two live regions that are always on the page, each one announcing its own text once: a saved result politely, a
  // problem at once. (A role="alert" inside an aria-live="polite" box is announced twice.)
  return (
    <div className={inline ? "lm-outcome lm-outcome-row" : "lm-outcome"} data-testid="action-outcome">
      <div role="status">{outcome?.tone === "ok" ? body : null}</div>
      <div role="alert">{outcome && outcome.tone !== "ok" ? body : null}</div>
    </div>
  );
}
