import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FormEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DismissControlView, DismissedUndoView, dismissSubmit, type DismissViewProps } from "@local/components/DismissControl";
import { ActionOutcomeView } from "@local/components/action-scope";
import { fieldsSubmit, findAll, findOne } from "@local/components/tree-support";
import { EMAIL_CLAIM_NOTE, EMPTY_DRAFT, type DismissDraft } from "@local/lib/dismiss-presets";
import { ENUMS } from "@local/lib/stages-fixture";
import { dismissedRows } from "@/lib/history";
import { undoPayload } from "@local/lib/reminder-form";

const JOB = "2026-10-12-acme-ai-vp-engineering";
const TODAY = "2026-10-25";

const props = (over: Partial<DismissViewProps> = {}): DismissViewProps => ({
  open: true, mode: "dismiss", to: "", today: TODAY, pending: false, outcome: null, idPrefix: "d",
  status: "applied", transitions: ENUMS.transitions, statusLabels: ENUMS.status_labels, draft: EMPTY_DRAFT,
  onOpen: () => undefined, onCancel: () => undefined, onMode: () => undefined, onTo: () => undefined, onSubmit: () => undefined,
  partial: false, onReason: () => undefined, onPreset: () => undefined, onMark: () => undefined, ...over,
});
const markup = (over: Partial<DismissViewProps> = {}) => renderToStaticMarkup(DismissControlView(props(over)));

