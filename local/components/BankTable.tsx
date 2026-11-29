"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { ActionOutcomeView, useAction } from "@local/components/action-scope";
import { FAILED, type Outcome } from "@local/lib/outcome";
import type { BankRow } from "@local/lib/types";

// Answer values are the most sensitive thing this page can touch. A revealed value lives in this component's state for its
// row only: it is never put in the URL, localStorage, a log or the server-rendered page, and Hide, a save, leaving the page
// and a bfcache restore all clear it. The compensation row has no Show, Edit or Remove at all.

const VALUE_URL = "/api/bank/value";
const ACTION_URL = "/api/bank/action";
const COMP_NOTE = "Edit it in profile/answer-bank.yaml.";
const COLUMNS = 6;
const DEFAULT_ADD_POLICY = "always-ask";

export const REMOVE_CONFIRM = (key: string): string => `Remove ${key} from the answer bank? The rendered answers file is updated too.`;

/** Rows whose key, question or any label contains the query (trimmed, any case). A value is not part of a row, so it cannot match. */
export function filterRows(rows: BankRow[], query: string): BankRow[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return rows;
  return rows.filter((row) => [row.key, row.question, ...row.labels].some((text) => text.toLowerCase().includes(needle)));
}

/** Plain label text, one per line: trimmed, blank lines dropped. The server turns each into a regex; a page never sends one. */
export const labelLines = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");

export type ShowResult = { ok: true; value: string | null } | { ok: false; error: string };

