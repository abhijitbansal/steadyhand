// @vitest-environment jsdom
// Find jobs and "Add this page as a job" (polish wave, W5.8). The panel starts a search only from its own two-step
// confirmation, lists the undecided results with Add / Ignore, and adds the page it is on as ONE candidate without a billed
// run. It never does any of this on LinkedIn, and it reads the page only on the applicant's click.
import { describe, expect, it, vi } from "vitest";
import { FIND_ALERTS_LOOKUP, FIND_RUN_CONFIRM, FIND_WEB_WARNING, PAGE_ADDED, PAGE_CONFIRM } from "../src/find-copy.js";
import { JOBS, click, json, makeEnv, setValue } from "./panel-env.js";

const RUN = "2026-10-26-find-0a1b2c3d";
const UNMATCHED = "https://careers.unknown.example/jobs/vp-ai?gh_jid=77&session=AAAAAAAAAAAAAAAAAAAAAAAAAAAA#apply";
const LINKEDIN = "https://www.linkedin.com/jobs/view/123/";
const RUNNING = { state: "running", kind: "find-jobs", job: RUN, mode: "boards", started_at: "2026-10-26T10:00:00Z", cost_usd: null, outcome: null, error: null, via: "extension" };
const DONE = { ...RUNNING, state: "done", outcome: "ok" };
const item = (n, over = {}) => ({
  id: `c${n}`, company: `Company ${n}`, title: `Title ${n}`, location: "Remote", pay_text: null, source: "web-search", url: `https://example.com/jobs/${n}`,
  score: null, band: null, reason: null, status: "new", filtered: null, ...over,
});
const RUNS = (items) => ({ runs: [{ run: RUN, mode: "boards", items }] });

const find = (env) => env.q("[data-role=find-section]");
/** The results are read after the panel is drawn: wait until the list (or its empty line) is there. */
const loaded = (env) => vi.waitFor(() => expect(env.qa("[data-role=candidate], [data-role=candidates-empty]").length).toBeGreaterThan(0));
const PAGE_BODY_TEXT = "About the role. We are hiring a VP of AI.";
const HTML = `<!doctype html><body><h1>VP AI</h1><p>${PAGE_BODY_TEXT}</p></body>`;

function setup({ tabUrl = UNMATCHED, extra = {}, candidates = { runs: [] }, jobs = JOBS, html = HTML, run } = {}) {
  const live = { candidates, status: DONE };
  const env = makeEnv({
    jobs, tabUrl, html, hasAccess: true,
    handlers: {
      "POST /api/ext/jobs": () => json({ jobs, ...(run ? { run } : {}) }),
      "POST /api/ext/candidates": () => json(live.candidates),
      "POST /api/ext/find-run": () => json({ ok: true, status: RUNNING }, 202),
      "POST /api/ext/run-status": () => json({ ok: true, status: live.status }),
      "POST /api/ext/run-cancel": () => json({ ok: true, status: { ...RUNNING, state: "cancelled" } }),
      "POST /api/ext/candidate-decide": () => json({ ok: true, validate: 0 }),
      "POST /api/ext/page-candidate": () => json({ ok: true, run: RUN, added: 1 }),
      ...extra,
    },
  });
  return { env, live };
}

