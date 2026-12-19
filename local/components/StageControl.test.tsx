import type { FormEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { StageControlView, chosenStatus, moveAndClear } from "@local/components/StageControl";
import { findAll, findOne, statusSubmit } from "@local/components/tree-support";
import { ENUMS } from "@local/lib/stages-fixture";

const render = (status: string, pending = false) => renderToStaticMarkup(<StageControlView status={status} enums={ENUMS} pending={pending} onMove={() => undefined} />);

describe("stage control markup", () => {
  it("shows the five stages with the current one marked, and the raw status as detail", () => {
    const html = render("tailored");
    for (const label of ["Found", "Pursuing", "Applied", "Interviewing", "Closed"]) expect(html).toContain(`>${label}<`);
    expect(html).toMatch(/data-state="current" aria-current="step">Pursuing</);
    expect(html).toMatch(/data-state="past"[^>]*>Found</);
    expect(html).toContain("<strong>tailored</strong>");
  });

  it("tells assistive tech which stages are done, current and not reached, in text and not by colour", () => {
    const html = render("applied");
    expect(html).toContain('>Found<span class="lm-sr"> (done)</span>');
    expect(html).toContain('>Pursuing<span class="lm-sr"> (done)</span>');
    expect(html).toContain('>Applied<span class="lm-sr"> (current stage)</span>');
    expect(html).toContain('>Closed<span class="lm-sr"> (not reached)</span>');
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
  });

  it("shows no reply and Offer as the status detail", () => {
    expect(render("ghosted")).toContain("<strong>no reply</strong>");
    expect(render("offer")).toContain("<strong>Offer</strong>");
  });

  it("scored: one primary button, Move to Pursuing, enabled", () => {
    const html = render("scored");
    expect(html).toMatch(/data-testid="stage-next"[^>]*>Move to Pursuing</);
    expect(html).not.toMatch(/data-testid="stage-next"[^>]*disabled/);
    expect(html).not.toContain("aria-disabled");
  });

  it("found: the primary button is unavailable, says why, and the reason is tied to it", () => {
    const html = render("found");
    expect(html).toContain("Score it first.");
    const button = html.match(/<button[^>]*data-testid="stage-next"[^>]*>/)?.[0] ?? "";
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toMatch(/\sdisabled(=|\s|>)/); // stays focusable so a keyboard user reaches the reason
    const describedBy = button.match(/aria-describedby="([^"]+)"/)?.[1] ?? "";
    expect(describedBy).not.toBe("");
    expect(html).toContain(`id="${describedBy}"`);
  });

  it("pursuing: unavailable, pointing at the panel, and the menu offers only skip and withdrawn", () => {
    const html = render("tailored");
    expect(html).toMatch(/<button[^>]*data-testid="stage-next" aria-disabled="true"/);
    expect(html).toContain("Approve the documents first. Once the job is tailored, record the application from the panel after you submit it, or with Record application, which shows here once the job is tailored.");
    expect(html).not.toContain('value="applied"');
    expect(html).not.toContain('value="screen"');
    expect(html).not.toContain('value="tailored"');
    const pursue = render("pursue");
    expect(pursue).toContain('<option value="skip">');
    expect(pursue).toContain('<option value="withdrawn">');
    expect(pursue).not.toContain('value="screen"');
    expect(pursue).not.toContain('value="tailored"');
  });

  it("tailored with the record form: the form stands in for the dead Move button, above the comment box", () => {
    const html = renderToStaticMarkup(<StageControlView status="tailored" enums={ENUMS} pending={false} onMove={() => undefined} record={<div data-testid="the-record" />} />);
    expect(html).toContain('data-testid="the-record"');
    expect(html).not.toContain("stage-next");
    expect(html).not.toContain("Approve the documents first.");
    expect(html.indexOf("the-record")).toBeLessThan(html.indexOf("stage-note"));
    expect(html).not.toContain('value="applied"');
  });

  it("pursue keeps the unavailable button and its reason even with a record slot", () => {
    const html = renderToStaticMarkup(<StageControlView status="pursue" enums={ENUMS} pending={false} onMove={() => undefined} record={null} />);
    expect(html).toMatch(/data-testid="stage-next" aria-disabled="true"/);
    expect(html).toContain("Approve the documents first.");
  });

  it("the record slot stays in place after the move to applied, so its Recorded answer survives the page refresh", () => {
    const html = renderToStaticMarkup(<StageControlView status="applied" enums={ENUMS} pending={false} onMove={() => undefined} record={<p data-testid="the-record">Recorded.</p>} />);
    expect(html).toContain("Recorded.");
    expect(html).toContain("stage-next");
  });

  it("interviewing: a close menu with no default option selected and only the allowed closing statuses", () => {
    const html = render("offer");
    expect(html).toContain('data-testid="stage-close"');
    expect(html).toMatch(/<option value="" disabled="" selected="">Choose how it ended/);
    for (const status of ["accepted", "declined", "withdrawn"]) expect(html).toContain(`<option value="${status}">`);
    expect(html).not.toContain('<option value="rejected">');
  });

  it("closed: says so and offers no primary move", () => {
    const html = render("rejected");
    expect(html).toContain("This job is closed.");
    expect(html).not.toContain("stage-next");
    expect(html).not.toContain("stage-change"); // nothing is allowed after rejected
  });

  it("a skipped job can be reopened from the quiet menu", () => {
    const html = render("skip");
    expect(html).toContain("Change stage");
    expect(html).toContain('<option value="pursue">');
  });

  it("the change menu is collapsed and groups the options by stage", () => {
    const html = render("interview");
    expect(html).toMatch(/<details class="lm-change"[^>]*>/);
    expect(html).not.toMatch(/<details[^>]*open/);
    expect(html).toContain('<optgroup label="Interviewing">');
    expect(html).toContain('<optgroup label="Closed">');
  });

  it("an unknown status shows its raw name, marks no stage as current, offers no move and does not throw", () => {
    const html = render("mystery");
    expect(html).toContain("Unknown status: <strong>mystery</strong>");
    expect(html).toMatch(/<button[^>]*data-testid="stage-next" aria-disabled="true"/);
    expect(html).not.toContain("stage-change");
    expect(html).not.toContain("aria-current");
    expect(html).not.toContain("(current stage)");
    expect(html).not.toContain('data-state="current"');
  });

  it("while an action is pending the enabled buttons are disabled", () => {
    expect(render("scored", true)).toMatch(/data-testid="stage-next" disabled/);
    expect(render("offer", true)).toMatch(/<button[^>]*data-testid="stage-next" disabled/);
    expect(render("applied", true)).toMatch(/<button type="submit" disabled="">Change</);
  });

  it("two controls on one page get different ids", () => {
    const a = renderToStaticMarkup(<StageControlView status="found" enums={ENUMS} pending={false} onMove={() => undefined} idPrefix="a" />);
    const b = renderToStaticMarkup(<StageControlView status="found" enums={ENUMS} pending={false} onMove={() => undefined} idPrefix="b" />);
    expect(a).toContain('id="a-reason"');
    expect(b).toContain('id="b-reason"');
  });
});

