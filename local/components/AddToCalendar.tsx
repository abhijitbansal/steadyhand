"use client";

import { buildIcs, icsFileName } from "@local/lib/ics";

export interface AddToCalendarProps {
  jobId: string;
  company: string;
  action: string | null;
  /** The saved due date (YYYY-MM-DD); with none there is nothing to put on a calendar. */
  due: string | null;
}

export interface CalendarFile {
  name: string;
  text: string;
}

/** The `.ics` file of one saved reminder, or null when it has no due date. Built from the reminder text on this machine only. */
export function calendarFile({ jobId, company, action, due }: AddToCalendarProps, now: Date): CalendarFile | null {
  if (due === null || due === "") return null;
  const who = company.trim();
  const text = buildIcs({
    // The UID domain keeps the product's earlier name on purpose: a calendar matches a re-imported reminder by UID, so renaming it
    // would add a duplicate of every follow-up already imported.
    uid: `${jobId}-follow-up@job-finder`,
    summary: who === "" ? "Follow up" : `Follow up with ${who}`,
    description: action?.trim() || "Follow up",
    day: due,
    stamp: now.toISOString(),
  });
  return { name: icsFileName(jobId), text };
}

export interface SaveDeps {
  createAnchor: () => HTMLAnchorElement;
  append: (anchor: HTMLAnchorElement) => void;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  /** Runs the revoke a moment after the click so the browser has started the download. */
  defer?: (run: () => void) => void;
}

const browserDeps = (): SaveDeps => ({
  createAnchor: () => document.createElement("a"),
  append: (anchor) => document.body.appendChild(anchor),
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
  defer: (run) => void setTimeout(run, 0),
});

/** Downloads `text` as a calendar file through a Blob URL: no route, no request, nothing leaves the browser. */
export function saveText(text: string, name: string, deps: SaveDeps = browserDeps()): void {
  const url = deps.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
  const anchor = deps.createAnchor();
  anchor.href = url;
  anchor.download = name;
  deps.append(anchor);
  anchor.click();
  anchor.remove();
  (deps.defer ?? ((run) => run()))(() => deps.revokeObjectURL(url));
}

/** "Add to calendar": saves the reminder as an all-day `.ics` file the calendar app opens. A plain button, so it never submits a form around it. */
export function AddToCalendar(props: AddToCalendarProps) {
  if (props.due === null || props.due === "") return null;
  return (
    <button
      type="button"
      className="lm-quiet"
      onClick={() => {
        const file = calendarFile(props, new Date());
        if (file !== null) saveText(file.text, file.name);
      }}
    >
      Add to calendar
    </button>
  );
}
