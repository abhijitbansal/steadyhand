import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, APPROVE_TIMEOUT_MS, REQUEST_TIMEOUT_MS, createClient } from "../src/api.js";

const BASE = "http://127.0.0.1:4827";
const TOKEN = "pair-token-pair-token-pair-token-0000";
const ok = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function fakeFetch(respond) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  impl.calls = calls;
  return impl;
}

afterEach(() => vi.useRealTimers());

describe("Generate, Cancel and Approve documents", () => {
  it("are POSTs with the pair token; Generate and Approve always carry confirm: true, Cancel the job, status nothing", async () => {
    const f = fakeFetch(() => ok({ ok: true, status: {} }));
    const api = createClient(BASE, TOKEN, f);
    await api.runStart("j-1");
    await api.runStatus();
    await api.runStatus("j-1");
    await api.runCancel("j-1");
    await api.approve("j-1");
    expect(f.calls.map((c) => [c.init.method, c.url.replace(BASE, "")])).toEqual([
      ["POST", "/api/ext/run"], ["POST", "/api/ext/run-status"], ["POST", "/api/ext/run-status"], ["POST", "/api/ext/run-cancel"], ["POST", "/api/ext/approve"],
    ]);
    expect(f.calls.map((c) => JSON.parse(c.init.body))).toEqual([{ job: "j-1", confirm: true }, {}, { job: "j-1" }, { job: "j-1" }, { job: "j-1", confirm: true }]);
    for (const { init } of f.calls) expect(new Headers(init.headers).get("x-jf-pair-token")).toBe(TOKEN);
  });

  it("a refusal is an ApiError that keeps the server's plain message", async () => {
    const api = createClient(BASE, TOKEN, fakeFetch(() => new Response(JSON.stringify({ ok: false, code: "daily-cap", error: "Daily limit reached." }), { status: 429, headers: { "content-type": "application/json" } })));
    const error = await api.runStart("j").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(429);
    expect(error.body.error).toBe("Daily limit reached.");
  });

  it("Approve waits longer than the usual 15 seconds (it renders a PDF); every other call still gives up at 15", async () => {
    vi.useFakeTimers();
    const hang = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const api = createClient(BASE, TOKEN, hang);
    const status = api.runStatus().catch((e) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);
    expect(await status).toMatchObject({ kind: "timeout" });
    let settled = false;
    const approve = api.approve("j").then(() => { settled = true; }, () => { settled = true; });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS * 2);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(APPROVE_TIMEOUT_MS);
    await approve;
    expect(settled).toBe(true);
  });
});

describe("jobsAndRun", () => {
  it("returns the jobs and the run state; jobs() still returns just the array; a missing run is null", async () => {
    const run = { state: "idle", kind: null, job: null, available: true, unavailable_reason: null };
    const api = createClient(BASE, TOKEN, fakeFetch(() => ok({ jobs: [{ id: "a" }], run })));
    expect(await api.jobsAndRun()).toEqual({ jobs: [{ id: "a" }], run, siteOn: true });
    expect(await api.jobs()).toEqual([{ id: "a" }]);
    const bare = createClient(BASE, TOKEN, fakeFetch(() => ok({ jobs: [] })));
    expect(await bare.jobsAndRun()).toEqual({ jobs: [], run: null, siteOn: true });
  });

  it("carries site_on: false as siteOn false (the case-study site is off); anything else, or nothing, reads as on", async () => {
    const off = createClient(BASE, TOKEN, fakeFetch(() => ok({ jobs: [], site_on: false })));
    expect((await off.jobsAndRun()).siteOn).toBe(false);
    for (const value of [true, "false", 0, null]) {
      const api = createClient(BASE, TOKEN, fakeFetch(() => ok({ jobs: [], site_on: value })));
      expect((await api.jobsAndRun()).siteOn, String(value)).toBe(true);
    }
  });
});

describe("fileBlobUrl opens text as plain text", () => {
  it.each(["resume.html", "resume.md", "case.yaml", "link-intro.txt", "claims.md", "x.HTM"])("%s is a text/plain blob whatever the server said", async (name) => {
    const made = [];
    const api = createClient(BASE, TOKEN, fakeFetch(() => new Response("<script>x()</script>", { status: 200, headers: { "content-type": "text/html" } })), { createObjectURL: (blob) => { made.push(blob); return "blob:x"; } });
    await api.fileBlobUrl("j", name);
    expect(made[0].type).toBe("text/plain;charset=utf-8");
    expect(await made[0].text()).toBe("<script>x()</script>");
  });

  it("a PDF keeps its own type", async () => {
    const made = [];
    const api = createClient(BASE, TOKEN, fakeFetch(() => new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } })), { createObjectURL: (blob) => { made.push(blob); return "blob:x"; } });
    await api.fileBlobUrl("j", "Jordan-Example-Resume-Acme.pdf");
    expect(made[0].type).toBe("application/pdf");
  });
});
