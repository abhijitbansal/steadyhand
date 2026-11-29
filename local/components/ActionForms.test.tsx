import type { FormEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ActionOutcome, ActionPanel, ActionScope, FOLLOW_UP_BUTTONS_HINT, FOLLOW_UP_HELP, LinkForm, MESSAGE_HELP, MoreActions, NextActionFormView, StatusFormView,
  type NextActionViewProps,
} from "@local/components/ActionForms";
import { fieldsSubmit, findAll } from "@local/components/tree-support";
import { NEXT_DUE_HINT, NEXT_DUE_PAST_HINT, reminderSubmit } from "@local/lib/reminder-form";
import { ActionOutcomeView } from "@local/components/action-scope";
import { ENUMS } from "@local/lib/stages-fixture";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

const job = { id: "2026-10-12-acme-ai-vp-engineering", company: "Acme", status: "applied", next_action: "follow up", next_action_due: "2026-10-28", apply_url: "https://jobs.example.com/acme/1" };
const enums = { ...ENUMS, statuses: ["applied", "screen"], channels: ["email", "phone"], apply_methods: ["ats", "referral"] };

const html = (node: React.ReactNode) => renderToStaticMarkup(<ActionScope csrf="csrf-value">{node}</ActionScope>);

describe("More section", () => {
  const more = html(<MoreActions job={job} enums={enums} today="2026-10-25" followUpDue="2026-11-01" />);

  it("is collapsed and holds the reminder, the advanced status and the hand-entered message", () => {
    expect(more).toMatch(/<details class="lm-more"[^>]*><summary>More<\/summary>/);
    expect(more).not.toMatch(/<details[^>]*\sopen/);
    expect(more).toContain("Follow-up reminder");
    expect(more).toContain("Add a message by hand");
    expect(more).toContain("Set status by hand");
  });

  it("the raw status select sits in a second collapsed level, with the apply method", () => {
    expect(more).toMatch(/<details class="lm-advanced"[^>]*><summary>Advanced: set the status or apply method by hand<\/summary>/);
    const advanced = more.slice(more.indexOf('class="lm-advanced"'));
    expect(advanced).toContain('name="applyMethod"');
    expect(advanced).toContain('<option value="screen">screen</option>');
  });

  it("explains the reminder and the hand-entered message in one line each", () => {
    expect(more).toContain(FOLLOW_UP_HELP);
    expect(FOLLOW_UP_HELP).toBe("A note and date to remind you to follow up. Set automatically 7 days after you apply.");
    expect(more).toContain(MESSAGE_HELP);
  });

  it("uses the new names and none of the old confusing ones", () => {
    for (const old of ["Log a response", "Log response", "Save next action", "Set status</h3>", ">Next action<"]) expect(more).not.toContain(old);
    expect(more).toContain("Save reminder");
    expect(more).toContain("Mark followed up");
    expect(more).toContain("Add message");
  });

  it("keeps every action's form fields, so the behaviour is unchanged", () => {
    for (const name of ['name="nextAction"', 'name="due"', 'name="direction"', 'name="channel"', 'name="date"', 'name="counterpart"', 'name="subject"', 'name="body"', 'name="status"']) {
      expect(more).toContain(name);
    }
    expect(more).toContain('value="mark-followed-up"');
    expect(more).toContain('value="update-next-action"');
  });
});

describe("one result line for the whole scope", () => {
  it("renders a single action-outcome live region however many forms share the scope", () => {
    const page = html(
      <>
        <LinkForm job={job} />
        <MoreActions job={job} enums={enums} today="2026-10-25" followUpDue="2026-11-01" />
        <ActionOutcome />
      </>,
    );
    expect(page.match(/data-testid="action-outcome"/g)).toHaveLength(1);
    expect(page).toContain("Application link");
  });

  it("the application link form has no heading of its own (the section title and the field label name it)", () => {
    const page = html(<><LinkForm job={job} /><ActionOutcome /></>);
    expect(page).toContain('aria-label="Application link"');
    expect(page).not.toMatch(/<h3[^>]*>Application link/);
    expect(page.match(/Application link/g)).toHaveLength(2); // the form's name and the field label
  });

  it("the link form shows a prompt line and, with no stored link, pre-fills a suggestion; a stored link wins", () => {
    const none = { ...job, apply_url: null };
    const open = html(<LinkForm job={none} prompt="Paste it." suggested="https://found.example.test/a" />);
    expect(open).toContain("Paste it.");
    expect(open).toContain('value="https://found.example.test/a"');
    expect(html(<LinkForm job={job} suggested="https://found.example.test/a" />)).toContain(`value="${job.apply_url}"`);
    expect(html(<LinkForm job={none} />)).not.toContain("lm-hint");
  });

  it("a form outside a scope fails loudly instead of posting nowhere", () => {
    expect(() => renderToStaticMarkup(<LinkForm job={job} />)).toThrow(/ActionScope/);
  });
});

