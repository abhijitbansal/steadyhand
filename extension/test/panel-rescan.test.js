// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { startWatch, getWatchers } from "../src/watch.js";
import { JOBS, TAB_URL, click, makeEnv } from "./panel-env.js";

// Returning to a tab the panel had scanned scans it again by itself: read-only, a fresh scan (never the old plan, never a fill),
// only while the tab, the job and the page address (apart from its hash) are the ones that were scanned.

const TAB_ID = 11;
const other = { id: 21, windowId: 3, url: "https://news.example.test/", title: "News", status: "complete" };
const rows = (env) => env.qa("[data-role=plan-row]").map((row) => row.dataset.label);
const wrote = (env) => env.scripts.some((call) => call.func && /applyPlan|applyAll|attachFile/.test(String(call.func)));

/** A panel that has scanned the page once, with another tab to go to. */
async function scanned(options = {}) {
  const env = makeEnv({ extraTabs: [other], ...options });
  env.tab.status = "complete";
  await env.mount();
  click(env.q("button[data-action=scan]"));
  await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
  await vi.waitFor(() => expect(env.q("button[data-action=scan]").disabled).toBe(false));
  return env;
}

const leave = async (env) => {
  env.activate(other);
  await vi.waitFor(() => expect(env.q("[data-role=plan]")).toBeNull());
};
const comeBack = (env) => env.activate(env.tab);

describe("returning to a scanned tab", () => {
  it("scans again by itself and shows the plan, without a press on Scan", async () => {
    const env = await scanned();
    await leave(env);
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
    comeBack(env);
    await vi.waitFor(() => expect(rows(env)).toContain("First name"));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2);
  });

  it("never fills, and never reuses the old plan: a field the page gained while the tab was away is in the new plan", async () => {
    const env = await scanned();
    await leave(env);
    const added = env.page.window.document.createElement("label");
    added.innerHTML = `Nickname <input name="nick">`;
    env.page.window.document.querySelector("form").append(added);
    comeBack(env);
    await vi.waitFor(() => expect(rows(env)).toContain("Nickname"));
    expect(wrote(env)).toBe(false);
    expect(env.pageValue("first")).toBe("");
    expect(env.callsTo("/api/ext/record")).toEqual([]);
  });

  it("does not bring back what an earlier Fill reported: only the plan is rebuilt", async () => {
    const env = await scanned();
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=filled] li").length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(env.q("button[data-action=scan]").disabled).toBe(false));
    await leave(env);
    comeBack(env);
    await vi.waitFor(() => expect(rows(env)).toContain("First name"));
    expect(env.q("[data-role=filled]")).toBeNull();
    expect(env.q("[data-role=skipped]")).toBeNull();
    expect(env.q("[data-role=mismatch]")).toBeNull();
  });

  it("keeps a running submission watch: the automatic scan is not the applicant's new scan", async () => {
    const env = await scanned();
    await startWatch(env.session, TAB_ID, { job: "acme-ceo", url: TAB_URL, baseline: {}, textWatch: false, now: env.clock.now });
    await leave(env);
    comeBack(env);
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2));
    await vi.waitFor(() => expect(env.q("button[data-action=scan]").disabled).toBe(false));
    expect(Object.keys(await getWatchers(env.session))).toEqual([String(TAB_ID)]);
  });

  it("scans again when only the hash of the address changed", async () => {
    const env = await scanned();
    await leave(env);
    env.navigate(TAB_URL.replace("#apply", "#step-2"));
    comeBack(env);
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2));
  });

  it("does not scan when the applicant never scanned this tab", async () => {
    const env = makeEnv({ extraTabs: [other] });
    env.tab.status = "complete";
    await env.mount();
    env.activate(other);
    await vi.waitFor(() => expect(env.q("[data-role=job-header]")).toBeNull());
    comeBack(env);
    await vi.waitFor(() => expect(env.q("[data-role=job-header]")).not.toBeNull());
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
    expect(env.scripts.filter((call) => call.func)).toEqual([]);
  });

  it("does not scan when the address changed beyond its hash", async () => {
    const env = await scanned();
    await leave(env);
    env.navigate("https://boards.greenhouse.io/acme/jobs/101/application");
    comeBack(env);
    await vi.waitFor(() => expect(env.q("[data-role=job-header]")).not.toBeNull());
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
    expect(env.q("[data-role=plan]")).toBeNull();
  });

  it("does not scan when the tab now belongs to another job", async () => {
    const env = await scanned();
    await leave(env);
    env.navigate("https://careers.initech.example.test/apply/9");
    comeBack(env);
    await vi.waitFor(() => expect(env.q("[data-role=job-header]")?.textContent ?? "").toContain("Initech"));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
  });

  it("waits for a page that is still loading and scans once it has finished", async () => {
    const env = await scanned();
    await leave(env);
    env.tab.status = "loading";
    comeBack(env);
    await vi.waitFor(() => expect(env.q("[data-role=job-header]")).not.toBeNull());
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
    env.tab.status = "complete";
    env.chrome.tabs.onUpdated.emit(TAB_ID, { status: "complete" });
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2));
  });

  it("says nothing when Chrome no longer lets the extension read the tab, and never asks for access", async () => {
    const env = await scanned();
    await leave(env);
    env.chrome.scripting.executeScript.mockImplementation(async () => { throw new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host."); });
    comeBack(env);
    await vi.waitFor(() => expect(env.q("[data-role=job-header]")).not.toBeNull());
    await vi.waitFor(() => expect(env.q("button[data-action=scan]").disabled).toBe(false));
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    expect(env.q("[data-role=fill-error]")).toBeNull();
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
  });

  it("scans again only once per return", async () => {
    const env = await scanned();
    await leave(env);
    comeBack(env);
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
    env.chrome.tabs.onUpdated.emit(TAB_ID, { status: "complete" });
    env.chrome.tabs.onActivated.emit({});
    await vi.waitFor(() => expect(env.chrome.tabs.query.mock.calls.length).toBeGreaterThan(8));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2);
  });
});

