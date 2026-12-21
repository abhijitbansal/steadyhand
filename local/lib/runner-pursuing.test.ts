/** Starting documents moves a scored job to pursue first (`jf set-status`, note "auto: documents started"). A fake `claude` and a fake `jf`, never the real ones. */
import { existsSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner, type JfVia } from "./jf";
import { beginWrite, busyMessage, cancelRun, getRunStatus, listRuns, resetRunnerForTests, setRunnerTestHooks, startRun } from "./runner";
import { JOB, resultJson, rig, settled, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

let r: Rig;
const init = { type: "system", subtype: "init", session_id: "s1" };
const NOTE = "--note=auto: documents started";
const NO_POSTING = "This job has no posting text yet: paste the posting into its jd.md (or run /jf-find-jobs linkedin), then press Generate.";
const MOVE_FAILED = "The job could not be moved to Pursuing. Try again.";
const SEEDS_JSON = JSON.stringify({ company: "Acme", domains: ["acme.ai"], addresses: [], relays: [], query: "(from:acme.ai OR to:acme.ai)" });
/** The process-wide settings the tests set, put back after each test so no other test file in the worker sees them. */
const ENV_NAMES = ["JF_ROOT", "JF_PYTHON", "JF_LOCAL_PORT", "JF_LOCAL_UI_TOKEN", "JF_LOCAL_PAIR_TOKEN_FILE", "JF_LOCAL_REPO", "JF_CLAUDE_BIN"] as const;

interface Call { args: string[]; via: JfVia | undefined }
let calls: Call[];
let statuses: Map<string, string>;
let appliedOn: Map<string, string>;
let noPosting: Set<string>;
/** Jobs whose link `jf fetch-posting` could read (`jd_fetchable`), and what that command answers. */
let fetchable: Set<string>;
let fetchAnswer: (job: string) => { code: number; stdout: string; stderr: string } | Promise<{ code: number; stdout: string; stderr: string }>;
let beforeMove: (() => Promise<void>) | null;
let failMove: boolean;
let omitJdEmpty: boolean;
let afterMove: (() => void) | null;
let savedEnv: Record<string, string | undefined>;

const fetches = (): Call[] => calls.filter((call) => call.args[0] === "fetch-posting");
const moves = (): Call[] => calls.filter((call) => call.args[0] === "set-status");
/** Cancel everything that runs or waits and wait for the fake children to exit, so no child outlives its test. */
async function stopAll(): Promise<void> {
  for (let round = 0; round < 6 && listRuns().some((run) => run.state === "running" || run.state === "queued"); round += 1) {
    for (const run of listRuns()) if (run.state === "running" || run.state === "queued") cancelRun(run.run_id === null ? {} : { run_id: run.run_id });
    await settled();
  }
}
const jobId = (n: number): string => `2026-10-10-co${n}-vp`;
const pidFileOf = (job: string) => path.join(r.dir, "jobs", `${job}.pid`);

function localDataNow(): string {
  return JSON.stringify({
    generated_at: "2026-10-25T00:00:00+00:00", enums: { statuses: [], channels: [], apply_methods: [] }, site_url: null,
    jobs: [...statuses].map(([id, status]) => ({ id, status, company: "Acme", title: "VP", link_token: null, applied_on: appliedOn.get(id) ?? null, ...(omitJdEmpty ? {} : { jd_empty: noPosting.has(id), jd_fetchable: noPosting.has(id) && fetchable.has(id) }) })),
    contacts: [], bank: [], candidates: [], ignored: [],
  });
}

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  savedEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]])); // before rig(), which sets JF_CLAUDE_BIN
  r = rig();
  calls = [];
  statuses = new Map([[JOB, "scored"]]);
  appliedOn = new Map();
  noPosting = new Set();
  fetchable = new Set();
  fetchAnswer = (job) => {
    noPosting.delete(job);
    return { code: 0, stdout: "posting text written from greenhouse\n", stderr: "" };
  };
  beforeMove = null;
  failMove = false;
  omitJdEmpty = false;
  afterMove = null;
  setJfRunner(async (args, opts) => {
    calls.push({ args: [...args], via: opts?.via });
    if (args[0] === "local-data") return { code: 0, stdout: localDataNow(), stderr: "" };
    if (args[0] === "email-seeds") return { code: 0, stdout: SEEDS_JSON, stderr: "" };
    if (args[0] === "fetch-posting") return fetchAnswer(args[1]);
    if (args[0] === "set-status") {
      await beforeMove?.();
      // like the real `jf`: only a scored job can be moved to pursue here, so a second move of the same job is refused
      if (failMove || statuses.get(args[1]) !== "scored") return { code: 1, stdout: "", stderr: "error: invalid transition\n" };
      statuses.set(args[1], args[2]);
      afterMove?.();
    }
    return { code: 0, stdout: "", stderr: "" };
  });
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"), "# stub\n");
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 30_000 });
});

