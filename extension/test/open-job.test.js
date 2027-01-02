import { beforeEach, describe, expect, it, vi } from "vitest";
import { APPLY_ASK_TTL_MS, getBindings, hasAutoScan, takeApplyAsk } from "../src/bindings.js";
import { bindingKey } from "../src/match.js";
import { BADGE_TEXT, askRun, isApplyRunMessage, isOpenJobMessage, openJob } from "../src/open-job.js";

const SERVER = "http://127.0.0.1:4827";
const TOKEN = "synthetic-pair-token-synthetic-pair-token";
const PAGE = { url: `${SERVER}/jobs/2026-10-13-acme-principal`, tab: { id: 3, windowId: 1 } };
const JOB_ID = "2026-10-13-acme-principal";
const TAB_ID = 42;

const JOBS = [
  { id: JOB_ID, company: "Acme", title: "Principal", status: "tailored", apply_url: "https://jobs.example.test/acme/1/apply", urls: ["https://www.linkedin.com/jobs/view/1"] },
  { id: "2026-10-14-globex-cto", company: "Globex", title: "CTO", status: "pursue", apply_url: null, urls: ["https://www.linkedin.com/jobs/view/2"] },
  { id: "2026-10-15-initech-vp", company: "Initech", title: "VP", status: "pursue", apply_url: null, urls: [] },
  { id: "2026-10-16-hooli-ceo", company: "Hooli", title: "CEO", status: "scored", apply_url: null, urls: ["https://boards.example.test/hooli/jobs/7"] },
];

function area(initial = {}) {
  const data = { ...initial };
  return { data, get: async (keys) => Object.fromEntries([].concat(keys).filter((key) => key in data).map((key) => [key, structuredClone(data[key])])), set: async (obj) => { Object.assign(data, structuredClone(obj)); }, remove: async (key) => { delete data[key]; } };
}

let chrome;
let fetchImpl;
let calls;

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  calls = [];
  chrome = {
    storage: { local: area({ "jf.server": SERVER, "jf.token": TOKEN }), session: area() },
    tabs: { create: vi.fn(async () => ({ id: TAB_ID, windowId: 1 })) },
    sidePanel: { open: vi.fn(async () => undefined) },
    action: { setBadgeText: vi.fn(async () => undefined) },
  };
  fetchImpl = vi.fn(async (url, init) => {
    calls.push({ url, method: init.method });
    return url.endsWith("/api/ext/jobs") ? reply({ jobs: JOBS }) : reply({ error: "unexpected" }, 500);
  });
});

const run = (message, sender = PAGE) => openJob(message, sender, { chrome, fetch: fetchImpl });
const open = (extra = {}) => run({ type: "jf-open-job", jobId: JOB_ID, ...extra });

describe("isOpenJobMessage", () => {
  it.each([[null], [undefined], ["jf-open-job"], [42], [[]], [{}], [{ type: "other", jobId: JOB_ID }], [{ type: "JF-OPEN-JOB" }]])("ignores %j", (message) => {
    expect(isOpenJobMessage(message)).toBe(false);
  });
  it("accepts the one shape", () => {
    expect(isOpenJobMessage({ type: "jf-open-job", jobId: JOB_ID })).toBe(true);
  });
});

