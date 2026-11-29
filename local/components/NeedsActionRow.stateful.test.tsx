import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { AddToCalendar } from "@local/components/AddToCalendar";
import { CheckEmailPanel } from "@local/components/CheckEmailPanel";
import { NO_SEEDS_MESSAGE } from "@local/lib/documents-copy";
import { EMAIL_CLAIM_NOTE } from "@local/lib/dismiss-presets";
import { DismissControl } from "@local/components/DismissControl";
import { NeedsActionRowControls, type NeedsActionRowProps } from "@local/components/NeedsActionRowControls";
import { fieldsSubmit } from "@local/components/tree-support";
import { resetRunStatusStoreForTests } from "@local/lib/run-status-client";
import type { RunStatus } from "@local/lib/runner";
import type { CheckEmailSummary } from "@local/lib/runner-email";
import { ENUMS } from "@local/lib/stages-fixture";

// The shipped components with their state really running: React's hooks are swapped for the harness's (no DOM in these tests).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect, useId: () => "d", useCallback: <T,>(fn: T) => fn };
});
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const JOB = "2026-10-12-acme-ai-vp-engineering";
const IDLE: RunStatus = { state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null, steps: [], steps_dropped: 0, last_event_at: null, run_id: null, entry_id: null, target: null };
const SUMMARY: CheckEmailSummary = { messages_filed: 1, contacts_added: 0, contacts_changed: 0, needs_review: false, status_change: null, drafts: 0, gmail_unavailable: false, needs_attention: [], notes: 0, block: "ok" };
const RUN_ID = "c".repeat(16);
const RUNNING: RunStatus = { ...IDLE, state: "running", kind: "check-email", job: JOB, started_at: "2026-10-31T10:00:00.000Z", run_id: RUN_ID, entry_id: RUN_ID };
const doneWith = (words: CheckEmailSummary["needs_attention"], job = JOB): RunStatus => ({ ...IDLE, state: "done", kind: "check-email", job, outcome: "ok", cost_usd: 0.2, check_email: { ...SUMMARY, needs_attention: words }, run_id: RUN_ID, entry_id: RUN_ID });

interface El { type: unknown; props: Record<string, unknown> & { children?: unknown } }
const isEl = (node: unknown): node is El => typeof node === "object" && node !== null && "type" in node && "props" in node;
function find(node: unknown, test: (el: El) => boolean): El | null {
  if (Array.isArray(node)) {
    for (const child of node) { const hit = find(child, test); if (hit) return hit; }
    return null;
  }
  if (!isEl(node)) return null;
  return test(node) ? node : find(node.props.children, test);
}
/** Expands function components down to host elements, except those listed in `keep`. */
function expand(node: unknown, keep: unknown[] = []): unknown {
  if (Array.isArray(node)) return node.map((n) => expand(n, keep));
  if (!isEl(node)) return node;
  if (typeof node.type === "function" && !keep.includes(node.type)) return expand((node.type as (props: unknown) => unknown)(node.props), keep);
  return { ...node, props: { ...node.props, children: expand(node.props.children, keep) } };
}
const one = (output: unknown, type: unknown) => find(expand(output, [DismissControl, CheckEmailPanel, AddToCalendar]), (el) => el.type === type)!;

const rowProps = (over: Partial<NeedsActionRowProps> = {}): NeedsActionRowProps => ({
  job: JOB, company: "Brightline", action: "follow up if no response", due: "2026-10-20", csrf: "c", today: "2026-10-31", status: "applied",
  transitions: ENUMS.transitions, statusLabels: ENUMS.status_labels, initialRun: IDLE, availability: { available: true, reason: null, hint: null }, ...over,
});