describe("DismissControl", () => {
  it("is one Dismiss button until it is opened", () => {
    const html = markup({ open: false });
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Dismiss<\/button>/);
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Snooze");
  });

  it("opening it shows a required one-line reason of at most 300 characters, Save and Cancel", () => {
    const html = markup();
    expect(html).toMatch(/<form[^>]*aria-label="Dismiss this reminder"/);
    const reason = html.match(/<input[^>]*name="reason"[^>]*>/)?.[0] ?? "";
    expect(reason).toContain('type="text"'); // one line, not a textarea
    expect(reason).toContain('required=""');
    expect(reason).toContain('maxLength="300"');
    expect(html).not.toContain("<textarea");
    expect(html).toContain(">Save<");
    expect(html).toContain(">Cancel<");
  });

  it("DismissControl offers dismiss for good or snooze with three quick picks and sends one action", () => {
    const html = markup();
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html).toContain("Dismiss for good");
    expect(html).toContain("Snooze to");
    const to = html.match(/<input[^>]*name="to"[^>]*>/)?.[0] ?? "";
    expect(to).toContain('type="date"');
    expect(to).toContain(`min="${TODAY}"`); // a past date is refused by jf too; the input does not offer one
    for (const label of ["+3 days", "+1 week", "+2 weeks"]) expect(html).toContain(`>${label}<`);

    const send = vi.fn();
    const handler = dismissSubmit(JOB, send);
    const run = (fields: Record<string, string>) => handler(fieldsSubmit(fields).event as unknown as FormEvent<HTMLFormElement>);
    run({ reason: "Role closed", mode: "dismiss", to: "2026-11-01" }); // a stale date in a dismiss is not sent
    expect(send).toHaveBeenLastCalledWith({ action: "dismiss", job: JOB, reason: "Role closed" });
    run({ reason: "After the holiday", mode: "snooze", to: "2026-11-01" });
    expect(send).toHaveBeenLastCalledWith({ action: "snooze", job: JOB, to: "2026-11-01", reason: "After the holiday" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("stops the page's own submit, trims the reason and does not send without one", () => {
    const send = vi.fn();
    const { event, prevented } = fieldsSubmit({ reason: "  closed  ", mode: "dismiss", to: "" });
    dismissSubmit(JOB, send)(event as unknown as FormEvent<HTMLFormElement>);
    expect(prevented.count).toBe(1);
    expect(send).toHaveBeenCalledWith({ action: "dismiss", job: JOB, reason: "closed" });
    send.mockClear();
    dismissSubmit(JOB, send)(fieldsSubmit({ reason: "   ", mode: "dismiss", to: "" }).event as unknown as FormEvent<HTMLFormElement>);
    expect(send).not.toHaveBeenCalled();
  });

  it("snooze without a date is not sent", () => {
    const send = vi.fn();
    dismissSubmit(JOB, send)(fieldsSubmit({ reason: "later", mode: "snooze", to: "" }).event as unknown as FormEvent<HTMLFormElement>);
    expect(send).not.toHaveBeenCalled();
  });

  it("quick picks set the date input to today plus 3, 7 and 14 days, and choose snooze", () => {
    const onTo = vi.fn();
    const onMode = vi.fn();
    const buttons = findAll(DismissControlView(props({ onTo, onMode })), (el) => el.type === "button" && typeof el.props["data-pick"] === "string");
    expect(buttons.map((b) => b.props.children)).toEqual(["+3 days", "+1 week", "+2 weeks"]);
    for (const b of buttons) (b.props.onClick as () => void)();
    expect(onTo.mock.calls.map((c) => c[0])).toEqual(["2026-10-28", "2026-11-01", "2026-11-08"]);
    expect(onMode).toHaveBeenCalledTimes(3);
    expect(onMode).toHaveBeenCalledWith("snooze");
    for (const b of buttons) expect(b.props.type).toBe("button");
  });

  it("Cancel closes without sending, and a pending save disables Save", () => {
    const onCancel = vi.fn();
    const tree = DismissControlView(props({ onCancel, pending: true }));
    const cancel = findOne(tree, (el) => el.type === "button" && el.props.children === "Cancel");
    (cancel.props.onClick as () => void)();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(findOne(tree, (el) => el.type === "button" && el.props.children === "Save").props.disabled).toBe(true);
  });

  it("two controls on one page get different ids", () => {
    const a = markup({ idPrefix: "a" });
    const b = markup({ idPrefix: "b" });
    expect(a).toContain('id="a-reason"');
    expect(b).toContain('id="b-reason"');
  });
});

describe("DismissControl standard reasons and the stage box", () => {
  const draft = (over: Partial<DismissDraft>): DismissDraft => ({ ...EMPTY_DRAFT, ...over });
  const checkbox = (html: string) => html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0] ?? "";

  it("shows No response, Got a rejection and I withdrew as chips above the Reason box, in the same style as the date quick picks", () => {
    const html = markup();
    const group = html.match(/<div[^>]*aria-label="Common situations"[^>]*>.*?<\/div>/)?.[0] ?? "";
    expect(group).toContain("lm-picks");
    const labels = [...group.matchAll(/<button[^>]*class="lm-pick"[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
    expect(labels).toEqual(["No response", "Got a rejection", "I withdrew"]);
    expect(group.match(/type="button"/g)).toHaveLength(3); // a chip never submits the form
    expect(html.indexOf("Common situations")).toBeLessThan(html.indexOf('name="reason"'));
  });

  it("marks the picked chip as pressed", () => {
    const html = markup({ draft: draft({ preset: "rejected", reason: "Got a rejection" }) });
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Got a rejection</);
    expect(markup().match(/aria-pressed="true"/g)).toBeNull();
  });

  it("pressing a chip hands its id to onPreset", () => {
    const onPreset = vi.fn();
    const chips = findAll(DismissControlView(props({ onPreset })), (el) => typeof el.props["data-preset"] === "string");
    expect(chips.map((c) => c.props["data-preset"])).toEqual(["no-response", "rejected", "withdrawn"]);
    for (const chip of chips) (chip.props.onClick as () => void)();
    expect(onPreset.mock.calls.map((c) => c[0])).toEqual(["no-response", "rejected", "withdrawn"]);
  });

  it("the Reason box shows the draft's text and stays editable", () => {
    const onReason = vi.fn();
    const tree = DismissControlView(props({ draft: draft({ reason: "Got a rejection" }), onReason }));
    const input = findOne(tree, (el) => el.type === "input" && el.props.name === "reason");
    expect(input.props.value).toBe("Got a rejection");
    (input.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Got a rejection by email" } });
    expect(onReason).toHaveBeenCalledWith("Got a rejection by email");
  });

  it("offers 'Also mark as ...', ticked, when a preset is picked and the move is allowed from the job's status", () => {
    const html = markup({ draft: draft({ preset: "rejected", mark: true, reason: "Got a rejection" }) });
    expect(checkbox(html)).toContain('checked=""');
    expect(html).toMatch(/Also mark as rejected/);
    // the label is the manager's own word for the status
    expect(markup({ draft: draft({ preset: "no-response", mark: true }) })).toContain("Also mark as no reply");
  });

  it("shows no checkbox without a preset, for a move the status does not allow, or when snoozing", () => {
    expect(checkbox(markup())).toBe("");
    expect(checkbox(markup({ status: "pursue", draft: draft({ preset: "rejected", reason: "Got a rejection" }) }))).toBe(""); // pursue -> rejected is refused by jf
    expect(checkbox(markup({ status: "screen", draft: draft({ preset: "no-response", reason: "No response" }) }))).toBe(""); // screen -> ghosted is refused
    expect(checkbox(markup({ mode: "snooze", draft: draft({ preset: "rejected", mark: true, reason: "Got a rejection" }) }))).toBe("");
    // the reason is still filled
    expect(markup({ status: "pursue", draft: draft({ preset: "rejected", reason: "Got a rejection" }) })).toContain('value="Got a rejection"');
  });

  it("an unticked box leaves Save as Save; a ticked one says what Save also does", () => {
    const unticked = markup({ draft: draft({ preset: "rejected", mark: false, reason: "x" }) });
    expect(checkbox(unticked)).not.toContain("checked");
    expect(unticked).toContain(">Save<");
    const ticked = markup({ draft: draft({ preset: "rejected", mark: true, reason: "x" }) });
    expect(ticked).toContain(">Dismiss and mark rejected<");
    expect(ticked).not.toContain(">Save<");
  });

  it("ticking and unticking the box reports the new state", () => {
    const onMark = vi.fn();
    const box = findOne(DismissControlView(props({ onMark, draft: draft({ preset: "rejected", mark: true, reason: "x" }) })), (el) => el.props.type === "checkbox");
    (box.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: false } });
    expect(onMark).toHaveBeenCalledWith(false);
  });

  it("says in one sentence that rejected and withdrawn are final, and says nothing for no reply", () => {
    expect(markup({ draft: draft({ preset: "rejected", mark: true, reason: "x" }) })).toContain("Rejected is final: it cannot be changed back.");
    expect(markup({ status: "screen", draft: draft({ preset: "withdrawn", mark: true, reason: "x" }) })).toContain("Withdrawn is final: it cannot be changed back.");
    expect(markup({ draft: draft({ preset: "no-response", mark: true, reason: "x" }) })).not.toContain("is final");
    // unticked, nothing will change, so nothing to warn about
    expect(markup({ draft: draft({ preset: "rejected", mark: false, reason: "x" }) })).not.toContain("is final");
  });

  it("after a handoff the box is unticked and the claim's note sits next to it, linked to the checkbox", () => {
    const html = markup({ draft: draft({ preset: "rejected", mark: false, claimed: true, reason: "Got a rejection" }) });
    expect(checkbox(html)).not.toContain("checked");
    expect(html).toContain(EMAIL_CLAIM_NOTE);
    expect(html).toContain(">Save<"); // nothing will change until the box is ticked
    const note = html.match(/<p[^>]*\sid="([^"]+)"[^>]*>Claude reported this/)?.[1];
    expect(note).toBe("d-claim");
    expect(checkbox(html)).toContain('aria-describedby="d-claim"');
    // a chip that Jordan pressed carries no such note
    expect(markup({ draft: draft({ preset: "rejected", mark: true, reason: "x" }) })).not.toContain(EMAIL_CLAIM_NOTE);
  });

  it("links the final note to the checkbox, and uses a checkbox class, not the radio one", () => {
    const html = markup({ draft: draft({ preset: "rejected", mark: true, reason: "x" }) });
    expect(checkbox(html)).toContain('aria-describedby="d-final"');
    expect(html).toMatch(/<p[^>]*id="d-final"[^>]*>Rejected is final/);
    const label = html.match(/<label[^>]*>(?=<input[^>]*type="checkbox")/)?.[0] ?? "";
    expect(label).toContain('class="lm-check"');
    expect(label).not.toContain("lm-radio");
    // no note, nothing to describe
    expect(checkbox(markup({ draft: draft({ preset: "no-response", mark: true, reason: "x" }) }))).not.toContain("aria-describedby");
  });

  it("after a half-done save, the stage box and Save are disabled, and Cancel is not", () => {
    const tree = DismissControlView(props({ partial: true, draft: draft({ preset: "rejected", mark: true, reason: "x" }) }));
    expect(findOne(tree, (el) => el.props.type === "checkbox").props.disabled).toBe(true);
    expect(findOne(tree, (el) => el.type === "button" && el.props.type === "submit").props.disabled).toBe(true);
    expect(findOne(tree, (el) => el.type === "button" && el.props.children === "Cancel").props.disabled).toBeFalsy();
    const clean = DismissControlView(props({ draft: draft({ preset: "rejected", mark: true, reason: "x" }) }));
    expect(findOne(clean, (el) => el.props.type === "checkbox").props.disabled).toBeFalsy();
  });

  it("hands the Reason input a ref, so a handoff can move focus there", () => {
    const reasonRef = { current: null };
    const input = findOne(DismissControlView(props({ reasonRef })), (el) => el.type === "input" && el.props.name === "reason");
    expect(input.props.ref).toBe(reasonRef);
  });

  it("dismissSubmit sends the stage with the dismissal when one is given, and only the dismissal otherwise; a snooze never moves the stage", () => {
    const send = vi.fn();
    const run = (fields: Record<string, string>, status: string | null) =>
      dismissSubmit(JOB, send, status)(fieldsSubmit(fields).event as unknown as FormEvent<HTMLFormElement>);
    run({ reason: "Got a rejection", mode: "dismiss", to: "" }, "rejected");
    expect(send).toHaveBeenLastCalledWith({ action: "dismiss-and-set-status", job: JOB, reason: "Got a rejection", status: "rejected" });
    run({ reason: "Got a rejection", mode: "dismiss", to: "" }, null);
    expect(send).toHaveBeenLastCalledWith({ action: "dismiss", job: JOB, reason: "Got a rejection" });
    run({ reason: "later", mode: "snooze", to: "2026-11-01" }, "rejected");
    expect(send).toHaveBeenLastCalledWith({ action: "snooze", job: JOB, to: "2026-11-01", reason: "later" });
    run({ reason: "  ", mode: "dismiss", to: "" }, "rejected");
    expect(send).toHaveBeenCalledTimes(3); // no reason, nothing sent
  });
});

describe("Undo on the dismissed fold", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: JOB, company: "Acme", kind: "dismissed" as const, action: "follow up", reason: "closed", date: "2026-10-20", to_due: null, index: 4, undone: false, can_undo: true, ...over,
  });
  const undo = (r: ReturnType<typeof row>, over: { onUndo?: () => void; pending?: boolean } = {}) =>
    DismissedUndoView({ row: r, pending: over.pending ?? false, onUndo: over.onUndo ?? (() => undefined) });

  it("shows an Undo button named for the company and the date, for a row that can be undone", () => {
    const html = renderToStaticMarkup(<>{undo(row())}</>);
    expect(html).toMatch(/<button[^>]*aria-label="Undo dismissal of Acme, 20 Oct"[^>]*>Undo<\/button>/);
    expect(renderToStaticMarkup(<>{undo(row({ kind: "snoozed" }))}</>)).toContain('aria-label="Undo snooze of Acme, 20 Oct"');
  });

  it("gates on can_undo: a row that cannot be undone, or is already undone, gets no Undo", () => {
    expect(undo(row({ can_undo: false }))).toBeNull();
    expect(undo(row({ undone: true }))).toBeNull();
    // a hosted-style row (no can_undo in the data) never offers one
    const [hosted] = dismissedRows([{ id: JOB, company: "Acme", history: [{ date: "2026-10-20", kind: "dismissed", via: "manager" }] }]);
    expect(hosted.can_undo).toBe(false);
    expect(undo(hosted as ReturnType<typeof row>)).toBeNull();
  });

  it("sends the entry's stored position, never the array position", () => {
    const onUndo = vi.fn();
    const [stored] = dismissedRows([{ id: JOB, company: "Acme", history: [
      { date: "2026-10-01", kind: "status", via: "cli", to: "applied" },
      { date: "2026-10-20", kind: "dismissed", via: "manager", index: 7, can_undo: true },
    ] }]);
    expect(stored.index).toBe(7);
    const button = findOne(undo(stored as ReturnType<typeof row>, { onUndo }), (el) => el.type === "button");
    (button.props.onClick as () => void)();
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(undoPayload(JOB, stored.index)).toEqual({ action: "undo-history", job: JOB, ref: 7 });
  });

  it("a pending save disables the button", () => {
    expect(findOne(undo(row(), { pending: true }), (el) => el.type === "button").props.disabled).toBe(true);
  });
});

