import type { ReactNode } from "react";
import type { CheckStatus } from "@local/lib/doctor";

/** How a check reads on the Doctor and Help pages. No "use client": the Help page renders on the server and the Doctor page in the browser. */
export const STATUS_WORD: Readonly<Record<CheckStatus, string>> = { ok: "OK", warning: "Warning", failing: "Failing", "not-checked": "Not checked" };
/** The chip tones the manager already has: ok is the calm one, warning is amber, failing is red, not checked is grey. */
export const STATUS_TONE: Readonly<Record<CheckStatus, string>> = { ok: "none", warning: "due", failing: "overdue", "not-checked": "status" };

/** `2026-10-26 14:03 UTC` from an ISO time, the same on the server and in the browser (no locale, no zone of this machine). */
export function whenText(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? "unknown time" : `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** A hint with `like this` pieces shown as code; everything else is plain text. */
export function hintText(hint: string): ReactNode[] {
  return hint.split(/`([^`]+)`/).map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part));
}