const fetchMock = vi.fn();
/** The shared poller's answer: these runs, newest first (a fresh Response each time, because a body reads once). */
const answerWith = (...runs: RunStatus[]) => fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true, status: runs[0] ?? IDLE, runs }), { status: 200 }));
beforeEach(() => {
  fetchMock.mockReset();
  refresh.mockReset();
  resetRunStatusStoreForTests();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { resetRunStatusStoreForTests(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Needs action row controls", () => {
  it("puts Dismiss, a compact Check email and Add to calendar side by side in one row", () => {
    const mounted = mount(NeedsActionRowControls, rowProps());
    const out = expand(mounted.output, [DismissControl, CheckEmailPanel, AddToCalendar]);
    const order: unknown[] = [];
    (function walk(node: unknown): void {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!isEl(node)) return;
      if ([DismissControl, CheckEmailPanel, AddToCalendar].includes(node.type as never)) order.push(node.type);
      walk(node.props.children);
    })(out);
    expect(order).toEqual([DismissControl, CheckEmailPanel, AddToCalendar]);
    const panel = one(mounted.output, CheckEmailPanel);
    expect(panel.props).toMatchObject({ jobId: JOB, company: "Brightline", csrf: "c", compact: true });
  });

  it("a rejection that Check email reports as needing Jordan opens the Dismiss form with Got a rejection picked and the stage box NOT ticked", async () => {
    const mounted = mount(NeedsActionRowControls, rowProps());
    expect(one(mounted.output, DismissControl).props.handoff ?? null).toBeNull();
    (one(mounted.output, CheckEmailPanel).props.onRejection as () => void)();
    const handoff = one(mounted.output, DismissControl).props.handoff as { preset: string };
    expect(handoff).toEqual({ preset: "rejected" });

    // A mail may be forged: the form is open and filled, but nothing closes the job until Jordan ticks the box himself.
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, lines: [JOB], validate: 0 }), { status: 200 }));
    const dismiss = mount(DismissControl, one(mounted.output, DismissControl).props as unknown as Parameters<typeof DismissControl>[0]);
    const view = expand(dismiss.output);
    expect(find(view, (el) => el.type === "input" && el.props.name === "reason")!.props.value).toBe("Got a rejection");
    const box = find(view, (el) => el.props.type === "checkbox")!;
    expect(box.props.checked).toBe(false);
    expect(JSON.stringify(view)).toContain(EMAIL_CLAIM_NOTE);
    expect(find(view, (el) => el.props.type === "submit")!.props.children).toBe("Save");
    (box.props.onChange as (e: unknown) => void)({ target: { checked: true } });
    const ticked = expand(dismiss.output);
    expect(find(ticked, (el) => el.props.type === "submit")!.props.children).toBe("Dismiss and mark rejected");
    const form = find(ticked, (el) => el.type === "form")!;
    (form.props.onSubmit as (e: unknown) => void)(fieldsSubmit({ reason: "Got a rejection", mode: "dismiss", to: "" }).event);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ action: "dismiss-and-set-status", job: JOB, reason: "Got a rejection", status: "rejected" });
  });

  it("with no Check email availability (the probe failed), the row still has Dismiss and Add to calendar and no Check email", () => {
    const mounted = mount(NeedsActionRowControls, rowProps({ availability: null }));
    const out = expand(mounted.output, [DismissControl, CheckEmailPanel, AddToCalendar]);
    expect(find(out, (el) => el.type === DismissControl)).not.toBeNull();
    expect(find(out, (el) => el.type === AddToCalendar)).not.toBeNull();
    expect(find(out, (el) => el.type === CheckEmailPanel)).toBeNull();
  });
});