describe("Dismiss form styling and its result line (the stylesheets are checked as text)", () => {
  const site = readFileSync(join(import.meta.dirname, "..", "..", "site", "app", "globals.css"), "utf8");
  const local = readFileSync(join(import.meta.dirname, "..", "app", "local.css"), "utf8");
  const lineWith = (css: string, needle: string): string => css.split("\n").find((l) => l.includes(needle)) ?? "";

  it("the full-width field rule skips radios and checkboxes, which get their own small size", () => {
    const field = lineWith(site, ".mc :is(input");
    expect(field).toContain('input:not([type="radio"], [type="checkbox"])');
    expect(field).toContain("width: 100%");
    expect(lineWith(site, '.mc input[type="radio"]')).toMatch(/width:\s*1\.15em[^}]*height:\s*1\.15em/);
  });

  it("an undone row strikes the reminder text only, never the company name", () => {
    const strike = lineWith(site, ".dismissed > li[data-undone");
    expect(strike).toContain("text-decoration: line-through");
    expect(strike).toContain(".dismissed-meta > span");
    expect(strike).not.toContain(".dismissed-company");
  });

  it("the per-row result has its own non-sticky class, and the Dismiss form and Undo use it", () => {
    expect(local).toMatch(/\.lm-outcome\.lm-outcome-row\s*\{[^}]*position:\s*static/);
    const error = { tone: "error" as const, text: ["Could not dismiss."] };
    expect(markup({ outcome: error })).toContain('class="lm-outcome lm-outcome-row"');
    expect(renderToStaticMarkup(<ActionOutcomeView outcome={error} />)).toContain('class="lm-outcome"');
    expect(renderToStaticMarkup(<ActionOutcomeView outcome={error} inline />)).toContain('class="lm-outcome lm-outcome-row"');
  });
});