describe("the follow-up reminder form", () => {
  const OVERDUE = "2026-10-20";
  const overdue = { ...job, next_action_due: OVERDUE };
  const NEXT_DUE = "2026-11-01"; // today + 7
  const tree = (over: Partial<NextActionViewProps> = {}) =>
    NextActionFormView({ job: overdue, nextDue: NEXT_DUE, today: "2026-10-25", pending: false, idPrefix: "n", onNextDue: () => undefined, onSubmit: () => undefined, ...over });
  const markup = (over: Partial<NextActionViewProps> = {}) => renderToStaticMarkup(tree(over));

  it("NextActionForm no longer says Mark followed up saves the text", () => {
    const html = markup();
    expect(html).not.toContain("saves the text");
    expect(html).not.toContain("text and date above");
    expect(html).toContain(FOLLOW_UP_BUTTONS_HINT);
    expect(FOLLOW_UP_BUTTONS_HINT).toBe(
      "Mark followed up records that you followed up and sets the next reminder to the date on the right (7 days from today unless you change it). Save reminder only changes the text and the due date.",
    );
  });

  it("has a Due field (the stored date) and a Next reminder field that starts at today plus 7, with an optional note", () => {
    const html = markup();
    expect(html).toMatch(/name="due"[^>]*value="2026-10-20"/);
    expect(html).toContain("Next reminder after following up");
    expect(html).toMatch(/name="nextDue"[^>]*value="2026-11-01"/);
    expect(html).toContain("How did you follow up?");
    expect(html).toMatch(/name="note"[^>]*maxLength="300"|maxLength="300"[^>]*name="note"/);
    expect(html).not.toMatch(/name="note"[^>]*required/);
  });

  it("offers the three quick picks next to the next-reminder date, and a pick sets that date to today plus 3, 7 and 14 days", () => {
    const picked: string[] = [];
    const t = tree({ onNextDue: (d) => picked.push(d) });
    const buttons = findAll(t, (el) => el.type === "button" && typeof el.props["data-pick"] === "string");
    expect(buttons.map((b) => b.props.children)).toEqual(["+3 days", "+1 week", "+2 weeks"]);
    for (const b of buttons) (b.props.onClick as () => void)();
    expect(picked).toEqual(["2026-10-28", "2026-11-01", "2026-11-08"]);
    for (const b of buttons) expect(b.props.type).toBe("button"); // a pick never submits the form
  });

  const submit = (fields: Record<string, string>, submitter: string, onSend = vi.fn()) => {
    const handler = reminderSubmit(overdue.id, onSend);
    const { event, prevented } = fieldsSubmit(fields, submitter);
    handler(event as unknown as FormEvent<HTMLFormElement>);
    return { onSend, prevented };
  };
  const FIELDS = { nextAction: "follow up", due: OVERDUE, nextDue: NEXT_DUE, note: "" };

  it("Mark followed up sends the next-reminder date, which defaults to today plus 7, not the overdue due date", () => {
    // regression: the button sent `due`, the overdue date, so the reminder stayed overdue
    const { onSend, prevented } = submit(FIELDS, "mark-followed-up");
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith({ action: "mark-followed-up", job: overdue.id, due: NEXT_DUE });
    expect(prevented.count).toBe(1);
  });

  it("Mark followed up carries the note when one was typed", () => {
    const { onSend } = submit({ ...FIELDS, nextDue: "2026-11-08", note: "Emailed Dana" }, "mark-followed-up");
    expect(onSend).toHaveBeenCalledWith({ action: "mark-followed-up", job: overdue.id, due: "2026-11-08", note: "Emailed Dana" });
  });

  it("Save reminder sends the text and the Due date and ignores the next-reminder date and the note", () => {
    const { onSend } = submit({ ...FIELDS, nextAction: "Ping the team", due: "2026-10-30", nextDue: "2026-12-01", note: "x" }, "update-next-action");
    expect(onSend).toHaveBeenCalledWith({ action: "update-next-action", job: overdue.id, nextAction: "Ping the team", due: "2026-10-30" });
  });

  it("an unknown submitter is a plain Save reminder, never a follow-up record", () => {
    const { onSend } = submit(FIELDS, "something-else");
    expect(onSend.mock.calls[0][0]).toMatchObject({ action: "update-next-action" });
  });

  it("Mark followed up skips the browser check of the reminder text and Due date it ignores; Save reminder keeps it", () => {
    // regression: the required reminder/due inputs blocked Mark followed up while they were blank
    const buttons = findAll(tree(), (el) => el.type === "button" && typeof el.props.value === "string");
    const byValue = (value: string) => buttons.find((b) => b.props.value === value);
    expect(byValue("mark-followed-up")?.props.formNoValidate).toBe(true);
    expect(byValue("update-next-action")?.props.formNoValidate).toBeUndefined();
    expect(markup()).toMatch(/<button[^>]*value="mark-followed-up"[^>]*formNoValidate/);
    expect(markup()).toMatch(/name="nextAction"[^>]*required|required[^>]*name="nextAction"/);
  });

  const hinted = (fields: Record<string, string>, today = "2026-10-25") => {
    const onSend = vi.fn();
    const onHint = vi.fn();
    const { event, prevented } = fieldsSubmit(fields, "mark-followed-up");
    reminderSubmit(overdue.id, onSend, { today, onHint })(event as unknown as FormEvent<HTMLFormElement>);
    return { onSend, onHint, prevented };
  };

  it("Mark followed up with a blank next-reminder date sends nothing and says why", () => {
    // regression: a blank date went to the server and came back as a raw 400
    for (const blank of ["", "   "]) {
      const { onSend, onHint, prevented } = hinted({ ...FIELDS, nextDue: blank });
      expect(onSend).not.toHaveBeenCalled();
      expect(onHint).toHaveBeenCalledExactlyOnceWith(NEXT_DUE_HINT);
      expect(prevented.count).toBe(1);
    }
  });

  it("Mark followed up with a next-reminder date before today sends nothing (the min the browser no longer checks)", () => {
    const { onSend, onHint } = hinted({ ...FIELDS, nextDue: "2026-10-24" });
    expect(onSend).not.toHaveBeenCalled();
    expect(onHint).toHaveBeenCalledExactlyOnceWith(NEXT_DUE_PAST_HINT);
  });

  it("a valid next-reminder date sends and clears the hint", () => {
    const { onSend, onHint } = hinted({ ...FIELDS, nextDue: "2026-10-25" });
    expect(onSend).toHaveBeenCalledExactlyOnceWith({ action: "mark-followed-up", job: overdue.id, due: "2026-10-25" });
    expect(onHint).toHaveBeenCalledExactlyOnceWith("");
  });

  it("Save reminder ignores a blank next-reminder date", () => {
    const onSend = vi.fn();
    const { event } = fieldsSubmit({ ...FIELDS, nextDue: "" }, "update-next-action");
    reminderSubmit(overdue.id, onSend, { today: "2026-10-25", onHint: () => undefined })(event as unknown as FormEvent<HTMLFormElement>);
    expect(onSend.mock.calls[0][0]).toMatchObject({ action: "update-next-action" });
  });

  it("shows the hint under the buttons as an alert, and nothing when there is none", () => {
    expect(markup({ hint: NEXT_DUE_HINT })).toMatch(/role="alert"[^>]*>Pick the date/);
    expect(markup()).not.toContain('role="alert"');
  });
});

