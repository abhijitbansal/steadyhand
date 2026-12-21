// @vitest-environment jsdom
// The Documents step (owner report 2026-10-25): its state comes from the real draft files, never from jd.md or a bare
// count; every draft file opens read-only; and Generate, Cancel and Approve documents work from the panel on a confirmed
// click (pair-gated routes, capped on the server).
import { describe, expect, it, vi } from "vitest";
import { docsState, DRAFT_FILES } from "../src/view-docs.js";
import { JOBS, click, json, makeEnv } from "./panel-env.js";

const ID = "2026-10-13-northwind-principal-ai-transformation";
const DRAFTS = ["resume.html", "resume.md", "cover.md", "link-intro.txt", "case.yaml", "claims.md"];
const RESUME = "Jordan-Example-Resume-Northwind.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Northwind.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Ode.txt";
// What the real server sends for a pursue job with only the posting: the record lists are long, and none of it is a draft.
const NOISE = ["exactly one *-Resume-*.pdf required (found 0)", "cover.md is missing", "resume.md is missing", "resume.html is missing", "claims.md is missing"];
const ODE = {
  ...JOBS[0], id: ID, company: "Ode", title: "Principal, AI Transformation", status: "pursue", materials: ["jd.md"],
  record_missing: [...NOISE, "exactly one *-Cover-Letter-*.txt required (found 0)"], record_missing_no_cover: NOISE,
};
const IDLE = { state: "idle", kind: null, job: null, available: true, unavailable_reason: null };

const docs = (env) => env.q("[data-role=docs-section]");
const primaries = (env) => env.qa("button.primary").map((b) => b.dataset.action);
const rowNames = (env) => env.qa("[data-role=material]").map((li) => li.dataset.name);

/** A manager that serves a job list the test can change, plus scripted run routes. */
function setup(job, { run = IDLE, extra = {} } = {}) {
  const live = { job, run };
  const env = makeEnv({
    jobs: [job],
    handlers: {
      "POST /api/ext/jobs": () => json({ jobs: [live.job], run: live.run }),
      ...extra,
    },
  });
  return { env, live };
}

describe("docsState reads the real draft files", () => {
  it("a pursue job with only jd.md is not drafted, whatever the record lists say", () => {
    expect(docsState(ODE).kind).toBe("not-drafted");
    expect(docsState({ ...ODE, materials: ["jd.md", "job-notes.txt"] }).kind).toBe("not-drafted");
    expect(docsState({ ...ODE, materials: [] }).kind).toBe("not-drafted");
  });

  it("all six draft files make it drafted; some of them make it incomplete", () => {
    expect(docsState({ ...ODE, materials: ["jd.md", ...DRAFTS] }).kind).toBe("draft");
    expect(docsState({ ...ODE, materials: ["jd.md", "resume.md", "cover.md"] }).kind).toBe("draft-incomplete");
    expect(docsState({ ...ODE, materials: DRAFTS.slice(0, 5) }).kind).toBe("draft-incomplete");
  });

  it("a stale resume PDF does not make a job that is still at pursue ready", () => {
    expect(docsState({ ...ODE, materials: ["jd.md", RESUME, COVER_TXT] }).kind).toBe("not-drafted");
  });

  it("tailored with the PDFs is ready; without the cover letter file it is resume-only; without the resume PDF it is missing", () => {
    const tailored = { ...ODE, status: "tailored", record_missing: [], record_missing_no_cover: [] };
    expect(docsState({ ...tailored, materials: [RESUME, COVER_PDF, ...DRAFTS] }).kind).toBe("ready");
    expect(docsState({ ...tailored, materials: [RESUME, ...DRAFTS] }).kind).toBe("resume-only");
    expect(docsState({ ...tailored, materials: [COVER_PDF] }).kind).toBe("missing");
  });

  it("a job not yet pursued has no documents to speak of", () => {
    expect(docsState({ ...ODE, status: "scored" }).kind).toBe("not-started");
  });

  it("the friendly names are the six draft files in reading order", () => {
    expect(DRAFT_FILES.map(([name]) => name).sort()).toEqual([...DRAFTS].sort());
    expect(DRAFT_FILES.map(([, label]) => label)).toEqual(["Resume (draft)", "Cover letter (draft)", "Case study", "Claims", "Link intro", "Resume layout (HTML source)"]);
  });
});

