// @vitest-environment jsdom
// The one-tap record says where its answers came from (basis: "pre-submit"), checks the job list with the manager before it
// posts, and shows the manager's "already recorded" for a job that was recorded meanwhile. Mark applied sends no basis.
import { describe, expect, it, vi } from "vitest";
import { PRE_SUBMIT, recordPayload } from "../src/record-flow.js";
import { JOBS, json } from "./panel-env.js";
import { TAILORED, expectNothingRecorded, filled, looksSubmitted, recordCalls, tap } from "./watch-env.js";

const ROW = { label: "Email", type: "text", value: "a@b.test", source: "user", read_back: true };

describe("recordPayload", () => {
  const args = { job: JOBS[0], method: "ats", ats: "greenhouse", cover: "none", requisition: "", tabUrl: "https://boards.greenhouse.io/acme/jobs/101", rows: [ROW] };

  it("carries the basis only when it is pre-submit", () => {
    expect(recordPayload({ ...args, basis: PRE_SUBMIT })).toMatchObject({ basis: "pre-submit" });
    expect(recordPayload(args)).not.toHaveProperty("basis");
    for (const other of ["post-submit", "", null, 5, true]) expect(recordPayload({ ...args, basis: other })).not.toHaveProperty("basis");
  });

  it("is otherwise the same payload", () => {
    const { basis, ...rest } = recordPayload({ ...args, basis: PRE_SUBMIT });
    expect(basis).toBe("pre-submit");
    expect(rest).toEqual(recordPayload(args));
  });
});

describe("the one tap", () => {
  it("sends basis pre-submit", async () => {
    const env = await filled();
    await looksSubmitted(env);
    tap(env);
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    expect(recordCalls(env)[0].body.basis).toBe("pre-submit");
  });

  it("asks the manager for the job list first, and the panel's list takes the answer", async () => {
    const env = await filled();
    await looksSubmitted(env);
    const before = env.callsTo("/api/ext/jobs").length;
    tap(env);
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    expect(env.callsTo("/api/ext/jobs").length).toBeGreaterThan(before);
    const jobsCall = env.calls.findIndex((c, i) => i >= before && c.path === "/api/ext/jobs");
    expect(jobsCall).toBeLessThan(env.calls.findIndex((c) => c.path === "/api/ext/record"));
  });

  it("a job recorded meanwhile (from another tab, the manager or the command line): nothing is posted and the banner says so", async () => {
    const env = await filled();
    await looksSubmitted(env);
    env.jobs.current = [{ ...TAILORED, status: "applied" }]; // the panel's list is old; the manager's is not
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-error]")).not.toBeNull());
    expect(env.q("[data-role=watch-error]").textContent).toMatch(/already recorded/i);
    expect(env.q("button[data-action=record-watch]").disabled).toBe(true);
    await expectNothingRecorded(env);
  });

  it("a job that is gone from the manager's list is not recorded either", async () => {
    const env = await filled();
    await looksSubmitted(env);
    env.jobs.current = [];
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-error]")).not.toBeNull());
    await expectNothingRecorded(env);
  });

  it("the manager answering 409 already recorded (a race the list check cannot see) is shown, and the list is refreshed", async () => {
    let applied = false;
    const env = await filled({
      handlers: {
        "POST /api/ext/jobs": () => json({ jobs: [applied ? { ...TAILORED, status: "applied" } : TAILORED] }),
        "POST /api/ext/record": () => { applied = true; return json({ error: "already recorded", code: "already-recorded" }, 409); },
      },
    });
    await looksSubmitted(env);
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-error]")).not.toBeNull());
    expect(env.q("[data-role=watch-error]").textContent).toBe("This application is already recorded, so nothing was recorded again. The job list was refreshed.");
    await vi.waitFor(() => expect(env.q("[data-role=already-recorded]")).not.toBeNull()); // the refreshed list shows it
    expect(env.q("button[data-action=record-watch]").disabled).toBe(true);
    expect(recordCalls(env)).toHaveLength(1);
  });

  it("an unreachable manager for the list check does not stop the tap: the record request reports it", async () => {
    let down = false;
    const env = await filled({
      handlers: {
        "POST /api/ext/jobs": () => { if (down) throw new TypeError("fetch failed"); return json({ jobs: [TAILORED] }); },
        "POST /api/ext/record": () => { down = false; return json({ ok: true, validate: 0, lines: ["recorded"] }); }, // the manager is back for the record and the refresh after it
      },
    });
    await looksSubmitted(env);
    down = true;
    tap(env);
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1)); // the list check failed quietly and the post went on
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
  });
});