/** One key's answer on an explicit click: a POST body carries the key, the csrf header authorises it, and the URL holds nothing. */
export async function showValue(csrf: string, key: string, fetcher: typeof fetch = fetch): Promise<ShowResult> {
  try {
    const res = await fetcher(VALUE_URL, {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json", "x-jf-csrf": csrf },
      body: JSON.stringify({ key }),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: unknown; value?: unknown; error?: unknown };
    if (res.ok && body.ok === true && (body.value === null || typeof body.value === "string")) return { ok: true, value: body.value };
    return { ok: false, error: typeof body.error === "string" ? body.error : FAILED };
  } catch {
    return { ok: false, error: FAILED };
  }
}

/**
 * Tells a Show response whether it is still wanted. Hide, a save and pagehide invalidate (one key, or all); a newer Show for
 * the same key supersedes an older one. A response that is no longer current is dropped, so it can never re-reveal a value.
 */
export function createRevealGuard() {
  const latest = new Map<string, number>();
  let counter = 0;
  return {
    begin: (key: string): number => { counter += 1; latest.set(key, counter); return counter; },
    invalidate: (key?: string): void => { if (key === undefined) latest.clear(); else latest.delete(key); },
    isCurrent: (key: string, token: number): boolean => latest.get(key) === token,
  };
}
export type RevealGuard = ReturnType<typeof createRevealGuard>;

/**
 * The pagehide handler: drop every request still in flight, then clear the shown values in the same task. `flushSync`
 * renders now, so the DOM the browser keeps in a back-forward cache snapshot holds no value (a queued render would not run).
 */
export function pageHideHandler(guard: RevealGuard, clear: () => void): () => void {
  return () => {
    guard.invalidate();
    flushSync(clear);
  };
}

/** Runs Show for one key and hands the result to `apply` only if no Hide, save or pagehide came first. True when applied. */
export async function showInto(guard: RevealGuard, csrf: string, key: string, apply: (result: ShowResult) => void, fetcher: typeof fetch = fetch): Promise<boolean> {
  const token = guard.begin(key);
  const result = await showValue(csrf, key, fetcher);
  if (!guard.isCurrent(key, token)) return false;
  apply(result);
  return true;
}

type Send = (payload: Record<string, unknown>) => unknown;
const field = (form: HTMLFormElement, name: string): string => (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";

/** Submit handler of the Add form: key, question, optional value, policy and label texts one per line. */
export function addSubmit(send: Send) {
  return (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = field(form, "value");
    send({
      action: "add",
      key: field(form, "key").trim(),
      question: field(form, "question"),
      ...(value === "" ? {} : { value }),
      policy: field(form, "policy"),
      labelTexts: labelLines(field(form, "labelTexts")),
    });
  };
}

/**
 * Submit handler of the Edit form. `revealed` is what Show returned for this row (undefined: Show has not run, so the value
 * is neither read nor sent). The value is sent only when it was shown and changed; labels only when some were typed.
 */
export function editSubmit(key: string, revealed: string | null | undefined, send: Send) {
  return (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = field(form, "value");
    const labels = labelLines(field(form, "labelTexts"));
    send({
      action: "set",
      key,
      question: field(form, "question"),
      policy: field(form, "policy"),
      ...(revealed !== undefined && value !== (revealed ?? "") ? { value } : {}),
      ...(labels.length > 0 ? { labelTexts: labels } : {}),
    });
  };
}

export type Panel = { kind: "edit" | "remove"; key: string } | null;

export interface BankTableHandlers {
  query: (text: string) => void;
  show: (key: string) => void;
  hide: (key: string) => void;
  edit: (key: string) => void;
  closePanel: () => void;
  askRemove: (key: string) => void;
  confirmRemove: (key: string) => void;
  openAdd: () => void;
  closeAdd: () => void;
  submitAdd: (event: FormEvent<HTMLFormElement>) => void;
  submitEdit: (key: string, revealed: string | null | undefined) => (event: FormEvent<HTMLFormElement>) => void;
}

export interface BankTableViewProps {
  rows: BankRow[];
  policies: string[];
  query: string;
  /** key -> the value Show returned (null: none stored). A key that is absent has not been shown. */
  revealed: Record<string, string | null>;
  showErrors: Record<string, string>;
  loadingKey: string | null;
  panel: Panel;
  adding: boolean;
  pending: boolean;
  outcome: Outcome | null;
  on: BankTableHandlers;
}

function PolicySelect({ id, policies, current }: { id: string; policies: string[]; current: string }) {
  return (
    <select id={id} name="policy" defaultValue={current}>
      {policies.map((policy) => <option key={policy} value={policy}>{policy}</option>)}
    </select>
  );
}

function AddForm({ policies, pending, on }: { policies: string[]; pending: boolean; on: BankTableHandlers }) {
  return (
    <form className="lm-form lm-bank-form" aria-label="Add an answer" onSubmit={on.submitAdd}>
      <h2 className="lm-form-title">Add an answer</h2>
      <div className="lm-field">
        <label htmlFor="bank-add-key">Key</label>
        <input id="bank-add-key" name="key" type="text" autoFocus required pattern="[a-z0-9\-]{1,80}" maxLength={80} autoComplete="off" placeholder="pronouns" />
      </div>
      <div className="lm-field">
        <label htmlFor="bank-add-question">Question</label>
        <input id="bank-add-question" name="question" type="text" required maxLength={2000} autoComplete="off" />
      </div>
      <div className="lm-field">
        <label htmlFor="bank-add-value">Value (optional)</label>
        <input id="bank-add-value" name="value" type="text" maxLength={2000} autoComplete="off" />
      </div>
      <div className="lm-field">
        <label htmlFor="bank-add-policy">Policy</label>
        <PolicySelect id="bank-add-policy" policies={policies} current={DEFAULT_ADD_POLICY} />
      </div>
      <div className="lm-field">
        <label htmlFor="bank-add-labels">Label texts, one per line</label>
        <textarea id="bank-add-labels" name="labelTexts" required rows={3} autoComplete="off" />
      </div>
      <p className="lm-hint">Each label is plain text, matched whole and in any case against a form field&apos;s label. Up to 10 lines.</p>
      <div className="lm-buttons">
        <button type="submit" disabled={pending}>Add</button>
        <button type="button" onClick={on.closeAdd}>Cancel</button>
      </div>
    </form>
  );
}

function EditForm({ row, revealed, policies, pending, on }: { row: BankRow; revealed: string | null | undefined; policies: string[]; pending: boolean; on: BankTableHandlers }) {
  const id = `bank-edit-${row.key}`;
  const locked = revealed === undefined;
  return (
    <form className="lm-form lm-bank-form" aria-label={`Edit ${row.key}`} onSubmit={on.submitEdit(row.key, revealed)}>
      <h2 className="lm-form-title">Edit {row.key}</h2>
      <div className="lm-field">
        <label htmlFor={`${id}-question`}>Question</label>
        <input id={`${id}-question`} name="question" type="text" autoFocus required maxLength={2000} autoComplete="off" defaultValue={row.question} />
      </div>
      <div className="lm-field">
        <label htmlFor={`${id}-value`}>Value</label>
        {/* Remounted when Show runs or Hide is pressed, so a hidden value is gone from the field too. */}
        <input
          key={locked ? "locked" : "open"} id={`${id}-value`} name="value" type="text" maxLength={2000} autoComplete="off"
          disabled={locked} defaultValue={locked ? undefined : (revealed ?? "")}
          placeholder={locked ? "Press Show on this row to see or change it" : undefined}
        />
      </div>
      <div className="lm-field">
        <label htmlFor={`${id}-policy`}>Policy</label>
        <PolicySelect id={`${id}-policy`} policies={policies} current={row.policy} />
      </div>
      <div className="lm-field">
        <label htmlFor={`${id}-labels`}>Label texts, one per line</label>
        <textarea id={`${id}-labels`} name="labelTexts" rows={3} autoComplete="off" />
      </div>
      <p className="lm-hint">Leave the labels blank to keep the current ones. Typing some replaces all of them. Press Show on the row to edit the value.</p>
      <div className="lm-buttons">
        <button type="submit" disabled={pending}>Save</button>
        <button type="button" onClick={on.closePanel}>Cancel</button>
      </div>
    </form>
  );
}

function RemoveConfirm({ keyName, pending, on }: { keyName: string; pending: boolean; on: BankTableHandlers }) {
  return (
    <div className="lm-bank-remove" role="group" aria-label={`Remove ${keyName}`}>
      <p>{REMOVE_CONFIRM(keyName)}</p>
      <div className="lm-buttons">
        <button type="button" autoFocus disabled={pending} onClick={() => on.confirmRemove(keyName)}>Confirm remove</button>
        <button type="button" onClick={on.closePanel}>Cancel</button>
      </div>
    </div>
  );
}

function RowButtons({ row, shown, loading, on }: { row: BankRow; shown: boolean; loading: boolean; on: BankTableHandlers }) {
  // One button in one place: it keeps focus across Show and Hide, and while a request runs it stays focusable (aria-disabled).
  return (
    <span className="lm-buttons lm-bank-buttons">
      <button
        type="button" className="lm-quiet" aria-label={`${shown ? "Hide" : "Show"} ${row.key}`} aria-disabled={loading || undefined}
        onClick={() => { if (!loading) (shown ? on.hide : on.show)(row.key); }}
      >
        {shown ? "Hide" : "Show"}
      </button>
      <button type="button" className="lm-quiet" aria-label={`Edit ${row.key}`} onClick={() => on.edit(row.key)}>Edit</button>
      <button type="button" className="lm-quiet" aria-label={`Remove ${row.key}`} onClick={() => on.askRemove(row.key)}>Remove</button>
    </span>
  );
}

function BankRowView({ row, props }: { row: BankRow; props: BankTableViewProps }) {
  const { revealed, showErrors, loadingKey, panel, policies, pending, on } = props;
  const shown = !row.comp && Object.hasOwn(revealed, row.key);
  const value = shown ? revealed[row.key] : null;
  const open = !row.comp && panel?.key === row.key ? panel : null;
  return (
    <>
      <tr>
        <td className="lm-wrap" data-label="Key">{row.key}</td>
        <td className="lm-wrap" data-label="Question">{row.question}</td>
        <td data-label="Policy">{row.policy}</td>
        <td data-label="Comp">{row.comp ? <span className="badge">comp</span> : "–"}</td>
        <td className="lm-wrap" data-label="Value stored">
          <div>
            {row.has_value ? "yes" : "no"}
            {!row.comp && <output role="status" className="lm-bank-value">{shown ? (value === null ? "No value stored" : value) : null}</output>}
            {showErrors[row.key] !== undefined && <span className="lm-bank-error" role="alert">{showErrors[row.key]}</span>}
          </div>
        </td>
        <td data-label="Actions">
          {row.comp ? <span className="muted">{COMP_NOTE}</span> : <RowButtons row={row} shown={shown} loading={loadingKey === row.key} on={on} />}
        </td>
      </tr>
      {open && (
        <tr className="lm-bank-detail">
          <td colSpan={COLUMNS}>
            {open.kind === "edit"
              ? <EditForm row={row} revealed={shown ? value : undefined} policies={policies} pending={pending} on={on} />
              : <RemoveConfirm keyName={row.key} pending={pending} on={on} />}
          </td>
        </tr>
      )}
    </>
  );
}

/** Presentation only, so a test can render each state. */
export function BankTableView(props: BankTableViewProps) {
  const { rows, query, adding, policies, pending, outcome, on } = props;
  const visible = filterRows(rows, query);
  return (
    <div className="lm-scope lm-bank" data-pending={pending}>
      <div className="lm-bank-tools">
        <div className="lm-field lm-bank-search">
          <label htmlFor="bank-search">Search keys, questions and labels</label>
          <input id="bank-search" type="search" value={query} autoComplete="off" aria-describedby="bank-search-hint" onChange={(e) => on.query(e.target.value)} />
          <p className="lm-hint" id="bank-search-hint">Labels are the patterns that match a form field&apos;s label, so a search matches the pattern text.</p>
        </div>
        {!adding && <button type="button" className="lm-quiet" onClick={on.openAdd}>Add an answer</button>}
      </div>
      {adding && <AddForm policies={policies} pending={pending} on={on} />}
      {rows.length === 0 ? (
        <p className="empty">The answer bank is empty.</p>
      ) : visible.length === 0 ? (
        <p className="empty">No entry matches that search.</p>
      ) : (
        <div className="table-wrap">
          <table className="stack">
            <thead><tr><th>Key</th><th>Question</th><th>Policy</th><th>Comp</th><th>Value stored</th><th>Actions</th></tr></thead>
            <tbody>{visible.map((row) => <BankRowView key={row.key} row={row} props={props} />)}</tbody>
          </table>
        </div>
      )}
      <ActionOutcomeView outcome={outcome} />
    </div>
  );
}

const without = <T,>(map: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(map).filter(([k]) => k !== key));

/** The answer bank page body: search, Show, Add, Edit and Remove. Keys, questions and policy come from `jf local-data`; a value only from Show. */
export function BankTable({ rows, csrf, policies }: { rows: BankRow[]; csrf: string; policies: string[] }) {
  const { send, pending, outcome } = useAction(csrf, ACTION_URL);
  const [query, setQuery] = useState("");
  const [revealed, setRevealed] = useState<Record<string, string | null>>({});
  const [showErrors, setShowErrors] = useState<Record<string, string>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [adding, setAdding] = useState(false);
  const guard = useRef(createRevealGuard());

  // Leaving the page by a back-forward cache freeze would otherwise keep a shown value in memory.
  useEffect(() => {
    const clear = pageHideHandler(guard.current, () => { setLoadingKey(null); setRevealed({}); });
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, []);

  const hide = (key: string) => { guard.current.invalidate(key); setRevealed((current) => without(current, key)); };
  const show = async (key: string) => {
    setLoadingKey(key);
    setShowErrors((current) => without(current, key));
    const applied = await showInto(guard.current, csrf, key, (result) => {
      if (result.ok) setRevealed((current) => ({ ...current, [key]: result.value }));
      else setShowErrors((current) => ({ ...current, [key]: result.error }));
    });
    if (applied) setLoadingKey((current) => (current === key ? null : current));
  };
  // A saved change makes any shown value stale, so every one is hidden again and any request still in flight is dropped.
  const saved = async (payload: Record<string, unknown>, after: () => void) => {
    if (await send(payload)) { guard.current.invalidate(); setLoadingKey(null); setRevealed({}); after(); }
  };

  const on: BankTableHandlers = {
    query: setQuery,
    show: (key) => void show(key),
    hide,
    edit: (key) => setPanel({ kind: "edit", key }),
    closePanel: () => setPanel(null),
    askRemove: (key) => setPanel({ kind: "remove", key }),
    confirmRemove: (key) => void saved({ action: "remove", key }, () => setPanel(null)),
    openAdd: () => setAdding(true),
    closeAdd: () => setAdding(false),
    submitAdd: addSubmit((payload) => void saved(payload, () => setAdding(false))),
    submitEdit: (key, current) => editSubmit(key, current, (payload) => void saved(payload, () => setPanel(null))),
  };
  return (
    <BankTableView
      rows={rows} policies={policies} query={query} revealed={revealed} showErrors={showErrors} loadingKey={loadingKey}
      panel={panel} adding={adding} pending={pending} outcome={outcome} on={on}
    />
  );
}