afterEach(async () => {
  await stopAll();
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  for (const name of ENV_NAMES) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
});

describe("a scored job is moved to pursue when documents start", () => {
  it("the manager's start sets pursue once, with the note and the manager door, then launches", async () => {
    const result = await startRun(r.cfg, "tailor", JOB, "manager");
    expect(result).toMatchObject({ ok: true, status: { state: "running", job: JOB } });
    expect(moves()).toEqual([{ args: ["set-status", JOB, "pursue", NOTE], via: "manager" }]);
    expect(statuses.get(JOB)).toBe("pursue");
    await waitFor(() => existsSync(pidFileOf(JOB)));
    expect(existsSync(pidFileOf(JOB))).toBe(true);
    cancelRun();
  });

  it("the extension's start records the panel door", async () => {
    expect(await startRun(r.cfg, "tailor", JOB, "extension")).toMatchObject({ ok: true });
    expect(moves()).toEqual([{ args: ["set-status", JOB, "pursue", NOTE], via: "panel" }]);
    cancelRun();
  });

  it("a pursue or tailored job calls no set-status", async () => {
    for (const status of ["pursue", "tailored"]) {
      statuses.set(JOB, status);
      expect(await startRun(r.cfg, "tailor", JOB, "manager"), status).toMatchObject({ ok: true });
      cancelRun();
      await waitFor(() => listRuns().every((run) => run.state !== "running"));
    }
    expect(moves()).toEqual([]);
  });

  it("a second start, after the first run, sees pursue and does not call set-status again", async () => {
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
    cancelRun();
    await waitFor(() => listRuns().every((run) => run.state !== "running"));
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
    expect(moves()).toHaveLength(1);
    cancelRun();
  });

  it("a failed set-status refuses with 422 and a fixed sentence, launches nothing and leaves no active run", async () => {
    failMove = true;
    const result = await startRun(r.cfg, "tailor", JOB, "manager");
    expect(result).toEqual({ ok: false, code: 422, error: MOVE_FAILED });
    expect(r.started()).toBe(false);
    expect(busyMessage()).toBeNull();
    expect(listRuns().filter((run) => run.state === "running")).toEqual([]);
    expect(statuses.get(JOB)).toBe("scored");
  });

  it("when the move fails because the job moved meanwhile (now pursue), the run goes on", async () => {
    failMove = true;
    setJfRunner(async (args, opts) => {
      calls.push({ args: [...args], via: opts?.via });
      if (args[0] === "set-status") {
        statuses.set(JOB, "pursue"); // another door moved it first; this call is an invalid pursue to pursue
        return { code: 1, stdout: "", stderr: "error: invalid transition\n" };
      }
      return { code: 0, stdout: args[0] === "local-data" ? localDataNow() : "", stderr: "" };
    });
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
    cancelRun();
  });

  it("found and skip are still refused and nothing is moved", async () => {
    for (const status of ["found", "skip"]) {
      statuses.set(JOB, status);
      expect(await startRun(r.cfg, "tailor", JOB, "manager"), status).toMatchObject({ ok: false, code: 422 });
      expect(await startRun(r.cfg, "tailor", JOB, "extension"), status).toMatchObject({ ok: false, code: 422 });
    }
    expect(moves()).toEqual([]);
    expect(r.started()).toBe(false);
  });

  it("a scored job with applied_on set is still refused and nothing is moved", async () => {
    appliedOn.set(JOB, "2026-10-20");
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: false, code: 422 });
    expect(moves()).toEqual([]);
    expect(r.started()).toBe(false);
  });

  it.each(["manager", "extension"] as const)("a scored job with no posting text is refused before any spend, whatever the door (%s), and stays scored", async (via) => {
    noPosting.add(JOB);
    expect(await startRun(r.cfg, "tailor", JOB, via)).toEqual({ ok: false, code: 422, error: NO_POSTING });
    expect(moves()).toEqual([]);
    expect(statuses.get(JOB)).toBe("scored");
    expect(r.started()).toBe(false);
    expect(busyMessage()).toBeNull();
  });

  it("a pursue or tailored job with no posting text is refused too", async () => {
    noPosting.add(JOB);
    for (const status of ["pursue", "tailored"]) {
      statuses.set(JOB, status);
      expect(await startRun(r.cfg, "tailor", JOB, "manager"), status).toEqual({ ok: false, code: 422, error: NO_POSTING });
    }
    expect(r.started()).toBe(false);
  });

  it("a job with no posting text is refused before it is queued behind three running drafts", async () => {
    for (const n of [1, 2, 3]) statuses.set(jobId(n), "pursue");
    statuses.set(jobId(4), "scored");
    noPosting.add(jobId(4));
    for (const n of [1, 2, 3]) await startRun(r.cfg, "tailor", jobId(n));
    await waitFor(() => [1, 2, 3].every((n) => existsSync(pidFileOf(jobId(n)))));
    expect(await startRun(r.cfg, "tailor", jobId(4), "manager")).toEqual({ ok: false, code: 422, error: NO_POSTING });
    expect(listRuns().filter((run) => run.state === "queued")).toEqual([]);
    expect(moves()).toEqual([]);
    expect(statuses.get(jobId(4))).toBe("scored");
  });

  it("a job whose posting text is there starts as before", async () => {
    noPosting.delete(JOB);
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
    cancelRun();
  });

  it("a job row with no jd_empty flag (an older jf) is not refused for posting text", async () => {
    omitJdEmpty = true;
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
    cancelRun();
  });

  it("a scored job whose start is refused for another reason (no Claude) stays scored", async () => {
    setRunnerTestHooks({ branch: async () => "main" });
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: false, code: 422 });
    expect(moves()).toEqual([]);
    expect(statuses.get(JOB)).toBe("scored");
  });
});