describe("job list panel", () => {
  const panel = renderToStaticMarkup(
    <ActionPanel csrf="c" job={job} enums={enums} today="2026-10-25" followUpDue="2026-11-01" sections={["stage", "next", "advanced"]} />,
  );

  it("offers the stage control and the reminder, with its own result line", () => {
    expect(panel).toContain('data-testid="stage-control"');
    expect(panel).toContain("Follow-up reminder");
    expect(panel.match(/data-testid="action-outcome"/g)).toHaveLength(1);
  });

  it("keeps the raw status and the apply method one collapsed click away, as before the stage control", () => {
    expect(panel).toMatch(/<details class="lm-advanced"[^>]*><summary>Advanced: set the status or apply method by hand<\/summary>/);
    expect(panel).not.toMatch(/<details class="lm-advanced"[^>]*\sopen/);
    const advanced = panel.slice(panel.indexOf('class="lm-advanced"'));
    expect(advanced).toContain("Set status by hand");
    expect(advanced).toContain('name="applyMethod"');
    expect(advanced).toContain('<option value="referral">referral</option>');
  });

  it("without the advanced section the panel has no raw status form", () => {
    const quiet = renderToStaticMarkup(<ActionPanel csrf="c" job={job} enums={enums} today="2026-10-25" followUpDue="2026-11-01" sections={["stage", "next"]} />);
    expect(quiet).not.toContain("Set status");
  });
});