describe("not drafted", () => {
  it("says there are no documents yet, offers one Generate button, and does not claim Draft or dump the record lists", async () => {
    const { env } = setup(ODE);
    await env.mount();
    expect(docs(env).dataset.state).toBe("not-drafted");
    expect(docs(env).textContent).toContain("No documents yet.");
    expect(docs(env).textContent).not.toContain("Drafted, not approved");
    expect(docs(env).querySelector(".pill").textContent).not.toBe("Draft");
    expect(env.q("[data-role=docs-missing]")).toBeNull();
    expect(docs(env).textContent).not.toContain("exactly one");
    expect(primaries(env)).toEqual(["generate-docs"]);
    expect(env.q("button[data-action=generate-docs]").textContent).toBe("Generate resume and cover letter");
    expect(env.q("button[data-action=approve-docs]")).toBeNull();
    expect(env.q("button[data-action=fill-attach]").classList.contains("primary")).toBe(false);
  });

  it("jd.md stays listed as a file to read, with no draft rows", async () => {
    const { env } = setup(ODE);
    await env.mount();
    expect(rowNames(env)).toEqual(["jd.md"]);
    expect(env.q("[data-role=draft-files]")).toBeNull();
  });

  it("Open in manager deep-links to the Documents section of this job through the paired server", async () => {
    const { env } = setup(ODE);
    await env.mount();
    const link = env.q("[data-role=open-manager]");
    expect(link.textContent).toBe("Open in manager");
    expect(link.getAttribute("href")).toBe(`http://127.0.0.1:4827/jobs/${ID}#documents`);
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("the deep link never comes from the page and encodes the job id", async () => {
    const { env } = setup({ ...ODE, id: "acme ceo/../x" });
    await env.mount();
    expect(env.q("[data-role=open-manager]").getAttribute("href")).toBe("http://127.0.0.1:4827/jobs/acme%20ceo%2F..%2Fx#documents");
  });
});

describe("drafted, not approved", () => {
  const drafted = { ...ODE, materials: ["jd.md", ...DRAFTS] };

  it("lists each draft file by its friendly name with an Open button, and the numbered How to approve steps", async () => {
    const { env } = setup(drafted);
    await env.mount();
    expect(docs(env).dataset.state).toBe("draft");
    const rows = env.qa("[data-role=draft-files] [data-role=material]");
    expect(rows.map((li) => li.dataset.name)).toEqual(["resume.md", "cover.md", "case.yaml", "claims.md", "link-intro.txt", "resume.html"]);
    expect(rows.map((li) => li.querySelector(".name").textContent)).toEqual(["Resume (draft)", "Cover letter (draft)", "Case study", "Claims", "Link intro", "Resume layout (HTML source)"]);
    for (const li of rows) expect(li.querySelector("button[data-action=open-material]").textContent).toBe("Open");
    expect(env.qa("[data-role=how-to-approve] li")).toHaveLength(3);
    expect(env.q("[data-role=how-to-approve]").tagName).toBe("OL");
    expect(docs(env).textContent).toContain("How to approve");
    expect(rowNames(env)).toContain("jd.md");
  });

  it("Approve documents is the one primary button; Generate again is quiet and warns that it replaces the draft", async () => {
    const { env } = setup(drafted);
    await env.mount();
    expect(primaries(env)).toEqual(["approve-docs"]);
    expect(env.q("button[data-action=generate-docs]").classList.contains("primary")).toBe(false);
    expect(docs(env).textContent).toMatch(/generating again replaces the draft/i);
  });

  it("every Open button fetches the file with purpose=view and opens it in a tab", async () => {
    const { env } = setup(drafted);
    await env.mount();
    for (const li of env.qa("[data-role=draft-files] [data-role=material]")) click(li.querySelector("button"));
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(6));
    const requests = env.callsTo("/api/ext/file");
    expect(requests.map((c) => new URLSearchParams(c.search).get("purpose"))).toEqual(Array(6).fill("view"));
    expect(requests.map((c) => new URLSearchParams(c.search).get("name"))).toEqual(["resume.md", "cover.md", "case.yaml", "claims.md", "link-intro.txt", "resume.html"]);
  });

  it("a text or HTML draft is opened as plain text even if the server sent another type: nothing in it can run", async () => {
    const { env } = setup(drafted, {
      extra: { "POST /api/ext/file": () => new Response("<script>alert(1)</script>", { status: 200, headers: { "content-type": "text/html" } }) },
    });
    await env.mount();
    click(env.qa("[data-role=draft-files] [data-name='resume.html'] button")[0]);
    click(env.qa("[data-role=draft-files] [data-name='case.yaml'] button")[0]);
    await vi.waitFor(() => expect(env.urls.blobs).toHaveLength(2));
    for (const blob of env.urls.blobs) expect(blob.type).toMatch(/^text\/plain/);
  });

  it("an incomplete draft lists what exists, says so, and offers Generate (not Approve)", async () => {
    const { env } = setup({ ...ODE, materials: ["jd.md", "resume.md", "cover.md"] });
    await env.mount();
    expect(docs(env).dataset.state).toBe("draft-incomplete");
    expect(env.qa("[data-role=draft-files] [data-role=material]").map((li) => li.dataset.name)).toEqual(["resume.md", "cover.md"]);
    expect(docs(env).textContent).toMatch(/some files are missing, or Claude is still writing/);
    expect(primaries(env)).toEqual(["generate-docs"]);
    expect(env.q("button[data-action=approve-docs]")).toBeNull();
  });
});

describe("ready", () => {
  const ready = { ...ODE, status: "tailored", record_missing: [], record_missing_no_cover: [], materials: [RESUME, COVER_PDF, COVER_TXT, "jd.md", ...DRAFTS], link_live: true };

  it("lists the resume PDF and cover letter with Open buttons and says the link is live", async () => {
    const { env } = setup(ready);
    await env.mount();
    expect(docs(env).dataset.state).toBe("ready");
    expect(env.qa("[data-role=materials] > ul [data-role=material]").map((li) => li.dataset.name)).toEqual([RESUME, COVER_PDF, COVER_TXT]);
    expect(docs(env).textContent).toContain("Case-study link is live.");
    expect(env.q("button[data-action=check-docs-link]")).toBeNull();
  });

  it("a link that is not live shows the reason, the merge reminder and Check again, which asks the manager", async () => {
    const { env } = setup({ ...ready, link_live: false, link_live_reason: "case-study page not live (HTTP 404)" }, {
      extra: { "POST /api/ext/link-check": () => json({ live: true, reason: "live" }) },
    });
    await env.mount();
    expect(docs(env).textContent).toContain("not live yet");
    expect(docs(env).textContent).toContain("HTTP 404");
    expect(docs(env).textContent).toContain("gh pr merge");
    expect(docs(env).textContent).toContain("--repo <owner>/<repo>"); // your copy also has the public template as `upstream`
    expect(docs(env).textContent).not.toContain("--admin");
    click(env.q("button[data-action=check-docs-link]"));
    await vi.waitFor(() => expect(docs(env).textContent).toContain("The link is live now."));
    expect(env.callsTo("/api/ext/link-check")[0].body).toEqual({ job: ID });
  });
});

describe("Generate from the panel", () => {
  const RUNNING = { state: "running", kind: "tailor", job: ID, started_at: "2026-10-25T10:00:00.000Z", cost_usd: null, outcome: null, error: null, via: "extension" };
  const DONE = { ...RUNNING, state: "done", outcome: "ok", cost_usd: 0.4 };
  const GENERATE_TEXT = "Runs /jf-tailor with Claude on your account. Uses your Claude usage. Takes a few minutes.";

  it("a click only asks: the exact confirmation shows in the panel and nothing is sent until the second click", async () => {
    const { env } = setup(ODE);
    await env.mount();
    click(env.q("button[data-action=generate-docs]"));
    expect(env.q("[data-role=docs-confirm]").textContent).toContain(GENERATE_TEXT);
    expect(env.callsTo("/api/ext/run")).toHaveLength(0);
    expect(primaries(env)).toEqual(["confirm-generate"]);
    click(env.q("button[data-action=cancel-confirm]"));
    expect(env.q("[data-role=docs-confirm]")).toBeNull();
    expect(env.callsTo("/api/ext/run")).toHaveLength(0);
    expect(primaries(env)).toEqual(["generate-docs"]);
  });

  it("confirming posts {job, confirm: true} to /api/ext/run, shows progress with Cancel, and polls every 3 seconds", async () => {
    const { env } = setup(ODE, { extra: { "POST /api/ext/run": () => json({ ok: true, status: RUNNING }, 202) } });
    await env.mount();
    click(env.q("button[data-action=generate-docs]"));
    click(env.q("button[data-action=confirm-generate]"));
    await vi.waitFor(() => expect(env.q("[data-role=run-progress]")).not.toBeNull());
    expect(env.callsTo("/api/ext/run")[0].body).toEqual({ job: ID, confirm: true });
    expect(env.q("[data-role=run-progress]").textContent).toContain("Claude is drafting");
    expect(env.q("button[data-action=cancel-run]")).not.toBeNull();
    expect(env.q("button[data-action=generate-docs]")).toBeNull();
    expect(env.q("button[data-action=approve-docs]")).toBeNull();
    expect(env.polls.some((p) => p.ms === 3000)).toBe(true);
  });

  it("when the run is done the job list is read again and the drafted state, with its Open buttons, appears", async () => {
    let status = RUNNING;
    const { env, live } = setup(ODE, {
      extra: {
        "POST /api/ext/run": () => json({ ok: true, status: RUNNING }, 202),
        "POST /api/ext/run-status": () => json({ ok: true, status }),
      },
    });
    await env.mount();
    click(env.q("button[data-action=generate-docs]"));
    click(env.q("button[data-action=confirm-generate]"));
    await vi.waitFor(() => expect(env.q("[data-role=run-progress]")).not.toBeNull());
    const poll = env.polls.find((p) => p.ms === 3000).fn;
    await poll();
    expect(env.q("[data-role=run-progress]")).not.toBeNull(); // still running
    status = DONE;
    live.job = { ...ODE, materials: ["jd.md", ...DRAFTS] };
    await poll();
    await vi.waitFor(() => expect(docs(env).dataset.state).toBe("draft"));
    expect(env.qa("[data-role=draft-files] button[data-action=open-material]")).toHaveLength(6);
    expect(env.q("[data-role=run-progress]")).toBeNull();
    expect(primaries(env)).toEqual(["approve-docs"]);
  });

  it("while the manager gets the job ready, before there is a run, the panel says so", async () => {
    let answer;
    const { env } = setup(ODE, { extra: { "POST /api/ext/run": () => new Promise((resolve) => { answer = () => resolve(json({ ok: true, status: RUNNING }, 202)); }) } });
    await env.mount();
    click(env.q("button[data-action=generate-docs]"));
    click(env.q("button[data-action=confirm-generate]"));
    await vi.waitFor(() => expect(env.q("[data-role=generate-progress]")?.textContent).toContain("Getting the job ready"));
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    answer();
    await vi.waitFor(() => expect(env.q("[data-role=run-progress]")).not.toBeNull());
    expect(env.q("[data-role=generate-progress]")).toBeNull();
  });

  it("a queued run that never started shows the manager's own reason, not that Claude could not be started", async () => {
    const reason = "This job has no posting text, and it could not be read from the job board.";
    const { env } = setup(ODE, {
      extra: {
        "POST /api/ext/run": () => json({ ok: true, status: RUNNING }, 202),
        "POST /api/ext/run-status": () => json({ ok: true, status: { ...RUNNING, state: "failed", error: "could-not-start", refusal: reason } }),
      },
    });
    await env.mount();
    click(env.q("button[data-action=generate-docs]"));
    click(env.q("button[data-action=confirm-generate]"));
    await vi.waitFor(() => expect(env.q("[data-role=run-progress]")).not.toBeNull());
    await env.polls.find((p) => p.ms === 3000).fn();
    await vi.waitFor(() => expect(env.q("[data-role=docs-error]")?.textContent).toContain(reason));
    expect(env.callsTo("/api/ext/run-status")[0].body).toEqual({ job: ID }); // this job's own run, whatever else has started since
  });

  it("Cancel posts the job to /api/ext/run-cancel", async () => {
    const { env } = setup(ODE, {
      extra: {
        "POST /api/ext/run": () => json({ ok: true, status: RUNNING }, 202),
        "POST /api/ext/run-cancel": () => json({ ok: true, status: { ...RUNNING, state: "cancelled" } }),
      },
    });
    await env.mount();
    click(env.q("button[data-action=generate-docs]"));
    click(env.q("button[data-action=confirm-generate]"));
    await vi.waitFor(() => expect(env.q("button[data-action=cancel-run]")).not.toBeNull());
    click(env.q("button[data-action=cancel-run]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/run-cancel")).toHaveLength(1));
    expect(env.callsTo("/api/ext/run-cancel")[0].body).toEqual({ job: ID });
  });

  it("a run already going for this job (started elsewhere) shows progress on open and keeps polling", async () => {
    const { env } = setup(ODE, { run: { state: "running", kind: "tailor", job: ID, available: false, unavailable_reason: "busy" } });
    await env.mount();
    expect(env.q("[data-role=run-progress]")).not.toBeNull();
    expect(env.polls.some((p) => p.ms === 3000)).toBe(true);
  });

  it.each([
    [429, { ok: false, code: "daily-cap", error: "Daily limit reached: 8 runs were started from the panel today. Start more from the manager, or try again tomorrow." }, "Daily limit reached"],
    [422, { ok: false, error: "Claude Code (`claude`) was not found on this machine." }, "was not found on this machine"],
    [409, { ok: false, error: "Claude is working on another-job; wait or cancel." }, "Claude is working on"],
  ])("a %s refusal is shown in plain words and nothing is left running", async (status, body, words) => {
    const { env } = setup(ODE, { extra: { "POST /api/ext/run": () => json(body, status) } });
    await env.mount();
    click(env.q("button[data-action=generate-docs]"));
    click(env.q("button[data-action=confirm-generate]"));
    await vi.waitFor(() => expect(env.q("[data-role=docs-error]")).not.toBeNull());
    expect(env.q("[data-role=docs-error]").textContent).toContain(words);
    expect(env.q("[data-role=run-progress]")).toBeNull();
    expect(env.q("button[data-action=generate-docs]")).not.toBeNull();
  });

  it("another job's run disables Generate and says Claude is busy; an unavailable runner disables it and says why", async () => {
    const busy = setup(ODE, { run: { state: "running", kind: "tailor", job: "2026-10-01-other-job", available: false, unavailable_reason: "x" } });
    await busy.env.mount();
    expect(busy.env.q("button[data-action=generate-docs]").disabled).toBe(true);
    expect(docs(busy.env).textContent).toContain("Claude is busy with another job");
    const off = setup(ODE, { run: { ...IDLE, available: false, unavailable_reason: "Claude Code (`claude`) was not found on this machine." } });
    await off.env.mount();
    expect(off.env.q("button[data-action=generate-docs]").disabled).toBe(true);
    expect(docs(off.env).textContent).toContain("was not found on this machine");
  });

  it("nothing is ever sent without confirm: true, and the panel never calls the run routes on its own (many ticks, refreshes and tab events, on a not-drafted and a drafted job)", async () => {
    for (const job of [ODE, { ...ODE, materials: ["jd.md", ...DRAFTS] }]) {
      const { env } = setup(job);
      const app = await env.mount();
      for (let i = 0; i < 12; i += 1) await env.tick(60_000);
      await app.actions.refresh();
      env.chrome.tabs.onActivated.emit({});
      env.chrome.tabs.onUpdated.emit(1, { status: "complete" });
      await env.tick(60_000);
      await app.actions.refresh();
      for (const path of ["/api/ext/run", "/api/ext/approve", "/api/ext/run-cancel"]) expect(env.callsTo(path)).toHaveLength(0);
      expect(env.q("[data-role=docs-confirm]")).toBeNull();
    }
  });
});

