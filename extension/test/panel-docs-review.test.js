// @vitest-environment jsdom
// Review fixes for the panel's Documents step (2026-10-25): Approve waits long enough and never reports a finished approval as
// failed, says when only the index step failed, shows who started a run, cleans up its timer, cannot be called without its click,
// and says what is going on when Check email holds the runner.
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, json, makeEnv } from "./panel-env.js";

const ID = "2026-10-13-northwind-principal-ai-transformation";
const OTHER = "2026-10-20-other-job-pursue";
const DRAFTS = ["resume.html", "resume.md", "cover.md", "link-intro.txt", "case.yaml", "claims.md"];
const RESUME = "Jordan-Example-Resume-Northwind.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Northwind.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Ode.txt";
const ODE = { ...JOBS[0], id: ID, company: "Ode", title: "Principal", status: "pursue", materials: ["jd.md"], record_missing: [], record_missing_no_cover: [] };
const DRAFTED = { ...ODE, materials: ["jd.md", ...DRAFTS] };
const TAILORED = { ...DRAFTED, status: "tailored", materials: [RESUME, COVER_PDF, COVER_TXT, ...DRAFTED.materials], link_live: false, link_live_reason: "case-study page not live (HTTP 404)" };
const IDLE = { state: "idle", kind: null, job: null, via: null, available: true, unavailable_reason: null };
const RUNNING = { state: "running", kind: "tailor", job: ID, started_at: "2026-10-25T10:00:00.000Z", cost_usd: null, outcome: null, error: null, via: "extension" };

const docs = (env) => env.q("[data-role=docs-section]");
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

function setup(job, { run = IDLE, extra = {}, deps = {} } = {}) {
  const live = { job, run, jobsCalls: 0 };
  const env = makeEnv({
    jobs: [job],
    deps,
    handlers: {
      "POST /api/ext/jobs": () => { live.jobsCalls += 1; return json({ jobs: [live.job], run: live.run }); },
      ...extra,
    },
  });
  return { env, live };
}

const approveClicks = (env) => {
  click(env.q("button[data-action=approve-docs]"));
  click(env.q("button[data-action=confirm-approve]"));
};

describe("Approve: a long wait, and a finished approval is never reported as failed", () => {
  it("shows 'Approving... this can take a few minutes' while the request is out, and not after", async () => {
    const gate = deferred();
    const { env, live } = setup(DRAFTED, { extra: { "POST /api/ext/approve": () => gate.promise } });
    await env.mount();
    approveClicks(env);
    await vi.waitFor(() => expect(env.q("[data-role=approve-progress]")).not.toBeNull());
    expect(env.q("[data-role=approve-progress]").textContent).toBe("Approving… this can take a few minutes.");
    expect(env.q("[data-role=approve-progress]").getAttribute("role")).toBe("status");
    expect(env.q("button[data-action=confirm-approve]")).toBeNull();
    live.job = TAILORED;
    gate.resolve(json({ ok: true, validate: 0 }));
    await vi.waitFor(() => expect(docs(env).dataset.state).toBe("ready"));
    expect(env.q("[data-role=approve-progress]")).toBeNull();
  });

  it.each([
    ["the request times out", () => { throw new TypeError("aborted"); }],
    ["the manager answers 502", () => json({ error: "jf could not be run" }, 502)],
    ["the manager answers 500 with no body", () => new Response("boom", { status: 500 })],
  ])("when %s but the job turns out to be tailored, the job list is read again and the approval shows as done, with no error", async (_name, answer) => {
    const { env, live } = setup(DRAFTED, { extra: { "POST /api/ext/approve": () => { live.job = TAILORED; return answer(); } } });
    await env.mount();
    const before = live.jobsCalls;
    approveClicks(env);
    await vi.waitFor(() => expect(docs(env).dataset.state).toBe("ready"));
    expect(live.jobsCalls).toBeGreaterThan(before);
    expect(env.q("[data-role=docs-error]")).toBeNull();
    expect(docs(env).textContent).toContain("Approved.");
  });

  it("when it fails and the job is still a draft, the job list is read again and the error is shown", async () => {
    const { env, live } = setup(DRAFTED, { extra: { "POST /api/ext/approve": () => json({ ok: false, error: "Approve did not finish. Open this job in the manager to see why." }, 422) } });
    await env.mount();
    const before = live.jobsCalls;
    approveClicks(env);
    await vi.waitFor(() => expect(env.q("[data-role=docs-error]")).not.toBeNull());
    expect(live.jobsCalls).toBeGreaterThan(before);
    expect(env.q("[data-role=docs-error]").textContent).toContain("Approve did not finish");
    expect(docs(env).dataset.state).toBe("draft");
  });

  it("a refusal for a draft with an empty file shows the server's reason, not 'did not finish'", async () => {
    const reason = "The draft is not complete yet: some files are missing or empty, or Claude is still writing. Generate again, or open the job in the manager.";
    const { env, live } = setup(DRAFTED, { extra: { "POST /api/ext/approve": () => { live.job = { ...DRAFTED, materials: ["jd.md", ...DRAFTS.filter((n) => n !== "claims.md")] }; return json({ ok: false, code: "draft-incomplete", error: reason }, 422); } } });
    await env.mount();
    approveClicks(env);
    await vi.waitFor(() => expect(env.q("[data-role=docs-error]")).not.toBeNull());
    expect(env.q("[data-role=docs-error]").textContent).toBe(reason);
    expect(env.q("[data-role=docs-error]").textContent).not.toContain("did not finish");
    expect(docs(env).dataset.state).toBe("draft-incomplete"); // the refreshed list no longer has the empty file
  });

  it("only the index step failed: the notice names the command, and the job state is refreshed", async () => {
    const notice = "Approved. The index did not update; run `uv run jf index`.";
    const { env, live } = setup(DRAFTED, { extra: { "POST /api/ext/approve": () => { live.job = TAILORED; return json({ ok: true, code: "index-failed", notice, validate: 0 }); } } });
    await env.mount();
    approveClicks(env);
    await vi.waitFor(() => expect(docs(env).dataset.state).toBe("ready"));
    expect(env.q("[data-role=docs-notice]").textContent).toContain(notice);
    expect(env.q("[data-role=docs-error]")).toBeNull();
  });
});