describe("a scored job behind three running drafts", () => {
  it("is moved to pursue when it is queued, and shows queued", async () => {
    for (const n of [1, 2, 3]) statuses.set(jobId(n), "pursue");
    statuses.set(jobId(4), "scored");
    for (const n of [1, 2, 3]) expect(await startRun(r.cfg, "tailor", jobId(n)), jobId(n)).toMatchObject({ ok: true });
    await waitFor(() => [1, 2, 3].every((n) => existsSync(pidFileOf(jobId(n)))));
    expect(moves()).toEqual([]);
    const queued = await startRun(r.cfg, "tailor", jobId(4), "manager");
    expect(queued).toMatchObject({ ok: true, status: { state: "queued", job: jobId(4), queue_position: 1 } });
    expect(moves()).toEqual([{ args: ["set-status", jobId(4), "pursue", NOTE], via: "manager" }]);
    expect(statuses.get(jobId(4))).toBe("pursue");
    expect(getRunStatus(jobId(4)).state).toBe("queued");
  });

  it("a failed move refuses the request and queues nothing", async () => {
    for (const n of [1, 2, 3]) statuses.set(jobId(n), "pursue");
    statuses.set(jobId(4), "scored");
    for (const n of [1, 2, 3]) await startRun(r.cfg, "tailor", jobId(n));
    failMove = true;
    expect(await startRun(r.cfg, "tailor", jobId(4), "manager")).toEqual({ ok: false, code: 422, error: MOVE_FAILED });
    expect(listRuns().filter((run) => run.state === "queued")).toEqual([]);
    expect(statuses.get(jobId(4))).toBe("scored");
  });

  it("two requests for one scored job at once move it once and leave one queue entry", async () => {
    for (const n of [1, 2, 3]) statuses.set(jobId(n), "pursue");
    statuses.set(jobId(4), "scored");
    for (const n of [1, 2, 3]) await startRun(r.cfg, "tailor", jobId(n));
    await waitFor(() => [1, 2, 3].every((n) => existsSync(pidFileOf(jobId(n)))));
    const results = await Promise.all([startRun(r.cfg, "tailor", jobId(4), "manager"), startRun(r.cfg, "tailor", jobId(4), "manager")]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([expect.objectContaining({ code: 409 })]);
    expect(statuses.get(jobId(4))).toBe("pursue");
    // both may reach `jf set-status` before either lands; the fake `jf`, like the real one, refuses a move of a job that is no longer scored
    expect(listRuns().filter((run) => run.state === "queued")).toHaveLength(1);
  });

  it("a queued scored job that is taken out of the queue stays at pursue", async () => {
    for (const n of [1, 2, 3]) statuses.set(jobId(n), "pursue");
    statuses.set(jobId(4), "scored");
    for (const n of [1, 2, 3]) await startRun(r.cfg, "tailor", jobId(n));
    await waitFor(() => [1, 2, 3].every((n) => existsSync(pidFileOf(jobId(n)))));
    const queued = await startRun(r.cfg, "tailor", jobId(4), "manager");
    expect(queued).toMatchObject({ ok: true, status: { state: "queued" } });
    cancelRun({ run_id: (queued as { status: { run_id: string } }).status.run_id });
    expect(listRuns().filter((run) => run.state === "queued")).toEqual([]);
    expect(statuses.get(jobId(4))).toBe("pursue");
    expect(moves()).toHaveLength(1);
  });
});

describe("two requests for one scored job with nothing else running", () => {
  it("one starts and moves the job, the other is refused with 409 and calls no set-status", async () => {
    const results = await Promise.all([startRun(r.cfg, "tailor", JOB, "manager"), startRun(r.cfg, "tailor", JOB, "manager")]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([expect.objectContaining({ code: 409 })]);
    expect(moves()).toHaveLength(1);
    expect(statuses.get(JOB)).toBe("pursue");
  });
});

describe("a scored job is not moved while a run of another kind is active", () => {
  /** Press Check email on JOB (scored), so a run of another kind is active, then Generate on `job`. */
  async function generateBesideCheckEmail(job: string): Promise<{ checkId: string; queued: Awaited<ReturnType<typeof startRun>> }> {
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-check-email-job.md"), "# stub\n");
    writeFileSync(path.join(r.cfg.root, "tracker", "jobs", JOB, "job.md"), `---\nid: ${JOB}\ncompany: Acme\nstatus: scored\n---\n## Notes\n`);
    const check = await startRun(r.cfg, "check-email", JOB, "manager");
    expect(check, JSON.stringify(check)).toMatchObject({ ok: true });
    const queued = await startRun(r.cfg, "tailor", job, "manager");
    return { checkId: (check as { status: { run_id: string } }).status.run_id, queued };
  }

  it.each([["the job the Check email run is about", JOB], ["another scored job", jobId(2)]])("Generate on %s waits in the queue, leaves it scored and calls no set-status; the move lands when the entry starts", async (_name, job) => {
    statuses.set(jobId(2), "scored");
    const { checkId, queued } = await generateBesideCheckEmail(job);
    expect(queued).toMatchObject({ ok: true, status: { state: "queued", job } });
    expect(moves()).toEqual([]);
    expect(statuses.get(job)).toBe("scored");
    cancelRun({ run_id: checkId });
    await waitFor(() => moves().length === 1);
    expect(moves()).toEqual([{ args: ["set-status", job, "pursue", NOTE], via: "manager" }]);
    expect(statuses.get(job)).toBe("pursue");
    expect(listRuns().some((run) => run.kind === "check-email" && run.state === "running")).toBe(false); // the move came after the other run ended
  });
});

describe("a start refused before the move leaves the job scored; once moved it stays pursue", () => {
  it("a Cancel while the move is made: the start ends cancelled, the job stays pursue and a retry calls no second set-status", async () => {
    afterMove = () => void cancelRun();
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: false, code: 409 });
    expect(statuses.get(JOB)).toBe("pursue");
    afterMove = null;
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
    expect(moves()).toHaveLength(1);
  });

  it("a launch that throws after the move: 422, the job stays pursue and a retry calls no second set-status", async () => {
    const gone = `${r.cfg.repo}-gone`;
    afterMove = () => renameSync(r.cfg.repo, gone); // the launch reads the repository folder next: it throws
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toEqual({ ok: false, code: 422, error: "Claude could not be started." });
    renameSync(gone, r.cfg.repo);
    afterMove = null;
    expect(statuses.get(JOB)).toBe("pursue");
    expect(listRuns().filter((run) => run.state === "running")).toEqual([]);
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
    expect(moves()).toHaveLength(1);
  });
});

