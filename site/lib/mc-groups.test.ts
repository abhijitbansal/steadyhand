import { describe, expect, it } from "vitest";
import { needsActionNow } from "./applied";
import { groupJobs } from "./mc-groups";
import type { SharedJob } from "./types";

const TODAY = "2026-10-21";

const job = (id: string, over: Partial<SharedJob> = {}): SharedJob => ({
  id, company: `Company ${id}`, title: "Director", status: "scored", score: 70, score_band: null, found: "2026-10-01",
  applied_on: null, next_action: null, next_action_due: null, ...over,
});

describe("groupJobs", () => {
  it("puts overdue and due-today follow-ups in Needs action, oldest due first, and not tomorrow's", () => {
    const g = groupJobs([
      job("late", { status: "applied", next_action_due: "2026-10-15" }),
      job("today", { status: "pursue", next_action_due: TODAY }),
      job("soon", { status: "applied", next_action_due: "2026-10-22" }),
    ], TODAY);
    expect(g.needsAction.map((c) => c.id)).toEqual(["late", "today"]);
  });

  it("closed jobs never need action even with a stale due date", () => {
    const g = groupJobs([job("r", { status: "rejected", next_action_due: "2026-10-01" })], TODAY);
    expect(g.needsAction).toEqual([]);
  });

  it("a ghosted job is Past, not Needs action now: its stale reminder is not a task, and the Past count keeps it", () => {
    const g = groupJobs([job("g", { status: "ghosted", next_action_due: "2026-10-01" }), job("a", { status: "applied", next_action_due: "2026-10-01" })], TODAY);
    expect(g.needsAction.map((c) => c.id)).toEqual(["a"]);
    expect(g.past.map((j) => j.id)).toEqual(["g"]);
    expect(g.all.map((j) => j.id).sort()).toEqual(["a", "g"]);
  });

  it("every overdue or due-today card in In progress and Applied is also in Needs action, and only those", () => {
    const g = groupJobs([
      job("late", { status: "applied", next_action_due: "2026-10-15" }),
      job("today", { status: "interview", next_action_due: TODAY }),
      job("soon", { status: "applied", next_action_due: "2026-10-22" }),
      job("calm", { status: "screen", next_action_due: null }),
    ], TODAY);
    const inNeeds = new Set(g.needsAction.map((c) => c.id));
    for (const card of [...g.inProgress, ...g.applied]) expect(needsActionNow(card), card.id).toBe(inNeeds.has(card.id));
    expect([...g.inProgress, ...g.applied].filter(needsActionNow).map((c) => c.id).sort()).toEqual(["late", "today"]);
  });

  it("splits the active applications into In progress and Applied", () => {
    const g = groupJobs([job("a", { status: "applied" }), job("s", { status: "screen" }), job("i", { status: "interview" }), job("o", { status: "offer" })], TODAY);
    expect(g.applied.map((c) => c.id)).toEqual(["a"]);
    expect(g.inProgress.map((c) => c.id).sort()).toEqual(["i", "o", "s"]);
  });

  it("the pipeline holds found, scored, pursue and tailored, best score first", () => {
    const g = groupJobs([job("a", { score: 60 }), job("b", { status: "pursue", score: 90 }), job("c", { status: "tailored", score: 75 }), job("d", { status: "found", score: null })], TODAY);
    expect(g.pipeline.map((j) => j.id)).toEqual(["b", "c", "a", "d"]);
  });

  it("Past holds closed jobs and no-reply ones; All jobs holds everything that is not skipped", () => {
    const g = groupJobs([
      job("r", { status: "rejected" }), job("w", { status: "withdrawn" }), job("g", { status: "ghosted" }), job("x", { status: "declined" }),
      job("k", { status: "skip" }), job("p", { status: "pursue" }),
    ], TODAY);
    expect(g.past.map((j) => j.id).sort()).toEqual(["g", "r", "w", "x"]);
    expect(g.all).toHaveLength(5);
    expect(g.all.map((j) => j.id)).not.toContain("k");
    expect(g.skipped).toBe(1);
  });

  it("a skipped job appears in no section", () => {
    const g = groupJobs([job("k", { status: "skip", next_action_due: "2026-10-01" })], TODAY);
    expect([g.needsAction, g.inProgress, g.applied, g.pipeline, g.all, g.past].flat()).toEqual([]);
  });
});