describe("a run shows who started it", () => {
  it.each([
    ["manager", "Started from the manager."],
    ["extension", "Started from this panel."],
  ])("via %s", async (via, words) => {
    const { env } = setup(ODE, { run: { state: "running", kind: "tailor", job: ID, via, available: false, unavailable_reason: "x" } });
    await env.mount();
    expect(env.q("[data-role=run-progress]").textContent).toContain(words);
    expect(env.q("[data-role=run-progress]").textContent).toContain("Cancel stops the current drafting run of this job, whoever started it.");
  });

  it("an unknown starter adds no words", async () => {
    const { env } = setup(ODE, { run: { state: "running", kind: "tailor", job: ID, via: null, available: false, unavailable_reason: "x" } });
    await env.mount();
    expect(env.q("[data-role=run-progress]").textContent).not.toContain("Started from");
  });
});

describe("Check email holds the runner for this job", () => {
  const CHECK = { state: "running", kind: "check-email", job: ID, via: "manager", available: false, unavailable_reason: "x" };

  it("says Check email is running for this job (not 'another job') and disables Generate", async () => {
    const { env } = setup(ODE, { run: CHECK });
    await env.mount();
    expect(env.q("[data-role=docs-busy]").textContent).toContain("Check email is running for this job");
    expect(env.q("[data-role=docs-busy]").textContent).not.toContain("another job");
    expect(env.q("button[data-action=generate-docs]").disabled).toBe(true);
  });

  it("disables Approve too on a drafted job", async () => {
    const { env } = setup(DRAFTED, { run: CHECK });
    await env.mount();
    expect(env.q("button[data-action=approve-docs]").disabled).toBe(true);
    expect(env.q("button[data-action=generate-docs]").disabled).toBe(true);
    expect(env.q("[data-role=docs-busy]").textContent).toContain("Check email is running for this job");
  });

  it("a different job's run still reads 'another job'", async () => {
    const { env } = setup(ODE, { run: { ...CHECK, job: OTHER } });
    await env.mount();
    expect(env.q("[data-role=docs-busy]").textContent).toContain("busy with another job");
  });
});

