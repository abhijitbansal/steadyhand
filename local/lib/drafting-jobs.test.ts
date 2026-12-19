import { describe, expect, it } from "vitest";
import { draftingJobIds } from "./drafting-jobs";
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