describe("stage control interaction", () => {
  const view = (status: string, pending = false, note = "") => {
    const onMove = vi.fn();
    return { onMove, tree: StageControlView({ status, enums: ENUMS, pending, onMove, note, onNote: () => undefined }) };
  };
  const formNamed = (tree: ReturnType<typeof StageControlView>, name: string) => findOne(tree, (el) => el.type === "form" && el.props["aria-label"] === name);
  const submit = (form: ReturnType<typeof findOne>, value: string) => {
    const { event, prevented } = statusSubmit(value);
    (form.props.onSubmit as (e: FormEvent<HTMLFormElement>) => void)(event as unknown as FormEvent<HTMLFormElement>);
    return prevented.count;
  };

  it("set path: pressing Move to Pursuing moves to pursue, once", () => {
    const { onMove, tree } = view("scored");
    const button = findOne(tree, (el) => el.props["data-testid"] === "stage-next");
    (button.props.onClick as () => void)();
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("pursue");
  });

  it("set path: a pending action disables the button", () => {
    const { tree } = view("scored", true);
    expect(findOne(tree, (el) => el.props["data-testid"] === "stage-next").props.disabled).toBe(true);
  });

  it("unavailable path: the button has no handler and is not disabled, so nothing can move", () => {
    for (const status of ["found", "pursue", "tailored", "mystery"]) {
      const { onMove, tree } = view(status);
      const button = findOne(tree, (el) => el.props["data-testid"] === "stage-next");
      expect(button.props.onClick, status).toBeUndefined();
      expect(button.props["aria-disabled"], status).toBe("true");
      expect(button.props.disabled, status).toBeUndefined();
      expect(onMove).not.toHaveBeenCalled();
    }
  });

  it("menu path: choosing a closing status moves to it", () => {
    const { onMove, tree } = view("offer");
    const prevented = submit(formNamed(tree, "Close this job"), "declined");
    expect(prevented).toBe(1);
    expect(onMove).toHaveBeenCalledExactlyOnceWith("declined");
  });

  it("menu path: an empty select sends nothing", () => {
    const { onMove, tree } = view("offer");
    const prevented = submit(formNamed(tree, "Close this job"), "");
    expect(prevented).toBe(1); // the browser's own submit is still stopped
    expect(onMove).not.toHaveBeenCalled();
  });

  it("change path: choosing a stage moves to it", () => {
    const { onMove, tree } = view("applied");
    submit(formNamed(tree, "Change stage"), "ghosted");
    expect(onMove).toHaveBeenCalledExactlyOnceWith("ghosted");
  });

  it("change path: an empty select sends nothing", () => {
    const { onMove, tree } = view("applied");
    const prevented = submit(formNamed(tree, "Change stage"), "");
    expect(prevented).toBe(1);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("every control that can send is a form submit or a button; no other element carries a handler", () => {
    const { tree } = view("offer");
    const handlers = findAll(tree, (el) => typeof el.props.onClick === "function" || typeof el.props.onSubmit === "function" || typeof el.props.onChange === "function");
    expect(handlers.map((el) => el.type)).toEqual(["input", "form", "form"]); // the comment box, then the two menus
  });

  it("chosenStatus reads the status field, tolerates a missing one and always stops the browser's submit", () => {
    const { event, prevented } = statusSubmit("offer");
    expect(chosenStatus(event as unknown as FormEvent<HTMLFormElement>)).toBe("offer");
    expect(prevented.count).toBe(1);
    const none = { preventDefault: () => undefined, currentTarget: { elements: { namedItem: () => null } } };
    expect(chosenStatus(none as unknown as FormEvent<HTMLFormElement>)).toBe("");
  });

  it("the comment box is one line, capped at 300, labelled, and sits above the primary button and the menu", () => {
    const html = renderToStaticMarkup(<StageControlView status="scored" enums={ENUMS} pending={false} onMove={() => undefined} note="" onNote={() => undefined} />);
    expect(html).toMatch(/<input[^>]*data-testid="stage-note"[^>]*>/);
    const input = html.match(/<input[^>]*data-testid="stage-note"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('type="text"');
    expect(input).toMatch(/maxLength="300"/);
    expect(html).toContain("Comment (optional)");
    expect(html.indexOf("stage-note")).toBeLessThan(html.indexOf("stage-next"));
    expect(html.indexOf("stage-note")).toBeLessThan(html.indexOf("stage-change"));
    expect(input).toMatch(/id="stage-note"/);
    expect(html).toMatch(/<label[^>]*for="stage-note"/);
  });

  it("the comment box is absent when no move is possible", () => {
    for (const status of ["rejected", "mystery"]) expect(render(status), status).not.toContain("stage-note");
  });

  it("typing in the comment box reports the text", () => {
    const typed: string[] = [];
    const tree = StageControlView({ status: "scored", enums: ENUMS, pending: false, onMove: () => undefined, note: "", onNote: (n) => typed.push(n) });
    const input = findOne(tree, (el) => el.props["data-testid"] === "stage-note");
    (input.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "called Dana" } });
    expect(typed).toEqual(["called Dana"]);
  });

  it("the primary move sends the comment with it, and nothing extra when the box is blank", () => {
    const withNote = view("scored", false, "Spoke with Dana");
    (findOne(withNote.tree, (el) => el.props["data-testid"] === "stage-next").props.onClick as () => void)();
    expect(withNote.onMove).toHaveBeenCalledExactlyOnceWith("pursue", "Spoke with Dana");
    const blank = view("scored", false, "   ");
    (findOne(blank.tree, (el) => el.props["data-testid"] === "stage-next").props.onClick as () => void)();
    expect(blank.onMove).toHaveBeenCalledExactlyOnceWith("pursue");
  });

  it("both menus send the comment with the move", () => {
    const close = view("offer", false, "Took another offer");
    submit(formNamed(close.tree, "Close this job"), "declined");
    expect(close.onMove).toHaveBeenCalledExactlyOnceWith("declined", "Took another offer");
    const change = view("applied", false, "No reply after two weeks");
    submit(formNamed(change.tree, "Change stage"), "ghosted");
    expect(change.onMove).toHaveBeenCalledExactlyOnceWith("ghosted", "No reply after two weeks");
  });
});

describe("the comment travels with the move and clears after it", () => {
  it("the stage control sends the comment with the move and clears it after", async () => {
    const send = vi.fn().mockResolvedValue(true);
    const clear = vi.fn();
    await moveAndClear(send, "job-1", clear)("pursue", "Spoke with Dana");
    expect(send).toHaveBeenCalledExactlyOnceWith({ action: "set-status", job: "job-1", status: "pursue", note: "Spoke with Dana" });
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("a move without a comment sends no note field", async () => {
    const send = vi.fn().mockResolvedValue(true);
    await moveAndClear(send, "job-1", vi.fn())("pursue");
    expect(send).toHaveBeenCalledExactlyOnceWith({ action: "set-status", job: "job-1", status: "pursue" });
  });

  it("a move that failed keeps the comment so a retry does not lose it", async () => {
    const clear = vi.fn();
    await moveAndClear(vi.fn().mockResolvedValue(false), "job-1", clear)("pursue", "x");
    expect(clear).not.toHaveBeenCalled();
  });
});
