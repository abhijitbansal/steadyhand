import type { FormEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BankTableView, REMOVE_CONFIRM, addSubmit, createRevealGuard, pageHideHandler, editSubmit, filterRows, labelLines, showInto, showValue,
  type BankTableViewProps,
} from "@local/components/BankTable";
import { fieldsSubmit } from "@local/components/tree-support";
import type { BankRow } from "@local/lib/types";

// Synthetic data only: nothing here is a real answer.
const SYNTHETIC = "Synthetic Value 7741";
const COMP_FIGURE = "123456";
const POLICIES = ["fill", "always-ask", "never-fill", "fill-if-preauthorised"];
const ROWS: BankRow[] = [
  { key: "full-name", question: "Full name", labels: ["(?:full |legal )?name"], policy: "fill", comp: false, has_value: true },
  { key: "phone", question: "Phone number", labels: ["mobile phone"], policy: "fill", comp: false, has_value: false },
  { key: "salary-expectation", question: "Salary expectations", labels: ["salary"], policy: "always-ask", comp: true, has_value: true },
];
const noop = () => undefined;
const asEvent = (e: unknown) => e as FormEvent<HTMLFormElement>;

const props = (over: Partial<BankTableViewProps> = {}): BankTableViewProps => ({
  rows: ROWS, policies: POLICIES, query: "", revealed: {}, showErrors: {}, loadingKey: null, panel: null, adding: false, pending: false, outcome: null,
  on: { query: noop, show: noop, hide: noop, edit: noop, closePanel: noop, askRemove: noop, confirmRemove: noop, openAdd: noop, closeAdd: noop, submitAdd: noop, submitEdit: () => noop },
  ...over,
});
const markup = (over: Partial<BankTableViewProps> = {}) => renderToStaticMarkup(BankTableView(props(over)));