describe("the polling timer and the poll's results", () => {
  it("app.stop() clears the Documents timer as well as the watch timer", async () => {
    const active = new Set();
    let next = 0;
    const deps = { schedulePoll: (_fn, ms) => { const id = next++; active.add(`${id}:${ms}`); return () => active.delete(`${id}:${ms}`); } };
    const { env } = setup(ODE, { run: { ...IDLE, state: "running", kind: "tailor", job: ID, via: "manager", available: false, unavailable_reason: "x" }, deps });
    const app = await env.mount();
    expect([...active].some((key) => key.endsWith(":3000"))).toBe(true); // the Documents poll
    expect(active.size).toBeGreaterThanOrEqual(2);
    app.stop();
    expect(active.size).toBe(0);
  });

  it("a tailor run that ends while Check email takes the runner is not missed: polling stops, the files are re-read, and the job says the run ended", async () => {
    let status = RUNNING;
    const { env, live } = setup(ODE, { run: RUNNING, extra: { "POST /api/ext/run-status": () => json({ ok: true, status }) } });
    const app = await env.mount();
    const poll = env.polls.find((p) => p.ms === 3000).fn;
    status = { state: "running", kind: "check-email", job: ID, started_at: "2026-10-25T10:05:00.000Z", cost_usd: null, outcome: null, error: null, via: "manager" };
    live.job = { ...ODE, materials: ["jd.md", ...DRAFTS] };
    live.run = status;
    const before = live.jobsCalls;
    await poll();
    await vi.waitFor(() => expect(docs(env).dataset.state).toBe("draft"));
    expect(live.jobsCalls).toBeGreaterThan(before);
    expect(env.q("[data-role=docs-notice]").textContent).toMatch(/run .* ended|finished/i);
    expect(env.q("[data-role=run-progress]")).toBeNull();
    app.stop();
  });

  it("a run for another job ending does not wipe a confirmation pending on this job", async () => {
    let status = { ...RUNNING, job: OTHER };
    const { env, live } = setup(DRAFTED, { run: { ...status, available: false, unavailable_reason: "x" }, extra: { "POST /api/ext/run-status": () => json({ ok: true, status }) } });
    const app = await env.mount();
    app.actions.askApprove(); // this job's confirmation is showing
    expect(env.q("[data-role=docs-confirm]")).not.toBeNull();
    status = { ...status, state: "done", outcome: "ok" };
    live.run = status;
    await env.polls.find((p) => p.ms === 3000).fn();
    await vi.waitFor(() => expect(app.state.run.state).toBe("done"));
    expect(env.q("[data-role=docs-confirm]")).not.toBeNull();
    expect(app.state.docs.jobId).toBe(ID);
    expect(app.state.docs.confirm).toBe("approve");
  });
});

describe("the second click cannot be skipped", () => {
  it("generateDocs and approveDocs do nothing without the confirmation their own button set", async () => {
    const { env } = setup(DRAFTED);
    const app = await env.mount();
    await app.actions.generateDocs();
    await app.actions.approveDocs();
    expect(env.callsTo("/api/ext/run")).toHaveLength(0);
    expect(env.callsTo("/api/ext/approve")).toHaveLength(0);
  });

  it("a confirmation for one action does not release the other, and is used up by the click that uses it", async () => {
    const { env } = setup(DRAFTED, { extra: { "POST /api/ext/run": () => json({ ok: true, status: RUNNING }, 202) } });
    const app = await env.mount();
    app.actions.askGenerate();
    await app.actions.approveDocs();
    expect(env.callsTo("/api/ext/approve")).toHaveLength(0);
    await app.actions.generateDocs();
    expect(env.callsTo("/api/ext/run")).toHaveLength(1);
    await app.actions.generateDocs();
    expect(env.callsTo("/api/ext/run")).toHaveLength(1); // the confirmation was consumed
  });

  it("cancelling the confirmation, or moving to another job, releases nothing", async () => {
    const { env } = setup(DRAFTED);
    const app = await env.mount();
    app.actions.askApprove();
    app.actions.cancelConfirm();
    await app.actions.approveDocs();
    expect(env.callsTo("/api/ext/approve")).toHaveLength(0);
  });
});

describe("Open refuses a file that is too large", () => {
  it("a 413 from the manager reads 'That file is too large to open here.'", async () => {
    const { env } = setup(DRAFTED, { extra: { "POST /api/ext/file": () => json({ error: "That file is too large to open here.", code: "too-large" }, 413) } });
    await env.mount();
    click(env.q("[data-role=draft-files] [data-name='resume.md'] button"));
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toBe("That file is too large to open here.");
    expect(env.chrome.tabs.create).not.toHaveBeenCalled();
  });

  it("a body over 2 MiB is refused by the panel itself even if the manager sent it", async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    const { env } = setup(DRAFTED, { extra: { "POST /api/ext/file": () => new Response(big, { status: 200, headers: { "content-type": "text/plain" } }) } });
    await env.mount();
    click(env.q("[data-role=draft-files] [data-name='resume.md'] button"));
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toBe("That file is too large to open here.");
    expect(env.chrome.tabs.create).not.toHaveBeenCalled();
    expect(env.urls.blobs).toHaveLength(0);
  });
});