describe("the Find jobs step", () => {
  it("offers three starts and sends confirm only on the second click", async () => {
    const { env } = setup();
    await env.mount();
    expect(find(env)).not.toBeNull();
    expect(env.qa("[data-section=find] button[data-action^=find-]").map((b) => b.dataset.action)).toEqual(["find-alerts", "find-boards", "find-free"]);
    click(env.q("button[data-action=find-boards]"));
    expect(env.callsTo("/api/ext/find-run")).toHaveLength(0);
    expect(env.q("[data-role=find-confirm]").textContent).toContain(FIND_RUN_CONFIRM);
    expect(env.q("[data-role=find-confirm]").textContent).not.toContain(FIND_WEB_WARNING);
    click(env.q("button[data-action=cancel-find-confirm]"));
    expect(env.q("[data-role=find-confirm]")).toBeNull();
    click(env.q("button[data-action=find-alerts]"));
    expect(env.q("[data-role=find-confirm]").textContent).toContain(`${FIND_RUN_CONFIRM} ${FIND_ALERTS_LOOKUP}`); // the follow-on link lookup opens web pages and can take 3 slots
    click(env.q("button[data-action=cancel-find-confirm]"));
    expect(env.callsTo("/api/ext/find-run")).toHaveLength(0);
    click(env.q("button[data-action=find-boards]"));
    click(env.q("button[data-action=confirm-find]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/find-run")).toHaveLength(1));
    expect(env.callsTo("/api/ext/find-run")[0].body).toEqual({ mode: "boards", confirm: true });
  });

  it("the web search needs a request first, shows the web warning, and sends the text", async () => {
    const { env } = setup();
    await env.mount();
    click(env.q("button[data-action=find-free]"));
    expect(env.q("[data-role=find-confirm]")).toBeNull();
    expect(env.q("[data-role=find-error]").textContent).toMatch(/Say what to search for/);
    setValue(env.q("input[name=find-text]"), "AI chief of staff roles");
    click(env.q("button[data-action=find-free]"));
    expect(env.q("[data-role=find-confirm]").textContent).toContain(`${FIND_RUN_CONFIRM} ${FIND_WEB_WARNING}`);
    expect(env.callsTo("/api/ext/find-run")).toHaveLength(0);
    click(env.q("button[data-action=confirm-find]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/find-run")).toHaveLength(1));
    expect(env.callsTo("/api/ext/find-run")[0].body).toEqual({ mode: "free", text: "AI chief of staff roles", confirm: true });
  });

  it("shows progress and Cancel while it runs, cancels by the run id, and reads the results when it ends", async () => {
    const { env } = setup();
    await env.mount();
    click(env.q("button[data-action=find-alerts]"));
    click(env.q("button[data-action=confirm-find]"));
    await vi.waitFor(() => expect(env.q("[data-role=find-progress]")).not.toBeNull());
    expect(env.q("[data-role=find-progress]").textContent).toContain("Claude is searching");
    expect(env.q("button[data-action=find-alerts]").disabled).toBe(true);
    expect(env.polls.some((p) => p.ms === 3000)).toBe(true);
    click(env.q("button[data-action=cancel-find-run]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/run-cancel")).toHaveLength(1));
    expect(env.callsTo("/api/ext/run-cancel")[0].body).toEqual({ job: RUN });

    const second = setup({ candidates: RUNS([item(1)]) });
    await second.env.mount();
    await loaded(second.env);
    click(second.env.q("button[data-action=find-boards]"));
    click(second.env.q("button[data-action=confirm-find]"));
    await vi.waitFor(() => expect(second.env.q("[data-role=find-progress]")).not.toBeNull());
    second.live.status = DONE;
    await second.env.polls.find((p) => p.ms === 3000).fn();
    await vi.waitFor(() => expect(second.env.q("[data-role=find-progress]")).toBeNull());
    expect(second.env.q("[data-role=find-notice]").textContent).toMatch(/finished/);
    await vi.waitFor(() => expect(second.env.qa("[data-role=candidate]")).toHaveLength(1));
  });

  it("shows a refusal in plain words and leaves the starts available", async () => {
    const { env } = setup({ extra: { "POST /api/ext/find-run": () => json({ ok: false, code: "daily-cap", error: "Daily limit reached: 8 runs were started from the panel today." }, 429) } });
    await env.mount();
    click(env.q("button[data-action=find-boards]"));
    click(env.q("button[data-action=confirm-find]"));
    await vi.waitFor(() => expect(env.q("[data-role=find-error]")).not.toBeNull());
    expect(env.q("[data-role=find-error]").textContent).toContain("Daily limit reached");
    expect(env.q("[data-role=find-progress]")).toBeNull();
    expect(env.q("button[data-action=find-boards]").disabled).toBe(false);
  });

  it("sends nothing on its own: ticks, refreshes and tab events start no run and decide nothing", async () => {
    const { env } = setup({ candidates: RUNS([item(1)]) });
    const app = await env.mount();
    for (let i = 0; i < 6; i += 1) await env.tick(60_000);
    await app.actions.refresh();
    env.chrome.tabs.onActivated.emit({});
    await env.tick(60_000);
    for (const path of ["/api/ext/find-run", "/api/ext/candidate-decide", "/api/ext/page-candidate", "/api/ext/run-cancel"]) expect(env.callsTo(path)).toHaveLength(0);
  });
});