describe("openJob success", () => {
  it("opens the derived URL in an active tab, remembers the pick in this browser and never writes the tracker", async () => {
    const result = await open();
    expect(result).toEqual({ ok: true, opened: true });
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: "https://jobs.example.test/acme/1/apply", active: true });
    expect(await getBindings(chrome.storage.local)).toEqual({ [bindingKey("https://jobs.example.test/acme/1/apply")]: JOB_ID });
    expect(calls).toEqual([{ url: `${SERVER}/api/ext/jobs`, method: "POST" }]); // the job list only: no /api/ext/bind
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: TAB_ID });
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled();
    expect(await hasAutoScan(chrome.storage.session, TAB_ID)).toBe(true);
  });
  it("uses a non-LinkedIn posting URL when the job has no apply URL", async () => {
    await run({ type: "jf-open-job", jobId: "2026-10-16-hooli-ceo" });
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: "https://boards.example.test/hooli/jobs/7", active: true });
  });
  it("ignores any URL the page supplies", async () => {
    await open({ url: "https://evil.example.test/phish", applyUrl: "https://evil.example.test/", tabUrl: "https://evil.example.test" });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.create.mock.calls[0][0].url).toBe("https://jobs.example.test/acme/1/apply");
  });
  it("when the side panel will not open, sets the ! badge on that tab and still succeeds", async () => {
    chrome.sidePanel.open.mockRejectedValue(new Error("sidePanel.open() may only be called in response to a user gesture."));
    const result = await open();
    expect(result).toEqual({ ok: true, opened: false });
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: TAB_ID, text: BADGE_TEXT });
    expect(BADGE_TEXT).toBe("!");
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
  });
  it("copes with a Chrome that has no sidePanel.open", async () => {
    delete chrome.sidePanel.open;
    expect(await open()).toEqual({ ok: true, opened: false });
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: TAB_ID, text: BADGE_TEXT });
  });
});