describe("leaving again while the automatic scan runs", () => {
  /** A fill-plan answer the test releases by hand. */
  function gate() {
    let open;
    const opened = new Promise((resolve) => { open = resolve; });
    return { opened, open };
  }

  it("drops the late answer: no plan, no 'tab changed' notice on the tab the applicant is on now", async () => {
    const hold = gate();
    let calls = 0;
    const env = await scanned({
      handlers: {
        "POST /api/ext/fillplan": async (body) => {
          calls += 1;
          if (calls === 2) await hold.opened;
          return new Response(JSON.stringify(body.fields.map((f) => ({ id: f.id, label: f.label, widget: f.widget, action: "manual", key: null, value: null, chosen_option: null, reason: "" }))), { status: 200, headers: { "content-type": "application/json" } });
        },
      },
    });
    await leave(env);
    comeBack(env);
    await vi.waitFor(() => expect(calls).toBe(2));
    await leave(env);
    hold.open();
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.q("[data-role=tab-changed]")).toBeNull();
    expect(env.q("[data-role=plan]")).toBeNull();
    // and the next return still rescans: the interrupted scan did not forget that the tab was scanned
    comeBack(env);
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan")).toHaveLength(3));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
  });
});

describe("returning to a scanned LinkedIn tab", () => {
  const LINKEDIN = "https://www.linkedin.com/jobs/view/123/";
  const job = { ...JOBS[0], urls: [LINKEDIN], apply_url: LINKEDIN };

  it("does not scan by itself: no script runs on a LinkedIn page without a click", async () => {
    const env = await scanned({ tabUrl: LINKEDIN, jobs: [job] });
    await leave(env);
    const scriptsBefore = env.scripts.length;
    comeBack(env);
    await vi.waitFor(() => expect(env.q("[data-role=job-header]")).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
    expect(env.scripts.length).toBe(scriptsBefore);
    expect(env.q("[data-role=plan]")).toBeNull();
  });

  it("the Scan button still works there, read-only", async () => {
    const env = await scanned({ tabUrl: LINKEDIN, jobs: [job] });
    await leave(env);
    comeBack(env);
    await vi.waitFor(() => expect(env.q("button[data-action=scan]")).not.toBeNull());
    const before = env.page.window.document.documentElement.outerHTML;
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
    expect(wrote(env)).toBe(false);
    expect(env.page.window.document.documentElement.outerHTML).toBe(before);
  });
});

describe("the automatic scan and the other buttons", () => {
  it("writes nothing to session storage: no in-progress mark, no watch change", async () => {
    const env = await scanned();
    await leave(env);
    env.session.writes.length = 0;
    comeBack(env);
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2));
    await vi.waitFor(() => expect(env.q("button[data-action=scan]").disabled).toBe(false));
    expect(env.session.writes).toEqual([]);
  });

  it("Fill and attach pressed while the tab is still loading: one scan of its own, no double scan, the result stands", async () => {
    const RESUME = "Jordan-Example-Resume-Acme.pdf";
    const job = { ...JOBS[0], materials: [RESUME], link_live: true };
    const html = `<!doctype html><body><form><label>First name <input name="first"></label><label>Email <input type="email" name="email"></label>
      <div><label for="resume">Resume/CV</label><input type="file" id="resume"></div></form></body>`;
    const env = await scanned({ html, jobs: [job], handlers: { "POST /api/ext/file": () => new Response("bytes", { status: 200 }) } });
    await leave(env);
    env.tab.status = "loading";
    comeBack(env);
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]")).not.toBeNull());
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-done], [data-role=attach-stopped]")).not.toBeNull());
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
    env.tab.status = "complete";
    env.chrome.tabs.onUpdated.emit(TAB_ID, { status: "complete" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2); // the first scan, then Fill and attach's own: the pending rescan did not run on top
    expect(env.shim.filesOf(env.page.window.document.getElementById("resume")).map((f) => f.name)).toEqual([RESUME]);
    expect(env.q("[data-role=attach-done]")).not.toBeNull();
  });

  it("an application already recorded as applied: the rescan is still read-only", async () => {
    const applied = { ...JOBS[0], status: "applied" };
    const env = await scanned({ jobs: [applied] });
    await leave(env);
    comeBack(env);
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
    expect(wrote(env)).toBe(false);
    expect(env.pageValue("first")).toBe("");
    expect(env.callsTo("/api/ext/record")).toEqual([]);
    expect(env.callsTo("/api/ext/file")).toEqual([]);
  });
});
