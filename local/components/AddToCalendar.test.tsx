import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AddToCalendar, calendarFile, saveText } from "@local/components/AddToCalendar";
import { NextActionFormView, type NextActionViewProps } from "@local/components/ActionForms";

const JOB = "2026-10-12-acme-ai-vp-engineering";

describe("AddToCalendar", () => {
  it("builds one event named for the job, from the saved reminder", () => {
    const file = calendarFile({ jobId: JOB, company: "Acme", action: "Send a note", due: "2026-10-28" }, new Date("2026-10-25T10:00:00Z"));
    expect(file?.name).toBe(`${JOB}-follow-up.ics`);
    expect(file?.text).toContain("SUMMARY:Follow up with Acme\r\n");
    expect(file?.text).toContain("DESCRIPTION:Send a note\r\n");
    expect(file?.text).toContain("DTSTART;VALUE=DATE:20261028");
    expect(file?.text).toContain(`UID:${JOB}-follow-up@job-finder\r\n`);
    expect(file?.text).toContain("DTSTAMP:20261025T100000Z");
  });

  it("has a fallback description and no file when there is no due date", () => {
    expect(calendarFile({ jobId: JOB, company: "Acme", action: null, due: "2026-10-28" }, new Date())?.text).toContain("DESCRIPTION:Follow up\r\n");
    expect(calendarFile({ jobId: JOB, company: "Acme", action: "x", due: null }, new Date())).toBeNull();
  });

  it("renders a button only when the reminder has a due date", () => {
    expect(renderToStaticMarkup(<AddToCalendar jobId={JOB} company="Acme" action="x" due={null} />)).toBe("");
    const html = renderToStaticMarkup(<AddToCalendar jobId={JOB} company="Acme" action="x" due="2026-10-28" />);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Add to calendar<\/button>/);
  });

  it("saveText downloads a Blob URL through a temporary link and revokes it", () => {
    const click = vi.fn();
    const anchor = { href: "", download: "", click, remove: vi.fn() } as unknown as HTMLAnchorElement;
    const append = vi.fn();
    const create = vi.fn((_blob: Blob) => "blob:fake");
    const revoke = vi.fn();
    saveText("hello", "a.ics", { createAnchor: () => anchor, append, createObjectURL: create, revokeObjectURL: revoke });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].type).toBe("text/calendar;charset=utf-8");
    expect(anchor.href).toBe("blob:fake");
    expect(anchor.download).toBe("a.ics");
    expect(click).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:fake");
  });
});

describe("the reminder form", () => {
  const props: NextActionViewProps = {
    job: { id: JOB, company: "Acme", status: "applied", next_action: "follow up", next_action_due: "2026-10-28", apply_url: null },
    nextDue: "2026-11-01", today: "2026-10-25", pending: false, idPrefix: "r", onNextDue: () => undefined, onSubmit: () => undefined,
  };

  it("shows Add to calendar next to Due", () => {
    const html = renderToStaticMarkup(<>{NextActionFormView(props)}</>);
    expect(html.indexOf('name="due"')).toBeGreaterThan(-1);
    expect(html.indexOf('name="due"')).toBeLessThan(html.indexOf("Add to calendar"));
    expect(html.indexOf("Add to calendar")).toBeLessThan(html.indexOf('name="nextDue"'));
  });

  it("leaves the button out when the job has no due date", () => {
    const html = renderToStaticMarkup(<>{NextActionFormView({ ...props, job: { ...props.job, next_action_due: null } })}</>);
    expect(html).not.toContain("Add to calendar");
  });
});