describe("BankTable", () => {
  it("search filters on key, question and labels", () => {
    expect(filterRows(ROWS, "").map((r) => r.key)).toEqual(["full-name", "phone", "salary-expectation"]);
    expect(filterRows(ROWS, "FULL").map((r) => r.key)).toEqual(["full-name"]); // key, any case
    expect(filterRows(ROWS, "number").map((r) => r.key)).toEqual(["phone"]); // question
    expect(filterRows(ROWS, "mobile").map((r) => r.key)).toEqual(["phone"]); // label
    expect(filterRows(ROWS, "  salary ").map((r) => r.key)).toEqual(["salary-expectation"]); // trimmed
    expect(filterRows(ROWS, "zzz")).toEqual([]);
    // a value is never part of a row, so a search cannot match one
    expect(filterRows(ROWS, "Jordan")).toEqual([]);
    const html = markup({ query: "phone" });
    expect(html).toContain("phone");
    expect(html).not.toContain(">full-name<");
    expect(markup({ query: "zzz" })).toContain("No entry matches");
  });

  it("no Show or Edit for a comp row", () => {
    const html = markup();
    const compRow = html.split("<tr").find((r) => r.includes(">salary-expectation<")) ?? "";
    expect(compRow).toContain("comp");
    expect(compRow).not.toMatch(/>Show</);
    expect(compRow).not.toMatch(/>Edit</);
    expect(compRow).not.toMatch(/>Remove</);
    expect(compRow).toContain("profile/answer-bank.yaml");
    const plainRow = html.split("<tr").find((r) => r.includes(">full-name<")) ?? "";
    for (const name of ["Show", "Edit", "Remove"]) expect(plainRow).toContain(`>${name}<`);
    // even a stale open panel or revealed state for the comp key renders nothing for it
    const forced = markup({ revealed: { "salary-expectation": COMP_FIGURE }, panel: { kind: "edit", key: "salary-expectation" } });
    expect(forced).not.toContain(COMP_FIGURE);
    expect(forced).not.toContain("<form aria-label=\"Edit salary-expectation\"");
  });

  it("shows a revealed value in an output until Hide, and says when none is stored", () => {
    expect(markup()).not.toContain(SYNTHETIC);
    const shown = markup({ revealed: { "full-name": SYNTHETIC } });
    expect(shown).toMatch(new RegExp(`<output[^>]*>${SYNTHETIC}</output>`));
    expect(shown).toContain(">Hide<");
    expect(markup({ revealed: { phone: null } })).toContain("No value stored");
  });

  it("Edit value stays empty and disabled until Show ran", () => {
    const locked = markup({ panel: { kind: "edit", key: "full-name" } });
    const lockedInput = locked.match(/<input[^>]*name="value"[^>]*>/)?.[0] ?? "";
    expect(lockedInput).toContain("disabled");
    expect(lockedInput).not.toContain("value=");
    expect(locked).toContain("Press Show");
    expect(locked).not.toContain(SYNTHETIC);
    const open = markup({ panel: { kind: "edit", key: "full-name" }, revealed: { "full-name": SYNTHETIC } });
    const openInput = open.match(/<input[^>]*name="value"[^>]*>/)?.[0] ?? "";
    expect(openInput).not.toContain("disabled");
    expect(openInput).toContain(`value="${SYNTHETIC}"`);
    // question and policy are not secret; labels start blank (they are regexes, never shown as plain text)
    expect(open).toContain('value="Full name"');
    expect(open).toMatch(/<option value="fill" selected/);
    expect(open).toMatch(/<textarea[^>]*name="labelTexts"[^>]*><\/textarea>/);
  });

  it("Edit sends the value only when it was shown and changed, and labels only when typed", () => {
    const send = vi.fn();
    const run = (revealed: string | null | undefined, fields: Record<string, string>) =>
      editSubmit("full-name", revealed, send)(asEvent(fieldsSubmit(fields).event));
    run(undefined, { question: "Full name", policy: "fill", value: "", labelTexts: "" });
    expect(send).toHaveBeenLastCalledWith({ action: "set", key: "full-name", question: "Full name", policy: "fill" });
    run(SYNTHETIC, { question: "Name", policy: "never-fill", value: SYNTHETIC, labelTexts: "  Your name \n\nLegal name\n" });
    expect(send).toHaveBeenLastCalledWith({ action: "set", key: "full-name", question: "Name", policy: "never-fill", labelTexts: ["Your name", "Legal name"] });
    run(SYNTHETIC, { question: "Name", policy: "fill", value: "Other Synthetic", labelTexts: "" });
    expect(send).toHaveBeenLastCalledWith({ action: "set", key: "full-name", question: "Name", policy: "fill", value: "Other Synthetic" });
    run(SYNTHETIC, { question: "Name", policy: "fill", value: "", labelTexts: "" }); // cleared on purpose
    expect(send).toHaveBeenLastCalledWith({ action: "set", key: "full-name", question: "Name", policy: "fill", value: "" });
    run(null, { question: "Name", policy: "fill", value: "", labelTexts: "" }); // shown as empty, left empty
    expect(send).toHaveBeenLastCalledWith({ action: "set", key: "full-name", question: "Name", policy: "fill" });
  });

  it("Add sends label texts one per line", () => {
    const send = vi.fn();
    const { event, prevented } = fieldsSubmit({ key: " pronouns ", question: "Pronouns", value: "they/them", policy: "always-ask", labelTexts: "Pronouns\r\n  Preferred pronouns  \n\n" });
    addSubmit(send)(asEvent(event));
    expect(prevented.count).toBe(1);
    expect(send).toHaveBeenCalledWith({ action: "add", key: "pronouns", question: "Pronouns", value: "they/them", policy: "always-ask", labelTexts: ["Pronouns", "Preferred pronouns"] });
    addSubmit(send)(asEvent(fieldsSubmit({ key: "x", question: "Q", value: "", policy: "fill", labelTexts: "A" }).event));
    expect(send).toHaveBeenLastCalledWith({ action: "add", key: "x", question: "Q", policy: "fill", labelTexts: ["A"] }); // no value, no value field
    expect(labelLines("a\n\n b \r\nc")).toEqual(["a", "b", "c"]);
  });

  it("the Add form is a button until opened, with required fields and a textarea for labels", () => {
    expect(markup()).not.toContain('aria-label="Add an answer"');
    const html = markup({ adding: true });
    expect(html).toContain('aria-label="Add an answer"');
    for (const name of ["key", "question", "value", "policy", "labelTexts"]) expect(html).toContain(`name="${name}"`);
    expect(html.match(/<input[^>]*name="key"[^>]*>/)?.[0]).toContain("required");
    expect(html.match(/<textarea[^>]*name="labelTexts"[^>]*>/)?.[0]).toContain("required");
    expect(html).toContain("one per line");
  });

  it("Remove asks first with the confirm text, and only the confirm button removes", () => {
    expect(REMOVE_CONFIRM("full-name")).toBe("Remove full-name from the answer bank? The rendered answers file is updated too.");
    expect(markup()).not.toContain("from the answer bank?");
    const html = markup({ panel: { kind: "remove", key: "full-name" } });
    expect(html).toContain(REMOVE_CONFIRM("full-name"));
  });

  it("the value request carries only the key, in a POST body with the csrf header, never in the URL", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ok: true, key: "full-name", value: SYNTHETIC }), { status: 200 }));
    const out = await showValue("csrf-1", "full-name", fetcher as unknown as typeof fetch);
    expect(out).toEqual({ ok: true, value: SYNTHETIC });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/bank/value");
    expect(init.method).toBe("POST");
    expect(init.cache).toBe("no-store");
    expect(init.body).toBe(JSON.stringify({ key: "full-name" }));
    expect((init.headers as Record<string, string>)["x-jf-csrf"]).toBe("csrf-1");
  });

  it("a refused or failed value request shows an error and no value", async () => {
    const refused = async () => new Response(JSON.stringify({ ok: false, error: "The compensation answer is never shown here." }), { status: 403 });
    expect(await showValue("c", "k", refused as unknown as typeof fetch)).toEqual({ ok: false, error: "The compensation answer is never shown here." });
    const broken = async () => { throw new Error("offline"); };
    const out = await showValue("c", "k", broken as unknown as typeof fetch);
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).not.toContain("offline");
  });

  it("a Show response that arrives after Hide, a save or pagehide is dropped, and a fresh one still lands", async () => {
    const guard = createRevealGuard();
    const response = (value: string) => new Response(JSON.stringify({ ok: true, key: "full-name", value }), { status: 200 });
    const slow = (): { fetcher: typeof fetch; release: () => void } => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      return { fetcher: (async () => { await gate; return response(SYNTHETIC); }) as unknown as typeof fetch, release };
    };
    const applied = vi.fn();
    // Hide (one key) while the request is in flight
    const first = slow();
    const pendingFirst = showInto(guard, "c", "full-name", applied, first.fetcher);
    guard.invalidate("full-name");
    first.release();
    expect(await pendingFirst).toBe(false);
    // a save or pagehide invalidates every key
    const second = slow();
    const pendingSecond = showInto(guard, "c", "full-name", applied, second.fetcher);
    guard.invalidate();
    second.release();
    expect(await pendingSecond).toBe(false);
    expect(applied).not.toHaveBeenCalled();
    // a Hide of another key does not touch this one
    const third = slow();
    const pendingThird = showInto(guard, "c", "full-name", applied, third.fetcher);
    guard.invalidate("phone");
    third.release();
    expect(await pendingThird).toBe(true);
    expect(applied).toHaveBeenCalledWith({ ok: true, value: SYNTHETIC });
    // an older request cannot land over a newer one for the same key
    const old = slow();
    const pendingOld = showInto(guard, "c", "full-name", applied, old.fetcher);
    const newer = slow();
    const pendingNewer = showInto(guard, "c", "full-name", applied, newer.fetcher);
    old.release(); newer.release();
    expect(await pendingOld).toBe(false);
    expect(await pendingNewer).toBe(true);
  });

  it("one Show/Hide button keeps its place, says what it does and has no pressed state", () => {
    const hidden = markup();
    const shown = markup({ revealed: { "full-name": SYNTHETIC } });
    const button = (html: string) => html.match(/<button[^>]*aria-label="(?:Show|Hide) full-name"[^>]*>[^<]*<\/button>/)?.[0] ?? "";
    expect(button(hidden)).toContain('aria-label="Show full-name"');
    expect(button(hidden)).toContain(">Show<");
    expect(button(shown)).toContain('aria-label="Hide full-name"');
    expect(button(shown)).toContain(">Hide<");
    expect(hidden + shown).not.toContain("aria-pressed");
    // loading keeps the button focusable
    const loading = button(markup({ loadingKey: "full-name" }));
    expect(loading).toContain('aria-disabled="true"');
    expect(loading).not.toMatch(/\sdisabled/);
  });

  it("every non-comp row carries a persistent empty status region that holds the value only while shown", () => {
    const hidden = markup();
    expect(hidden.match(/<output role="status"[^>]*><\/output>/g)).toHaveLength(2); // full-name and phone; the comp row has none
    const shown = markup({ revealed: { "full-name": SYNTHETIC } });
    expect(shown).toMatch(new RegExp(`<output role="status"[^>]*>${SYNTHETIC}</output>`));
    expect(shown.match(/<output role="status"[^>]*><\/output>/g)).toHaveLength(1);
    expect(markup({ revealed: { phone: null } })).toContain(">No value stored</output>");
  });

  it("opening Add, Edit or Remove puts focus on the first field or the confirm button", () => {
    const first = (html: string, pattern: RegExp) => html.match(pattern)?.[0] ?? "";
    expect(first(markup({ adding: true }), /<input[^>]*name="key"[^>]*>/)).toMatch(/autofocus/i);
    expect(first(markup({ panel: { kind: "edit", key: "full-name" } }), /<input[^>]*name="question"[^>]*>/)).toMatch(/autofocus/i);
    expect(first(markup({ panel: { kind: "remove", key: "full-name" } }), /<button[^>]*>Confirm remove<\/button>/)).toMatch(/autofocus/i);
    expect(markup()).not.toMatch(/autofocus/i);
  });

  it("the search hint says labels are the patterns that match a form's labels", () => {
    const html = markup();
    expect(html).toContain("patterns that match a form field");
    expect(html).toMatch(/<input[^>]*id="bank-search"[^>]*aria-describedby="bank-search-hint"/);
    expect(html).toContain('id="bank-search-hint"');
  });

  it("pagehide clears the shown value in the same task, so a back-forward cache snapshot never holds it", async () => {
    const guard = createRevealGuard();
    const clear = vi.fn();
    const handler = pageHideHandler(guard, clear);
    const token = guard.begin("full-name");
    handler();
    expect(clear).toHaveBeenCalledTimes(1); // synchronous: no await, no scheduled render
    expect(guard.isCurrent("full-name", token)).toBe(false); // and a request still in flight is dropped
    handler();
    expect(clear).toHaveBeenCalledTimes(2);
  });
});