describe("the candidate list", () => {
  it("lists company, title and place; never a description, and offers Add, Ignore posting and Ignore company", async () => {
    const { env } = setup({ candidates: RUNS([item(1, { band: "strong", score: 71, pay_text: "range posted", reason: "fits the scope" }), item(2)]) });
    await env.mount();
    await loaded(env);
    const rows = env.qa("[data-role=candidate]");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Company 1");
    expect(rows[0].textContent).toContain("Title 1");
    expect(rows[0].textContent).toContain("fits the scope");
    expect(rows[0].querySelectorAll("button").length).toBe(3);
    expect([...rows[0].querySelectorAll("button")].map((b) => b.dataset.action)).toEqual(["candidate-accept", "candidate-ignore-posting", "candidate-ignore-company"]);
  });

  it("a candidate decision sends run, item, decision and the reason", async () => {
    const { env } = setup({ candidates: RUNS([item(1), item(2)]) });
    await env.mount();
    await loaded(env);
    const row = env.qa("[data-role=candidate]")[1];
    setValue(row.querySelector("input[name=reason]"), "not a fit");
    click(row.querySelector("button[data-action=candidate-ignore-company]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/candidate-decide")).toHaveLength(1));
    expect(env.callsTo("/api/ext/candidate-decide")[0].body).toEqual({ run: RUN, item: "c2", decision: "ignore-company", reason: "not a fit", confirm: true });
    await vi.waitFor(() => expect(env.qa("[data-role=candidate]")).toHaveLength(1));
    click(env.q("button[data-action=candidate-accept]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/candidate-decide")).toHaveLength(2));
    expect(env.callsTo("/api/ext/candidate-decide")[1].body).toEqual({ run: RUN, item: "c1", decision: "accept", confirm: true });
  });

  it("an Add that the server refuses stays in the list with the server's own sentence", async () => {
    const { env } = setup({
      candidates: RUNS([item(1)]),
      extra: { "POST /api/ext/candidate-decide": () => json({ ok: false, error: "title holds text the exports refuse; ignore this candidate instead" }, 422) },
    });
    await env.mount();
    await loaded(env);
    click(env.q("button[data-action=candidate-accept]"));
    await vi.waitFor(() => expect(env.q("[data-role=candidate-error]")).not.toBeNull());
    expect(env.q("[data-role=candidate-error]").textContent).toContain("ignore this candidate instead");
    expect(env.qa("[data-role=candidate]")).toHaveLength(1);
  });

  it("an empty list says so and points at the manager", async () => {
    const { env } = setup();
    await env.mount();
    await loaded(env);
    expect(env.q("[data-role=candidates-empty]")).not.toBeNull();
  });
});