describe("a job with no posting text whose link the job board can answer for", () => {
  const COULD_NOT_FETCH = "This job has no posting text, and it could not be read from the job board (the job board did not return this posting; it may be closed). Paste the posting into its jd.md, then press Generate.";
  const gone = () => ({ code: 1, stdout: "", stderr: "not fetched: the job board did not return this posting; it may be closed\n" });

  it.each([["manager", "manager"], ["extension", "panel"]] as const)("fetches the posting, then moves the job, then starts (%s)", async (via, door) => {
    noPosting.add(JOB);
    fetchable.add(JOB);
    expect(await startRun(r.cfg, "tailor", JOB, via)).toMatchObject({ ok: true, status: { state: "running", job: JOB } });
    expect(fetches()).toEqual([{ args: ["fetch-posting", JOB], via: door }]);
    const order = calls.map((call) => call.args[0]);
    expect(order.indexOf("fetch-posting")).toBeLessThan(order.indexOf("set-status"));
    expect(statuses.get(JOB)).toBe("pursue");
  });

  it("a posting that cannot be fetched refuses with the reason, starts nothing and leaves the job scored", async () => {
    noPosting.add(JOB);
    fetchable.add(JOB);
    fetchAnswer = gone;
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toEqual({ ok: false, code: 422, error: COULD_NOT_FETCH });
    expect(moves()).toEqual([]);
    expect(statuses.get(JOB)).toBe("scored");
    expect(r.started()).toBe(false);
    expect(busyMessage()).toBeNull();
  });

  it("a start refused for another reason asks no job board", async () => {
    noPosting.add(JOB);
    fetchable.add(JOB);
    setRunnerTestHooks({ branch: async () => "main" });
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: false, code: 422 });
    expect(fetches()).toEqual([]);
  });

  it("a job that has posting text asks no job board", async () => {
    fetchable.add(JOB);
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
    expect(fetches()).toEqual([]);
  });

  it("a Cancel while the posting is fetched ends the start cancelled, with the job still scored", async () => {
    noPosting.add(JOB);
    fetchable.add(JOB);
    fetchAnswer = (job) => {
      cancelRun();
      noPosting.delete(job);
      return { code: 0, stdout: "", stderr: "" };
    };
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: false, code: 409 });
    expect(moves()).toEqual([]);
    expect(r.started()).toBe(false);
  });

  it("a fetch that was stopped after it wrote the text counts, and one that wrote nothing refuses", async () => {
    noPosting.add(JOB);
    fetchable.add(JOB);
    fetchAnswer = () => Promise.reject(new Error("timed out"));
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: false, code: 422 });
    fetchAnswer = (job) => {
      noPosting.delete(job);
      return Promise.reject(new Error("timed out"));
    };
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true });
  });

  it("behind three running drafts it is fetched before it is queued, and a failed fetch queues nothing", async () => {
    await threeDrafts();
    statuses.set(jobId(5), "scored");
    for (const n of [4, 5]) {
      noPosting.add(jobId(n));
      fetchable.add(jobId(n));
    }
    resetDataCache(); // the drafts above read the tracker before these jobs lost their text
    expect(await startRun(r.cfg, "tailor", jobId(4), "manager")).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(fetches().map((call) => call.args[1])).toEqual([jobId(4)]);
    fetchAnswer = gone;
    expect(await startRun(r.cfg, "tailor", jobId(5), "manager")).toEqual({ ok: false, code: 422, error: COULD_NOT_FETCH });
    expect(listRuns().filter((run) => run.state === "queued").map((run) => run.job)).toEqual([jobId(4)]);
    expect(statuses.get(jobId(5))).toBe("scored");
    expect(await startRun(r.cfg, "tailor", jobId(5), "manager")).toEqual({ ok: false, code: 422, error: COULD_NOT_FETCH }); // asked again: no trace of the first try holds it back
  });

  it("a queued entry whose posting cannot be fetched at its turn fails with that reason, not only that Claude could not be started", async () => {
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"), "# stub\n");
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    noPosting.add(JOB);
    fetchable.add(JOB);
    fetchAnswer = gone;
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(fetches()).toEqual([]); // a run of another kind is active: no tracker write beside it
    cancelRun({ run_id: listRuns().find((run) => run.kind === "doctor")?.run_id as string });
    await waitFor(() => getRunStatus(JOB).state === "failed");
    expect(getRunStatus(JOB)).toMatchObject({ state: "failed", error: "could-not-start", refusal: COULD_NOT_FETCH });
  });
});