describe("Approve documents from the panel", () => {
  const drafted = { ...ODE, materials: ["jd.md", ...DRAFTS] };
  const APPROVE_TEXT = "This creates the public case-study link for Ode and renders the PDF. The link goes live only after you merge this branch and it deploys.";

  it("asks first with the exact text and the company; the second click posts {job, confirm: true}", async () => {
    const { env, live } = setup(drafted, { extra: { "POST /api/ext/approve": () => json({ ok: true, validate: 0 }) } });
    await env.mount();
    click(env.q("button[data-action=approve-docs]"));
    expect(env.q("[data-role=docs-confirm]").textContent).toContain(APPROVE_TEXT);
    expect(env.callsTo("/api/ext/approve")).toHaveLength(0);
    expect(primaries(env)).toEqual(["confirm-approve"]);
    live.job = { ...drafted, status: "tailored", record_missing: [], record_missing_no_cover: [], materials: [RESUME, COVER_PDF, COVER_TXT, ...drafted.materials], link_live: false, link_live_reason: "case-study page not live (HTTP 404)" };
    click(env.q("button[data-action=confirm-approve]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/approve")).toHaveLength(1));
    expect(env.callsTo("/api/ext/approve")[0].body).toEqual({ job: ID, confirm: true });
    await vi.waitFor(() => expect(docs(env).dataset.state).toBe("ready"));
    expect(docs(env).textContent).toContain("Approved.");
    expect(docs(env).textContent).toContain("merge your branch");
    expect(env.q("button[data-action=check-docs-link]")).not.toBeNull();
  });

  it("a refused approval shows the server's plain message and leaves the draft in place", async () => {
    const { env } = setup(drafted, { extra: { "POST /api/ext/approve": () => json({ ok: false, error: "Approve did not finish. Open this job in the manager to see why." }, 422) } });
    await env.mount();
    click(env.q("button[data-action=approve-docs]"));
    click(env.q("button[data-action=confirm-approve]"));
    await vi.waitFor(() => expect(env.q("[data-role=docs-error]")).not.toBeNull());
    expect(env.q("[data-role=docs-error]").textContent).toContain("Approve did not finish");
    expect(docs(env).dataset.state).toBe("draft");
  });

  it("while Claude works on this job the Approve button is not offered", async () => {
    const { env } = setup(drafted, { run: { state: "running", kind: "tailor", job: ID, available: false, unavailable_reason: "x" } });
    await env.mount();
    expect(env.q("button[data-action=approve-docs]")).toBeNull();
  });
});