describe("Add this page as a job", () => {
  const button = (env) => env.q("button[data-action=add-page]");

  it("appears for an http(s) page that matches no job, and asks before it reads or sends anything", async () => {
    const { env } = setup();
    await env.mount();
    expect(button(env)).not.toBeNull();
    click(button(env));
    expect(env.q("[data-role=page-confirm]").textContent).toContain(PAGE_CONFIRM);
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
    expect(env.scripts).toEqual([]); // nothing read yet
    expect(env.q("input[name=page-title]").value).toBe("Acme CEO"); // the tab's own title, as Chrome reports it
    click(env.q("button[data-action=cancel-add-page]"));
    expect(env.q("[data-role=page-confirm]")).toBeNull();
    expect(env.scripts).toEqual([]);
  });

  it("sends the tab's title, company, normalised address and the page text on the second click, then says Added for review", async () => {
    const { env } = setup();
    await env.mount();
    click(button(env));
    setValue(env.q("input[name=page-company]"), "Unknown Corp");
    setValue(env.q("input[name=page-title]"), "VP, AI");
    click(env.q("button[data-action=confirm-add-page]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(1));
    const body = env.callsTo("/api/ext/page-candidate")[0].body;
    expect(Object.keys(body).sort()).toEqual(["company", "confirm", "text", "title", "url"]);
    expect(body).toMatchObject({ title: "VP, AI", company: "Unknown Corp", confirm: true, url: "https://careers.unknown.example/jobs/vp-ai?gh_jid=77" });
    expect(body.url).not.toContain("#");
    expect(body.text).toContain(PAGE_BODY_TEXT);
    await vi.waitFor(() => expect(env.q("[data-role=page-notice]")).not.toBeNull());
    expect(env.q("[data-role=page-notice]").textContent).toBe(PAGE_ADDED);
    expect(PAGE_ADDED).toMatch(/^Sent for review/);
    expect(button(env)).toBeNull(); // this page is a candidate now
    expect(env.callsTo("/api/ext/find-run")).toHaveLength(0); // no run, nothing billed
  });

  it("caps the page text at 20000 characters", async () => {
    const { env } = setup({ html: `<!doctype html><body><p>${"word ".repeat(10_000)}</p></body>` });
    await env.mount();
    click(button(env));
    setValue(env.q("input[name=page-company]"), "Unknown Corp");
    click(env.q("button[data-action=confirm-add-page]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(1));
    expect(env.callsTo("/api/ext/page-candidate")[0].body.text.length).toBe(20_000);
  });

  it("needs a company and a title before it reads the page", async () => {
    const { env } = setup();
    await env.mount();
    click(button(env));
    click(env.q("button[data-action=confirm-add-page]"));
    expect(env.q("[data-role=page-error]").textContent).toMatch(/company/i);
    expect(env.scripts).toEqual([]);
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
  });

  it("is not offered when the page already matches a job, or is already a candidate", async () => {
    const matched = setup({ tabUrl: JOBS[0].apply_url });
    await matched.env.mount();
    expect(button(matched.env)).toBeNull();
    const known = setup({ candidates: RUNS([item(1, { url: "https://careers.unknown.example/jobs/vp-ai?gh_jid=77" })]) });
    await known.env.mount();
    await loaded(known.env);
    expect(button(known.env)).toBeNull();
  });

  it("is not offered on a page that is not http(s)", async () => {
    const { env } = setup({ tabUrl: "chrome://extensions" });
    await env.mount();
    expect(button(env)).toBeNull();
  });

  it("is not rendered on a LinkedIn tab and the action refuses a LinkedIn url", async () => {
    const { env } = setup({ tabUrl: LINKEDIN });
    const app = await env.mount();
    expect(button(env)).toBeNull();
    expect(env.q("[data-role=page-confirm]")).toBeNull();
    await app.actions.askAddPage();
    await app.actions.addPage();
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
    expect(env.scripts).toEqual([]); // no script ran on the LinkedIn page
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
  });

  it("refuses when the tab moved to a LinkedIn page between the first click and the second", async () => {
    const { env } = setup();
    const app = await env.mount();
    click(button(env));
    setValue(env.q("input[name=page-company]"), "Unknown Corp");
    env.navigate(LINKEDIN, "Jobs | LinkedIn");
    await app.actions.refresh();
    await app.actions.addPage();
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
    expect(env.scripts).toEqual([]);
  });

  it("asks Chrome for access to this site only when it was not granted, and sends nothing when the applicant says no", async () => {
    const { env } = setup();
    env.chrome.permissions.contains.mockImplementation(async () => false);
    let first = true;
    env.chrome.scripting.executeScript.mockImplementation(async () => {
      if (first) {
        first = false;
        throw new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host.");
      }
      return [{ frameId: 0, result: "text" }];
    });
    await env.mount();
    click(button(env));
    setValue(env.q("input[name=page-company]"), "Unknown Corp");
    click(env.q("button[data-action=confirm-add-page]"));
    await vi.waitFor(() => expect(env.q("[data-role=page-error]")).not.toBeNull());
    expect(env.chrome.permissions.request).toHaveBeenCalledWith({ origins: ["https://careers.unknown.example/*"] });
    expect(env.q("[data-role=page-error]").textContent).toMatch(/not granted/);
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
  });

  it("shows the server's refusal in plain words", async () => {
    const { env } = setup({ extra: { "POST /api/ext/page-candidate": () => json({ ok: false, error: "This page could not be added as a candidate. Add it from the manager instead." }, 422) } });
    await env.mount();
    click(button(env));
    setValue(env.q("input[name=page-company]"), "Unknown Corp");
    click(env.q("button[data-action=confirm-add-page]"));
    await vi.waitFor(() => expect(env.q("[data-role=page-error]")).not.toBeNull());
    expect(env.q("[data-role=page-error]").textContent).toContain("could not be added");
    expect(button(env)).toBeNull(); // the form stays open for a retry or Not now
  });
});

describe("Find jobs: what the confirmation shows, and when the results are read", () => {
  it("the confirmation shows the request as it will be sent: one line, spaces collapsed", async () => {
    const { env } = setup();
    await env.mount();
    setValue(env.q("input[name=find-text]"), "  AI    chief   of staff  ");
    click(env.q("button[data-action=find-free]"));
    expect(env.q("[data-role=find-confirm]").textContent).toContain("Search for: AI chief of staff");
    click(env.q("button[data-action=confirm-find]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/find-run")).toHaveLength(1));
    expect(env.callsTo("/api/ext/find-run")[0].body.text).toBe("AI chief of staff");
  });

  it("the panel is drawn before the results arrive (a results call that never answers does not hold it)", async () => {
    const { env } = setup({ extra: { "POST /api/ext/candidates": () => new Promise(() => undefined) } });
    await env.mount();
    expect(env.q("[data-role=job-section]")).not.toBeNull();
    expect(find(env)).not.toBeNull();
    expect(env.callsTo("/api/ext/candidates")).toHaveLength(1);
  });

  it("a failed read is tried once more, then shown as an error; the list shows when the retry works", async () => {
    let calls = 0;
    const flaky = setup({ extra: { "POST /api/ext/candidates": () => (++calls === 1 ? json({ error: "busy" }, 500) : json(RUNS([item(1)]))) } });
    await flaky.env.mount();
    await loaded(flaky.env);
    expect(calls).toBe(2);
    expect(flaky.env.qa("[data-role=candidate]")).toHaveLength(1);
    expect(flaky.env.q("[data-role=candidates-error]")).toBeNull();

    const down = setup({ extra: { "POST /api/ext/candidates": () => json({ error: "busy" }, 500) } });
    await down.env.mount();
    await vi.waitFor(() => expect(down.env.q("[data-role=candidates-error]")).not.toBeNull());
    expect(down.env.callsTo("/api/ext/candidates")).toHaveLength(2);
  });
});

describe("a search or scoring run started in the manager", () => {
  const running = (mode) => ({ state: "running", kind: "find-jobs", job: RUN, mode, via: "manager", available: true });

  it.each([["alerts", "searching"], ["boards", "searching"], ["free", "searching"]])("a %s run shows Cancel", async (mode, word) => {
    const { env } = setup({ run: running(mode) });
    await env.mount();
    expect(env.q("[data-role=find-progress]").textContent).toContain(word);
    expect(env.q("button[data-action=cancel-find-run]")).not.toBeNull();
  });

  it.each([["score", /scoring/i], ["link", /application link/i]])("a %s run is named for what it does and has no Cancel here", async (mode, words) => {
    const { env, } = setup({ run: running(mode) });
    const app = await env.mount();
    const progress = env.q("[data-role=find-progress]");
    expect(progress.textContent).toMatch(words);
    expect(progress.textContent).not.toMatch(/searching/i);
    expect(env.q("button[data-action=cancel-find-run]")).toBeNull();
    expect(env.q("button[data-action=find-boards]").disabled).toBe(true);
    await app.actions.cancelFindRun(); // the action refuses it too
    expect(env.callsTo("/api/ext/run-cancel")).toHaveLength(0);
  });

  it("a run whose mode the panel does not know is not offered Cancel", async () => {
    const { env } = setup({ run: running(null) });
    await env.mount();
    expect(env.q("button[data-action=cancel-find-run]")).toBeNull();
  });
});

describe("Add this page as a job reads the tab fresh and never trusts the panel's copy", () => {
  const open = async (env) => {
    click(env.q("button[data-action=add-page]"));
    setValue(env.q("input[name=page-company]"), "Unknown Corp");
  };

  it("a tab that went to LinkedIn since the panel last looked is refused: nothing is read, nothing is sent", async () => {
    const { env } = setup();
    const app = await env.mount();
    await open(env);
    env.navigate(LINKEDIN, "Jobs | LinkedIn"); // no refresh: the panel still believes it is on the old page
    await app.actions.addPage();
    expect(env.chrome.tabs.get).toHaveBeenCalled();
    expect(env.q("[data-role=page-error]").textContent).toMatch(/LinkedIn/);
    expect(env.scripts).toEqual([]);
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
  });

  it("a tab that went to another page since the form opened is refused with the 'tab changed' line", async () => {
    const { env } = setup();
    const app = await env.mount();
    await open(env);
    env.navigate("https://careers.other.example/jobs/5", "Other");
    await app.actions.addPage();
    expect(env.q("[data-role=page-error]").textContent).toMatch(/tab changed/);
    expect(env.scripts).toEqual([]);
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
  });

  it("a tab that moves while the page is being read is refused, and the text read is dropped", async () => {
    const { env } = setup();
    const app = await env.mount();
    await open(env);
    const read = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      const out = await read(injection);
      env.navigate(LINKEDIN, "Jobs | LinkedIn");
      return out;
    });
    await app.actions.addPage();
    expect(env.q("[data-role=page-error]").textContent).toMatch(/LinkedIn/);
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
  });

  it("the read itself refuses a LinkedIn page: the injected function answers null there, whatever address the panel was given", async () => {
    const { env } = setup({ tabUrl: LINKEDIN });
    const app = await env.mount();
    expect(env.q("button[data-action=add-page]")).toBeNull();
    env.navigate(UNMATCHED, "VP AI"); // the panel is told the tab left LinkedIn, but the page it injects into is still a LinkedIn page
    await app.actions.refresh();
    await open(env);
    click(env.q("button[data-action=confirm-add-page]"));
    await vi.waitFor(() => expect(env.q("[data-role=page-error]")).not.toBeNull());
    expect(env.q("[data-role=page-error]").textContent).toMatch(/LinkedIn/);
    expect(env.callsTo("/api/ext/page-candidate")).toHaveLength(0);
    const read = env.scripts.filter((call) => call.func);
    expect(read).toHaveLength(1);
    expect(String(read[0].func)).toMatch(/linkedin/i);
    expect(read[0].files).toBeUndefined();
  });
});
