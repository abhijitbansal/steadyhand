import { describe, expect, it } from "vitest";
import { appliedCards, overdueCount, weekdayDate } from "./applied";
import type { SharedJob } from "./types";

const TODAY = "2026-10-21";

function job(over: Partial<SharedJob> & { id: string }): SharedJob {
  return {
    company: over.id,
    title: "Director",
    status: "applied",
    score: null,
    score_band: null,
    found: null,
    applied_on: null,
    next_action: null,
    next_action_due: null,
    ...over,
  };
}

describe("appliedCards", () => {
  it("appliedCards includes only active applied statuses", () => {
    const jobs = ["applied", "screen", "interview", "offer", "pursue", "skip", "rejected", "tailored"].map((status) =>
      job({ id: status, status }),
    );
    expect(appliedCards(jobs, TODAY).map((c) => c.status).sort()).toEqual(["applied", "interview", "offer", "screen"]);
  });

  it("appliedCards sorts overdue first", () => {
    const jobs = [
      job({ id: "calm", company: "Calm", applied_on: "2026-10-20", next_action_due: "2026-10-30" }),
      job({ id: "late1", company: "Late1", applied_on: "2026-10-10", next_action_due: "2026-10-19" }),
      job({ id: "late5", company: "Late5", applied_on: "2026-10-05", next_action_due: "2026-10-16" }),
      job({ id: "newer", company: "Newer", applied_on: "2026-10-21" }),
      job({ id: "alpha", company: "Alpha", applied_on: "2026-10-20" }),
    ];
    expect(appliedCards(jobs, TODAY).map((c) => c.id)).toEqual(["late5", "late1", "newer", "alpha", "calm"]);
  });

  it("followUp is overdue before today, due within two days, none after", () => {
    const at = (due: string) => appliedCards([job({ id: "x", next_action_due: due })], TODAY)[0];
    expect(at("2026-10-20").followUp).toBe("overdue");
    expect(at("2026-10-20").daysOverdue).toBe(1);
    expect(at("2026-10-21").followUp).toBe("due");
    expect(at("2026-10-21").daysOverdue).toBe(0);
    expect(at("2026-10-21").dueToday).toBe(true);
    expect(at("2026-10-22").dueToday).toBe(false);
    expect(at("2026-10-20").dueToday).toBe(false);
    expect(at("2026-10-23").followUp).toBe("due");
    expect(at("2026-10-24").followUp).toBe("none");
  });

  it("appliedCards handles null due and null applied_on", () => {
    const [card] = appliedCards([job({ id: "x", company: "Acme", title: "VP", status: "screen" })], TODAY);
    expect(card).toEqual({
      id: "x",
      company: "Acme",
      title: "VP",
      status: "screen",
      appliedOn: null,
      nextAction: null,
      due: null,
      followUp: "none",
      daysOverdue: 0,
      dueToday: false,
    });
  });

  it("appliedCards of an empty list is empty", () => {
    expect(appliedCards([], TODAY)).toEqual([]);
  });
});

describe("overdueCount", () => {
  it("overdueCount ignores skip, rejected and ghosted jobs", () => {
    const jobs = [
      job({ id: "a", next_action_due: "2026-10-20" }),
      job({ id: "b", status: "pursue", next_action_due: "2026-10-01" }),
      job({ id: "c", status: "skip", next_action_due: "2026-10-01" }),
      job({ id: "d", status: "rejected", next_action_due: "2026-10-01" }),
      job({ id: "g", status: "ghosted", next_action_due: "2026-10-01" }),
      job({ id: "e", next_action_due: "2026-10-21" }),
      job({ id: "f", next_action_due: null }),
    ];
    expect(overdueCount(jobs, TODAY)).toBe(2);
  });
});

describe("weekdayDate", () => {
  it("names the weekday, with the month in full", () => {
    expect(weekdayDate("2026-10-21")).toBe("Wednesday 21 October 2026");
    expect(weekdayDate("2026-01-01")).toBe("Thursday 1 January 2026");
  });
  it("returns anything it cannot read unchanged", () => {
    expect(weekdayDate("not a date")).toBe("not a date");
    expect(weekdayDate("2026-13-01")).toBe("2026-13-01");
  });
});