/** Three pursued jobs with a running draft each, and a scored fourth that has to wait. */
async function threeDrafts(): Promise<void> {
  for (const n of [1, 2, 3]) statuses.set(jobId(n), "pursue");
  statuses.set(jobId(4), "scored");
  for (const n of [1, 2, 3]) expect(await startRun(r.cfg, "tailor", jobId(n)), jobId(n)).toMatchObject({ ok: true });
  await waitFor(() => [1, 2, 3].every((n) => existsSync(pidFileOf(jobId(n)))));
}

describe("the runner's own write before a job is queued holds the tracker", () => {
  it("while the move is made and the last draft ends meanwhile, no other run and no other write starts; both may afterwards", async () => {
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-check-email-job.md"), "# stub\n");
    await threeDrafts();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    beforeMove = () => held;
    const pending = startRun(r.cfg, "tailor", jobId(4), "manager");
    await waitFor(() => moves().length === 1);
    for (const run of listRuns()) cancelRun({ run_id: run.run_id as string });
    await waitFor(() => busyMessage() === null);
    expect(await startRun(r.cfg, "check-email", JOB, "manager")).toMatchObject({ ok: false, code: 409 });
    expect(beginWrite()).toMatchObject({ ok: false });
    release();
    expect(await pending).toMatchObject({ ok: true });
    await waitFor(() => existsSync(pidFileOf(jobId(4))));
    cancelRun({ job: jobId(4) });
    await waitFor(() => busyMessage() === null);
    await waitFor(() => {
      const gate = beginWrite();
      if (gate.ok) gate.end();
      return gate.ok;
    });
  });

  it("another Generate that arrives during the move waits in the queue; it is not refused", async () => {
    await threeDrafts();
    statuses.set(jobId(5), "pursue");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    beforeMove = () => held;
    const pending = startRun(r.cfg, "tailor", jobId(4), "manager");
    await waitFor(() => moves().length === 1);
    cancelRun({ job: jobId(1) }); // a slot is free, so only the write stands in the way
    await waitFor(() => listRuns().filter((run) => run.state === "running").length === 2);
    expect(await startRun(r.cfg, "tailor", jobId(5), "manager")).toMatchObject({ ok: true, status: { state: "queued" } });
    release();
    expect(await pending).toMatchObject({ ok: true });
    await waitFor(() => existsSync(pidFileOf(jobId(5))));
  });

  it("a second Generate for the job that is being made ready is refused, and the first keeps its place in the queue", async () => {
    await threeDrafts();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    beforeMove = () => held;
    const first = startRun(r.cfg, "tailor", jobId(4), "manager");
    await waitFor(() => moves().length === 1);
    expect(await startRun(r.cfg, "tailor", jobId(4), "manager")).toMatchObject({ ok: false, code: 409, error: `${jobId(4)} is already being made ready.` });
    release();
    expect(await first).toMatchObject({ ok: true, status: { state: "queued", job: jobId(4) } });
  });
});
