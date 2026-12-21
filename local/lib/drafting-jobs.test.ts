import { describe, expect, it } from "vitest";
import { DRAFT_COMPLETE, draftCompleteFor } from "./documents-copy";
import { draftedJobIds, draftingJobIds } from "./drafting-jobs";
import { IDLE_RUN } from "./run-activity";
import type { RunStatus } from "./runner";

const run = (over: Partial<RunStatus>): RunStatus => ({ ...IDLE_RUN, ...over });

describe("draftingJobIds", () => {
  it("collects the jobs of tailor runs that are running or queued", () => {
    const ids = draftingJobIds([
      run({ kind: "tailor", job: "a", state: "running" }),
      run({ kind: "tailor", job: "b", state: "queued" }),
    ]);
    expect([...ids].sort()).toEqual(["a", "b"]);
  });

  it("leaves out finished tailor runs, other kinds of run, and a run with no job", () => {
    const ids = draftingJobIds([
      run({ kind: "tailor", job: "done", state: "done" }),
      run({ kind: "tailor", job: "failed", state: "failed" }),
      run({ kind: "tailor", job: "cancelled", state: "cancelled" }),
      run({ kind: "check-email", job: "mail", state: "running" }),
      run({ kind: "find-jobs", job: "find-run", state: "running" }),
      run({ kind: "tailor", job: null, state: "running" }),
    ]);
    expect(ids.size).toBe(0);
  });

  it("an empty list gives an empty set", () => {
    expect(draftingJobIds([]).size).toBe(0);
  });
});

describe("draftedJobIds", () => {
  const jobs = [
    { id: "full", status: "pursue", materials: [...DRAFT_COMPLETE] },
    { id: "no-case", status: "pursue", materials: [...draftCompleteFor(false)] },
    { id: "partial", status: "pursue", materials: ["resume.md"] },
    { id: "approved", status: "tailored", materials: [...DRAFT_COMPLETE] },
  ];

  it("collects the pursued jobs whose draft is complete; a partial draft and an approved job are not waiting for a review", () => {
    expect([...draftedJobIds({ jobs })]).toEqual(["full"]);
  });

  it("with the site off a draft needs no case-study files", () => {
    expect([...draftedJobIds({ jobs, site_on: false })]).toEqual(["full", "no-case"]);
  });
});