describe("the by-hand status form warns before it skips a step", () => {
  const stageEnums = { ...ENUMS, apply_methods: ["ats", "referral"] };
  const form = (status: string, chosen: string) =>
    renderToStaticMarkup(<StatusFormView job={{ ...job, status }} enums={stageEnums} chosen={chosen} pending={false} idPrefix="f" onChoose={() => undefined} onSubmit={() => undefined} />);

  it("shows no note while the current status is picked, or a move that skips nothing", () => {
    expect(form("tailored", "tailored")).not.toContain("bypass-note");
    expect(form("pursue", "skip")).not.toContain("bypass-note");
  });

  it("says the application record is skipped when a pursuing job is set to applied, tailored or screen by hand, and ties the note to the select", () => {
    for (const [status, chosen] of [["tailored", "applied"], ["pursue", "tailored"], ["tailored", "screen"]]) {
      const markup = form(status, chosen);
      expect(markup, `${status} -> ${chosen}`).toContain('data-testid="bypass-note"');
      expect(markup).toContain("the application record is skipped");
      expect(markup).toContain('aria-describedby="f-note"');
      expect(markup).toContain('id="f-note"');
    }
  });

  it("a found job set to scored by hand is told scoring is skipped", () => {
    expect(form("found", "scored")).toContain("scoring is skipped");
  });

  it("the select shows the picked status and the apply method starts unchanged", () => {
    const markup = form("pursue", "skip");
    expect(markup).toMatch(/<option value="skip" selected="">skip<\/option>/);
    expect(markup).toMatch(/<option value="" selected="">\(unchanged\)<\/option>|<option value="">\(unchanged\)<\/option>/);
  });
});

describe("one result line, two live regions, nothing announced twice", () => {
  const view = (outcome: Parameters<typeof ActionOutcomeView>[0]["outcome"]) => renderToStaticMarkup(<ActionOutcomeView outcome={outcome} />);

  it("has a polite status region and an assertive alert region, and no aria-live wrapper around either", () => {
    const empty = view(null);
    expect(empty).toContain('role="status"');
    expect(empty).toContain('role="alert"');
    expect(empty).not.toContain("aria-live");
    expect(empty).not.toContain("data-tone");
  });

  it("a saved result goes to the status region only", () => {
    const html = view({ tone: "ok", text: ["Saved."] });
    expect(html).toMatch(/<div role="status"><div data-tone="ok">.*Saved\./);
    expect(html).toContain('<div role="alert"></div>');
  });

  it("an error and a warning go to the alert region only", () => {
    const error = view({ tone: "error", text: ["Refused."] });
    expect(error).toContain('<div role="status"></div>');
    expect(error).toMatch(/<div role="alert"><div data-tone="error">.*Refused\./);
    const warn = view({ tone: "warn", text: ["validate reported problems"] });
    expect(warn).toContain('<div role="status"></div>');
    expect(warn).toMatch(/<div role="alert"><div data-tone="warn" data-testid="validate-warning">/);
  });
});