describe("openJob refusals (nothing is opened or bound)", () => {
  const nothingOpened = async () => {
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(chrome.sidePanel.open).not.toHaveBeenCalled();
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled();
    expect(await getBindings(chrome.storage.local)).toEqual({});
    expect(await hasAutoScan(chrome.storage.session, TAB_ID)).toBe(false);
  };

  it.each([
    ["another loopback port", "http://127.0.0.1:4999/jobs/x"],
    ["localhost instead of 127.0.0.1", "http://localhost:4827/jobs/x"],
    ["https on the right port", "https://127.0.0.1:4827/jobs/x"],
    ["an unrelated site", "https://evil.example.test/"],
    ["a look-alike host", "http://127.0.0.1.evil.example.test:4827/"],
    ["no sender URL", undefined],
    ["an unparseable sender URL", "not a url"],
  ])("rejects a message from %s with bad-origin, before any request", async (_label, url) => {
    expect(await run({ type: "jf-open-job", jobId: JOB_ID }, { url, tab: PAGE.tab })).toEqual({ ok: false, reason: "bad-origin" });
    expect(fetchImpl).not.toHaveBeenCalled();
    await nothingOpened();
  });

  it("rejects a sender object with no fields at all", async () => {
    expect(await run({ type: "jf-open-job", jobId: JOB_ID }, null)).toEqual({ ok: false, reason: "bad-origin" });
    await nothingOpened();
  });

  it.each([[""], [undefined]])("answers not-paired when the stored token is %j", async (token) => {
    chrome.storage.local = area(token === undefined ? { "jf.server": SERVER } : { "jf.server": SERVER, "jf.token": token });
    expect(await open()).toEqual({ ok: false, reason: "not-paired" });
    expect(fetchImpl).not.toHaveBeenCalled();
    await nothingOpened();
  });

  it("answers not-paired when the stored server is not a loopback address", async () => {
    chrome.storage.local = area({ "jf.server": "https://evil.example.test", "jf.token": TOKEN });
    expect(await open()).toEqual({ ok: false, reason: "not-paired" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [undefined], [null], [42], [["x"]], [{}], [""], ["../../etc/passwd"], ["2026-10-13-Acme"], ["2026-10-13-"], [`2026-10-13-${"a".repeat(121)}`], ["acme-principal"], [`${JOB_ID}\n`],
  ])("answers bad-job for jobId %j without a request", async (jobId) => {
    expect(await run({ type: "jf-open-job", jobId })).toEqual({ ok: false, reason: "bad-job" });
    expect(fetchImpl).not.toHaveBeenCalled();
    await nothingOpened();
  });

  it("answers unknown-job for a well-formed id the tracker does not list", async () => {
    expect(await run({ type: "jf-open-job", jobId: "2026-01-01-nobody-nothing" })).toEqual({ ok: false, reason: "unknown-job" });
    await nothingOpened();
  });

  it("answers linkedin-only when the only link on file is LinkedIn's", async () => {
    expect(await run({ type: "jf-open-job", jobId: "2026-10-14-globex-cto" })).toEqual({ ok: false, reason: "linkedin-only" });
    await nothingOpened();
  });

  it("answers no-url when the job has no link at all", async () => {
    expect(await run({ type: "jf-open-job", jobId: "2026-10-15-initech-vp" })).toEqual({ ok: false, reason: "no-url" });
    await nothingOpened();
  });

  it.each([
    [403, "not-paired"],
    [500, "server-error"],
  ])("maps a %i answer from the server to %s", async (status, reason) => {
    fetchImpl.mockResolvedValue(reply({ error: "x" }, status));
    expect(await open()).toEqual({ ok: false, reason });
    await nothingOpened();
  });

  it("answers server-unreachable when the server does not answer", async () => {
    fetchImpl.mockRejectedValue(new TypeError("fetch failed"));
    expect(await open()).toEqual({ ok: false, reason: "server-unreachable" });
    await nothingOpened();
  });

  it("answers tab-failed and binds nothing when Chrome cannot create the tab", async () => {
    chrome.tabs.create.mockRejectedValue(new Error("no window"));
    expect(await open()).toEqual({ ok: false, reason: "tab-failed" });
    expect(chrome.sidePanel.open).not.toHaveBeenCalled();
    expect(await getBindings(chrome.storage.local)).toEqual({});
  });

  it("never puts a token or a URL in a reply", async () => {
    const replies = [await open(), await run({ type: "jf-open-job", jobId: "bad" }), await run({ type: "jf-open-job", jobId: JOB_ID }, { url: "https://evil.example.test/" })];
    const text = JSON.stringify(replies);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("http");
  });
});

describe("askRun: Apply with Claude on the job page", () => {
  const NOW = 1_800_000_000_000;
  const ask = (extra = {}, sender = PAGE) => askRun({ type: "jf-apply-run", jobId: JOB_ID, ...extra }, sender, { chrome, now: () => NOW });
  const take = (windowId = 1, now = NOW + 1000) => takeApplyAsk(chrome.storage.session, windowId, now);

  it("knows its own message and no other", () => {
    expect(isApplyRunMessage({ type: "jf-apply-run", jobId: JOB_ID })).toBe(true);
    for (const odd of [null, [], "jf-apply-run", { type: "jf-open-job" }, {}]) expect(isApplyRunMessage(odd)).toBe(false);
  });
  it("stores the job as waiting to start, opens the panel beside the page and opens no tab", async () => {
    expect(await ask()).toEqual({ ok: true, opened: true });
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: PAGE.tab.id });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled(); // nothing starts here: the panel asks the manager
    expect(await take()).toEqual({ job: JOB_ID, tabId: PAGE.tab.id, windowId: 1, at: NOW });
    expect(await take()).toBe(null); // used once
  });
  it("a panel that will not open leaves the badge, and the start waits", async () => {
    chrome.sidePanel.open.mockRejectedValue(new Error("needs a user gesture"));
    expect(await ask()).toEqual({ ok: true, opened: false });
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: PAGE.tab.id, text: BADGE_TEXT });
    expect(await take()).toMatchObject({ job: JOB_ID });
  });
  it("waits for the panel of its own window, and not for ever", async () => {
    await ask();
    expect(await take(2)).toBe(null);
    expect(await take(1, NOW + APPLY_ASK_TTL_MS + 1)).toBe(null);
    expect(await take(1)).toBe(null); // an old one is gone, not kept
  });
  it.each([
    ["another port", {}, { ...PAGE, url: "http://127.0.0.1:9999/jobs/x" }, "bad-origin"],
    ["a sender without a tab", {}, { url: PAGE.url }, "bad-origin"],
    ["an odd job id", { jobId: "../x" }, PAGE, "bad-job"],
  ])("refuses %s, and nothing waits", async (_what, extra, sender, reason) => {
    expect(await ask(extra, sender)).toEqual({ ok: false, reason });
    expect(chrome.sidePanel.open).not.toHaveBeenCalled();
    expect(chrome.storage.session.data).toEqual({});
  });
  it("refuses when the extension is not paired", async () => {
    chrome.storage.local = area();
    expect(await ask()).toEqual({ ok: false, reason: "not-paired" });
  });
});
