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

  it("the pipeline holds found and scored only, best score first", () => {
    const g = groupJobs([job("a", { score: 60 }), job("b", { status: "pursue", score: 90 }), job("c", { status: "tailored", score: 75 }), job("d", { status: "found", score: null }), job("e", { score: 80 })], TODAY);
    expect(g.pipeline.map((j) => j.id)).toEqual(["e", "a", "d"]);
  });

  it("Pursuing holds pursue and tailored jobs with no applied date, each once, and no scored or found job", () => {
    const g = groupJobs([
      job("p", { status: "pursue" }), job("t", { status: "tailored" }), job("s", { status: "scored" }), job("f", { status: "found" }),
      job("done", { status: "tailored", applied_on: "2026-10-10" }),
    ], TODAY);
    expect(g.pursuing.map((c) => c.id).sort()).toEqual(["p", "t"]);
    expect(g.pipeline.map((j) => j.id).sort()).toEqual(["f", "s"]);
    expect(g.pipeline.map((j) => j.id)).not.toContain("p");
  });

  it("Pursuing is ordered overdue first, then Docs ready before Needs documents, then best score", () => {
    const g = groupJobs([
      job("p-low", { status: "pursue", score: 60 }),
      job("p-high", { status: "pursue", score: 90 }),
      job("t-low", { status: "tailored", score: 65 }),
      job("t-high", { status: "tailored", score: 85 }),
      job("p-late", { status: "pursue", score: 50, next_action_due: "2026-10-15" }),
      job("t-later", { status: "tailored", score: 50, next_action_due: "2026-10-10" }),
    ], TODAY);
    expect(g.pursuing.map((c) => c.id)).toEqual(["t-later", "p-late", "t-high", "t-low", "p-high", "p-low"]);
  });

  it("a card due today sorts with the overdue ones, after the older overdue, before cards with no reminder", () => {
    const g = groupJobs([
      job("t-none", { status: "tailored", score: 95 }),
      job("p-today", { status: "pursue", score: 40, next_action_due: TODAY }),
      job("p-late", { status: "pursue", score: 40, next_action_due: "2026-10-15" }),
      job("p-soon", { status: "pursue", score: 99, next_action_due: "2026-10-22" }),
    ], TODAY);
    expect(g.pursuing.map((c) => c.id)).toEqual(["p-late", "p-today", "t-none", "p-soon"]);
    expect(g.pursuing.slice(0, 2).every(needsActionNow)).toBe(true);
  });

  it("a pursue or tailored job that already has an applied date is an Applied card: in no Pursuing or Pipeline row, and not lost", () => {
    const g = groupJobs([
      job("done-t", { status: "tailored", applied_on: "2026-10-10" }), job("done-p", { status: "pursue", applied_on: "2026-10-12" }),
      job("a", { status: "applied", applied_on: "2026-10-11" }), job("p", { status: "pursue" }),
    ], TODAY);
    expect(g.applied.map((c) => c.id).sort()).toEqual(["a", "done-p", "done-t"]);
    expect(g.pursuing.map((c) => c.id)).toEqual(["p"]);
    expect(g.pipeline).toEqual([]);
  });

  it("a pursue job with a finished draft comes between Docs ready and Needs documents; one that is being drafted again does not", () => {
    const jobs = [
      job("needs-high", { status: "pursue", score: 99 }), job("drafted", { status: "pursue", score: 50 }), job("redrafting", { status: "pursue", score: 40 }), job("ready", { status: "tailored", score: 10 }),
    ].map((j) => ({ ...j, applied_on: null, next_action_due: null }));
    const order = (documents?: Parameters<typeof groupJobs>[2]) => groupJobs(jobs, TODAY, documents).pursuing.map((c) => c.id);
    expect(order({ drafted: new Set(["drafted", "redrafting"]), drafting: new Set(["redrafting"]) })).toEqual(["ready", "drafted", "needs-high", "redrafting"]);
    expect(order()).toEqual(["ready", "needs-high", "drafted", "redrafting"]);
  });

  it("an overdue reminder still comes before every stage", () => {
    const jobs = [job("late", { status: "pursue", score: 1, applied_on: null, next_action_due: "2026-10-15" }), job("drafted", { status: "pursue", score: 90, applied_on: null, next_action_due: null })];
    expect(groupJobs(jobs, TODAY, { drafted: new Set(["drafted"]) }).pursuing.map((c) => c.id)).toEqual(["late", "drafted"]);
  });

  it("a pursuing job with an overdue reminder is in Needs action and in Pursuing", () => {
    const g = groupJobs([job("p", { status: "pursue", next_action_due: "2026-10-15" })], TODAY);
    expect(g.needsAction.map((c) => c.id)).toEqual(["p"]);
    expect(g.pursuing.map((c) => c.id)).toEqual(["p"]);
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
    expect([g.needsAction, g.inProgress, g.applied, g.pursuing, g.pipeline, g.all, g.past].flat()).toEqual([]);
  });
});