describe("DismissControl (stateful)", () => {
  const base = { job: JOB, csrf: "c", today: "2026-10-31", status: "applied", transitions: ENUMS.transitions, statusLabels: ENUMS.status_labels };
  const view = (m: { output: unknown }) => expand(m.output);
  const click = (m: { output: unknown }, finder: (el: El) => boolean) => (find(view(m), finder)!.props.onClick as () => void)();

  it("a chip fills the Reason box and ticks the stage box when the move is allowed", () => {
    const m = mount(DismissControl, base);
    click(m, (el) => el.props["data-testid"] === undefined && el.type === "button" && el.props.children === "Dismiss");
    click(m, (el) => el.props["data-preset"] === "no-response");
    expect(find(view(m), (el) => el.type === "input" && el.props.name === "reason")!.props.value).toBe("No response");
    expect(find(view(m), (el) => el.props.type === "checkbox")!.props.checked).toBe(true);
    expect(find(view(m), (el) => el.props.type === "submit")!.props.children).toBe("Dismiss and mark no reply");
  });

  it("Save with the box unticked sends only the dismissal; ticked, it sends the dismissal with the stage", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, lines: [], validate: 0 }), { status: 200 }));
    const m = mount(DismissControl, base);
    click(m, (el) => el.type === "button" && el.props.children === "Dismiss");
    click(m, (el) => el.props["data-preset"] === "withdrawn");
    const submit = (m2: { output: unknown }) => (find(view(m2), (el) => el.type === "form")!.props.onSubmit as (e: unknown) => void)(fieldsSubmit({ reason: "I withdrew", mode: "dismiss", to: "" }).event);
    const box = find(view(m), (el) => el.props.type === "checkbox")!;
    (box.props.onChange as (e: unknown) => void)({ target: { checked: false } });
    submit(m);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ action: "dismiss", job: JOB, reason: "I withdrew" });

    const m2 = mount(DismissControl, base);
    click(m2, (el) => el.type === "button" && el.props.children === "Dismiss");
    click(m2, (el) => el.props["data-preset"] === "withdrawn");
    submit(m2);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({ action: "dismiss-and-set-status", job: JOB, reason: "I withdrew", status: "withdrawn" });
  });

  it("a failed save keeps the form open and shows jf's answer under the row, without refreshing the page", async () => {
    const lines = ["The reminder was dismissed, but the status was not changed: error: cannot move. Reload the page, then change the status from the job page."];
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, lines, validate: -1 }), { status: 502 }));
    const m = mount(DismissControl, base);
    click(m, (el) => el.type === "button" && el.props.children === "Dismiss");
    click(m, (el) => el.props["data-preset"] === "rejected");
    (find(view(m), (el) => el.type === "form")!.props.onSubmit as (e: unknown) => void)(fieldsSubmit({ reason: "Got a rejection", mode: "dismiss", to: "" }).event);
    await vi.waitFor(() => expect(JSON.stringify(view(m))).toContain("was dismissed, but the status was not changed"));
    expect(find(view(m), (el) => el.type === "form")).not.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("DismissControl handoff and half-done saves (stateful)", () => {
  const base: Parameters<typeof DismissControl>[0] = { job: JOB, csrf: "c", today: "2026-10-31", status: "applied", transitions: ENUMS.transitions, statusLabels: ENUMS.status_labels };
  const view = (m: { output: unknown }) => expand(m.output);
  const click = (m: { output: unknown }, finder: (el: El) => boolean) => (find(view(m), finder)!.props.onClick as () => void)();
  const reasonInput = (m: { output: unknown }) => find(view(m), (el) => el.type === "input" && el.props.name === "reason")!;

  it("a handoff fills the Reason only when it is empty, and moves focus to the Reason box", () => {
    const m = mount(DismissControl, base);
    click(m, (el) => el.type === "button" && el.props.children === "Dismiss");
    (reasonInput(m).props.onChange as (e: unknown) => void)({ target: { value: "They want a take-home first" } });
    const focus = vi.fn();
    (reasonInput(m).props.ref as { current: unknown }).current = { focus };
    m.setProps({ ...base, handoff: { preset: "rejected" } });
    expect(reasonInput(m).props.value).toBe("They want a take-home first"); // typed text stays
    expect(find(view(m), (el) => el.props.type === "checkbox")!.props.checked).toBe(false);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("a page refresh that hands over fresh copies of the same data does not reset the form the handoff opened", () => {
    const handoff = { preset: "rejected" as const };
    const m = mount(DismissControl, { ...base, handoff });
    (reasonInput(m).props.onChange as (e: unknown) => void)({ target: { value: "Got a rejection, call on Monday" } });
    m.setProps({ ...base, transitions: JSON.parse(JSON.stringify(base.transitions)), statusLabels: { ...base.statusLabels }, handoff });
    expect(reasonInput(m).props.value).toBe("Got a rejection, call on Monday");
  });

  it("after a half-done save, the stage box and Save are locked so a second Save cannot give a misleading answer", async () => {
    const lines = ["The reminder was dismissed, but the status was not changed: error: refused. Reload the page, then change the status from the job page."];
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, lines, validate: -1, partial: true }), { status: 502 }));
    const m = mount(DismissControl, base);
    click(m, (el) => el.type === "button" && el.props.children === "Dismiss");
    click(m, (el) => el.props["data-preset"] === "rejected");
    expect(find(view(m), (el) => el.props.type === "submit")!.props.disabled).toBe(false);
    (find(view(m), (el) => el.type === "form")!.props.onSubmit as (e: unknown) => void)(fieldsSubmit({ reason: "Got a rejection", mode: "dismiss", to: "" }).event);
    await vi.waitFor(() => expect(JSON.stringify(view(m))).toContain("was dismissed, but the status was not changed"));
    expect(find(view(m), (el) => el.props.type === "submit")!.props.disabled).toBe(true);
    expect(find(view(m), (el) => el.props.type === "checkbox")!.props.disabled).toBe(true);
  });
});

describe("Check email on a row (stateful)", () => {
  const props = { csrf: "c", jobId: JOB, company: "Brightline", availability: { available: true, reason: null, hint: null } };

  it("reports a rejection once, when its own run finishes with one for Jordan; an old finished run does not", async () => {
    vi.useFakeTimers();
    const onRejection = vi.fn();
    const finished = mount(CheckEmailPanel, { ...props, initialRun: doneWith(["rejected"]), onRejection });
    expect(onRejection).not.toHaveBeenCalled();
    finished.unmount();

    answerWith(doneWith(["rejected"]));
    const running = mount(CheckEmailPanel, { ...props, initialRun: RUNNING, onRejection });
    await vi.advanceTimersByTimeAsync(2_100);
    expect(onRejection).toHaveBeenCalledTimes(1);
    running.unmount();
  });

  it("stays quiet for a run that reports something else, or for another job's run", async () => {
    vi.useFakeTimers();
    const onRejection = vi.fn();
    answerWith(doneWith(["offer", "ghosted"]));
    const a = mount(CheckEmailPanel, { ...props, initialRun: RUNNING, onRejection });
    await vi.advanceTimersByTimeAsync(2_100);
    expect(refresh).toHaveBeenCalledTimes(1); // the run did end: the page re-reads, but the rejection hand-off stays quiet
    a.unmount();
    resetRunStatusStoreForTests();
    answerWith(doneWith(["rejected"], "2026-10-13-other-job"));
    const b = mount(CheckEmailPanel, { ...props, initialRun: RUNNING, onRejection });
    await vi.advanceTimersByTimeAsync(2_100);
    expect(onRejection).not.toHaveBeenCalled();
    b.unmount();
  });

  it("stays quiet for a failed or a cancelled run", async () => {
    vi.useFakeTimers();
    for (const state of ["failed", "cancelled"] as const) {
      const onRejection = vi.fn();
      resetRunStatusStoreForTests();
      answerWith({ ...doneWith(["rejected"]), state });
      const m = mount(CheckEmailPanel, { ...props, initialRun: RUNNING, onRejection });
      await vi.advanceTimersByTimeAsync(2_100);
      expect(onRejection, state).not.toHaveBeenCalled();
      m.unmount();
    }
  });

  it("only the row whose run it is refreshes the page; every row reads the one shared poll and follows it", async () => {
    vi.useFakeTimers();
    const OTHER = "2026-10-13-other-job";
    answerWith(RUNNING);
    const owner = mount(CheckEmailPanel, { ...props, initialRun: RUNNING });
    const bystander = mount(CheckEmailPanel, { ...props, jobId: OTHER, company: "Other", initialRun: RUNNING });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1); // one read serves both rows
    expect(refresh).not.toHaveBeenCalled();
    expect(JSON.stringify(expand(bystander.output))).toContain("Claude is busy");
    // the run ends: the owner's row re-reads the page, and the bystander follows the shared status without refreshing anything
    answerWith(doneWith([], JOB));
    await vi.advanceTimersByTimeAsync(2_100);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(expand(bystander.output))).not.toContain("Claude is busy");
    owner.unmount();
    bystander.unmount();
  });

  it("on a row, a job with nothing to search Gmail for gets a one-line message; the job page keeps the full sentence", async () => {
    vi.stubGlobal("window", { confirm: () => true, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true });
    const refused = () => new Response(JSON.stringify({ ok: false, error: NO_SEEDS_MESSAGE }), { status: 422 });
    const press = (m: { output: unknown }) => (find(expand(m.output), (el) => el.props["data-testid"] === "check-email-run")!.props.onClick as () => void)();
    const row = mount(CheckEmailPanel, { ...props, initialRun: IDLE, compact: true });
    fetchMock.mockResolvedValue(refused());
    press(row);
    await vi.waitFor(() => expect(JSON.stringify(expand(row.output))).toContain("No address to search for this job yet: add a contact or a posting link."));
    expect(JSON.stringify(expand(row.output))).not.toContain("nothing safe to search");
    const page = mount(CheckEmailPanel, { ...props, initialRun: IDLE });
    fetchMock.mockResolvedValue(refused());
    press(page);
    await vi.waitFor(() => expect(JSON.stringify(expand(page.output))).toContain("nothing safe to search"));
  });
});
