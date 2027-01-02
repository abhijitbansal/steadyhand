import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { submissionSignals } from "../src/submission.js";

function event() {
  const listeners = [];
  return { addListener: (fn) => listeners.push(fn), emit: (...args) => Promise.all(listeners.map((fn) => fn(...args))) };
}
function eventWithResult() {
  const listeners = [];
  return { addListener: (fn) => listeners.push(fn), listeners };
}
function area(initial = {}) {
  const data = { ...initial };
  return { data, get: async (keys) => Object.fromEntries([].concat(keys).filter((key) => key in data).map((key) => [key, data[key]])), set: async (obj) => { Object.assign(data, obj); }, remove: async (key) => { delete data[key]; } };
}

let chrome;
beforeEach(async () => {
  vi.resetModules();
  chrome = {
    tabs: { onRemoved: event(), onUpdated: event(), create: vi.fn(async () => ({ id: 42, windowId: 1 })) },
    runtime: { id: "ext", onMessageExternal: eventWithResult(), onMessage: eventWithResult() },
    sidePanel: { setPanelBehavior: vi.fn(async () => {}), open: vi.fn(async () => {}) },
    action: { setBadgeText: vi.fn(async () => {}) },
    storage: { session: area({ tabSessions: { 5: { key: "https://x.test/a", state: "in-progress" }, 6: { key: "https://x.test/b", state: "in-progress" } } }), local: area() },
  };
  globalThis.chrome = chrome;
  await import("../src/background.js");
});
afterEach(() => { delete globalThis.chrome; });

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("background service worker", () => {
  it("opens the side panel from the toolbar button", () => {
    expect(chrome.sidePanel.setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
  });
  it("drops a closed tab's session flag", async () => {
    await chrome.tabs.onRemoved.emit(5);
    await flush();
    expect(Object.keys(chrome.storage.session.data.tabSessions)).toEqual(["6"]);
  });
  it("drops the flag when the tab navigates to another page, keeps it for the same page", async () => {
    await chrome.tabs.onUpdated.emit(5, { url: "https://x.test/a?utm_source=x#top" });
    await chrome.tabs.onUpdated.emit(6, { url: "https://x.test/elsewhere" });
    await flush();
    expect(Object.keys(chrome.storage.session.data.tabSessions)).toEqual(["5"]);
  });
  it("ignores updates without a URL and never touches the local area", async () => {
    await chrome.tabs.onUpdated.emit(5, { status: "complete" });
    await flush();
    expect(Object.keys(chrome.storage.session.data.tabSessions)).toEqual(["5", "6"]);
    expect(chrome.storage.local.data).toEqual({});
  });

  describe("the page hold", () => {
    const page = (extra = {}) => ({ id: "ext", tab: { id: 7 }, frameId: 0, url: "https://x.test/apply/1", ...extra });
    const send = (message, sender) => new Promise((resolve) => { const kept = chrome.runtime.onMessage.listeners.map((fn) => fn(message, sender, resolve)); if (!kept.includes(true)) resolve("no answer"); });
    beforeEach(() => {
      chrome.scripting = { getRegisteredContentScripts: async () => [], unregisterContentScripts: vi.fn(async () => {}) };
      chrome.storage.session.data.holdRun = { runKey: "a/1", origins: ["https://x.test"], url: "https://x.test/apply/1", tabsBefore: [5], tabId: null, extra: [], mode: "on", text: "Held" };
    });
    it("tells a page of the run to hold, and a tab from before to be free", async () => {
      expect(await send({ type: "jf-hold-mode" }, page())).toEqual({ mode: "on", text: "Held" });
      expect(await send({ type: "jf-hold-mode" }, page({ tab: { id: 5 } }))).toEqual({ mode: "off", text: "" });
    });
    it("answers only this extension's own pages, and only that message", async () => {
      expect(await send({ type: "jf-hold-mode" }, page({ id: "other" }))).toBe("no answer");
      expect(await send({ type: "jf-hold-mode" }, { id: "ext", url: "chrome-extension://ext/src/panel.html" })).toBe("no answer");
      expect(await send({ type: "jf-hold-mode", mode: "off" }, page())).toEqual({ mode: "on", text: "Held" });
      expect(await send({ type: "other" }, page())).toBe("no answer");
    });
    it("says to hold when its own storage fails", async () => {
      chrome.storage.session.get = async () => { throw new Error("broken"); };
      expect(await send({ type: "jf-hold-mode" }, page())).toEqual({ mode: "on", text: "" });
    });
  });

  describe("the submission watch", () => {
    const FORM = "https://x.test/apply/1";
    const SNAPSHOT = { job: "acme-ceo", tabUrl: FORM, ats: "greenhouse", rows: [{ label: "Email", type: "text", value: "a@b.test", source: "bank", read_back: true }], filledLabels: ["Email"], uploadedNames: [] };
    const NOW = 5_000_000;
    const watcher = (extra = {}) => ({ job: "acme-ceo", origin: "https://x.test", startedAt: NOW, deadline: NOW + 30 * 60 * 1000, baseline: [], textWatch: false, ignore: [], candidate: null, ...extra });
    let clock;
    const watching = (extra) => {
      chrome.storage.session.data.tabSessions = { 5: { key: FORM, state: "in-progress" } };
      chrome.storage.session.data.recordSnapshots = { 5: SNAPSHOT };
      chrome.storage.session.data.submitWatch = { 5: watcher(extra) };
    };
    const stored = () => chrome.storage.session.data;
    beforeEach(() => {
      clock = vi.spyOn(Date, "now").mockReturnValue(NOW + 60_000);
      globalThis.fetch = vi.fn(async () => new Response("{}"));
    });
    afterEach(() => { clock.mockRestore(); delete globalThis.fetch; });

    it("keeps the tab session and the record snapshot when the watched tab moves to another page of the same site", async () => {
      watching();
      await chrome.tabs.onUpdated.emit(5, { url: "https://x.test/apply/2" });
      await flush();
      expect(stored().tabSessions[5]).toBeTruthy();
      expect(stored().recordSnapshots[5]).toEqual(SNAPSHOT);
      expect(stored().submitWatch[5].candidate).toBeNull();
    });

    it("sets a candidate (id, source and a fixed sentence) when the address looks like a confirmation, and records nothing", async () => {
      watching();
      await chrome.tabs.onUpdated.emit(5, { url: "https://x.test/apply/1/thank-you?token=abc123" }, { url: "https://x.test/apply/1/thank-you?token=abc123", title: "Acme" });
      await flush();
      expect(stored().submitWatch[5].candidate).toEqual({ id: "url:path:thank", key: expect.stringMatching(/^url:path:thank@[0-9a-f]+$/), source: "url", describe: "the page address has \u201Cthank\u201D in its path" });
      expect(JSON.stringify(stored())).not.toContain("abc123");
      expect(stored().recordSnapshots[5]).toEqual(SNAPSHOT); // still there for the tap
      expect(globalThis.fetch).not.toHaveBeenCalled(); // the worker talks to the manager only for the Apply button
      expect(chrome.tabs.create).not.toHaveBeenCalled();
    });

    it("sets a candidate from a title change alone", async () => {
      watching();
      await chrome.tabs.onUpdated.emit(5, { title: "Application submitted" }, { url: FORM, title: "Application submitted" });
      await flush();
      expect(stored().submitWatch[5].candidate).toMatchObject({ source: "title", id: "title:application submitted" });
    });

    it("ignores a signal that was on the page before the fill began", async () => {
      watching({ baseline: [submissionSignals({ url: "https://x.test/thank-you" })[0].key] });
      await chrome.tabs.onUpdated.emit(5, { url: "https://x.test/thank-you" });
      await flush();
      expect(stored().submitWatch[5].candidate).toBeNull();
      expect(stored().tabSessions[5]).toBeTruthy();
    });

    it("drops the session, the snapshot and the watch when the tab goes to another site", async () => {
      watching();
      await chrome.tabs.onUpdated.emit(5, { url: "https://other.test/thank-you" });
      await flush();
      expect(stored().tabSessions).toEqual({});
      expect(stored().recordSnapshots).toEqual({});
      expect(stored().submitWatch).toEqual({});
    });

    it("drops everything on the first event after the 30 minute deadline, even a confirmation page of the same site", async () => {
      watching();
      clock.mockReturnValue(NOW + 30 * 60 * 1000 + 1);
      await chrome.tabs.onUpdated.emit(5, { url: "https://x.test/thank-you" });
      await flush();
      expect(stored().tabSessions).toEqual({});
      expect(stored().recordSnapshots).toEqual({});
      expect(stored().submitWatch).toEqual({});
    });

    it("a closed tab ends its watch", async () => {
      watching();
      await chrome.tabs.onRemoved.emit(5);
      await flush();
      expect(stored().submitWatch).toEqual({});
      expect(stored().recordSnapshots).toEqual({});
    });

    describe("expired watches are swept, whichever tab they belong to", () => {
      const expiredNextToFresh = () => {
        chrome.storage.session.data.tabSessions = { 5: { key: FORM, state: "in-progress" }, 6: { key: FORM, state: "in-progress" } };
        chrome.storage.session.data.recordSnapshots = { 5: SNAPSHOT, 6: SNAPSHOT };
        chrome.storage.session.data.submitWatch = { 5: watcher({ deadline: NOW - 1 }), 6: watcher() };
      };
      const onlyTabSix = () => {
        expect(Object.keys(stored().submitWatch)).toEqual(["6"]);
        expect(Object.keys(stored().recordSnapshots)).toEqual(["6"]);
        expect(Object.keys(stored().tabSessions)).toEqual(["6"]);
      };

      it("on any tab event, even one for a tab with no watch", async () => {
        expiredNextToFresh();
        await chrome.tabs.onUpdated.emit(99, { status: "complete" });
        await flush();
        onlyTabSix();
      });

      it("when a tab closes", async () => {
        expiredNextToFresh();
        await chrome.tabs.onRemoved.emit(42);
        await flush();
        onlyTabSix();
      });

      it("on a message from the manager, whatever it says", async () => {
        expiredNextToFresh();
        chrome.runtime.onMessageExternal.listeners[0]({ type: "other" }, {}, () => undefined);
        await flush();
        onlyTabSix();
      });

      it("when the worker starts", async () => {
        expiredNextToFresh();
        vi.resetModules();
        await import("../src/background.js");
        await flush();
        onlyTabSix();
      });

      it("leaves a watch that has not run out, and writes nothing when there is nothing to sweep", async () => {
        watching();
        const before = JSON.stringify(stored());
        const set = vi.spyOn(chrome.storage.session, "set");
        await chrome.tabs.onUpdated.emit(99, { status: "complete" });
        await flush();
        expect(JSON.stringify(stored())).toBe(before);
        expect(set).not.toHaveBeenCalled();
      });
    });

    it("a tab with no watch behaves as before: a title change does nothing, another page drops the flag", async () => {
      chrome.storage.session.data.submitWatch = {};
      await chrome.tabs.onUpdated.emit(5, { title: "Application submitted" }, { url: "https://x.test/a", title: "Application submitted" });
      await flush();
      expect(Object.keys(stored().tabSessions)).toEqual(["5", "6"]);
      await chrome.tabs.onUpdated.emit(6, { url: "https://x.test/elsewhere" });
      await flush();
      expect(Object.keys(stored().tabSessions)).toEqual(["5"]);
    });

    it("never calls the manager, opens a tab or writes to the local area on any of these events", async () => {
      watching();
      await chrome.tabs.onUpdated.emit(5, { url: "https://x.test/confirmation" });
      await chrome.tabs.onUpdated.emit(5, { title: "Thank you" }, { url: "https://x.test/confirmation", title: "Thank you" });
      await flush();
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(chrome.tabs.create).not.toHaveBeenCalled();
      expect(chrome.storage.local.data).toEqual({});
    });
  });

  describe("external messages from the local manager's Apply button", () => {
    const SERVER = "http://127.0.0.1:4827";
    const sender = { url: `${SERVER}/jobs/2026-10-13-acme-principal` };
    const message = { type: "jf-open-job", jobId: "2026-10-13-acme-principal" };
    const listener = () => chrome.runtime.onMessageExternal.listeners[0];
    const respond = (msg, from) => new Promise((resolve) => { const keep = listener()(msg, from, resolve); if (keep !== true) resolve("no-response"); });

    it("registers exactly one listener", () => {
      expect(chrome.runtime.onMessageExternal.listeners).toHaveLength(1);
    });
    it("answers a jf-open-job message asynchronously (returns true) with the handler's reply", async () => {
      chrome.storage.local.data = {};
      expect(await respond(message, sender)).toEqual({ ok: false, reason: "not-paired" });
    });
    it("opens the tab when paired and the sender is the paired origin", async () => {
      await chrome.storage.local.set({ "jf.server": SERVER, "jf.token": "synthetic-pair-token-synthetic-pair-token" });
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ jobs: [{ id: message.jobId, apply_url: "https://jobs.example.test/a/apply", urls: [] }] }), { status: 200, headers: { "content-type": "application/json" } }));
      expect(await respond(message, sender)).toEqual({ ok: true, opened: true });
      expect(chrome.tabs.create).toHaveBeenCalledWith({ url: "https://jobs.example.test/a/apply", active: true });
      delete globalThis.fetch;
    });
    it("keeps a jf-apply-run message for the panel and opens no tab", async () => {
      await chrome.storage.local.set({ "jf.server": SERVER, "jf.token": "synthetic-pair-token-synthetic-pair-token" });
      expect(await respond({ type: "jf-apply-run", jobId: message.jobId }, { ...sender, tab: { id: 3, windowId: 1 } })).toEqual({ ok: true, opened: true });
      expect(chrome.storage.session.data.applyAsk).toMatchObject({ job: message.jobId, tabId: 3 });
      expect(chrome.tabs.create).not.toHaveBeenCalled();
    });
    it("refuses a page on another port", async () => {
      await chrome.storage.local.set({ "jf.server": SERVER, "jf.token": "synthetic-pair-token-synthetic-pair-token" });
      expect(await respond(message, { url: "http://127.0.0.1:9999/" })).toEqual({ ok: false, reason: "bad-origin" });
      expect(chrome.tabs.create).not.toHaveBeenCalled();
    });
    it.each([[null], ["hello"], [{ type: "other" }], [[]], [{}]])("does not answer %j (no response, listener returns false)", async (odd) => {
      expect(await respond(odd, sender)).toBe("no-response");
      expect(chrome.tabs.create).not.toHaveBeenCalled();
    });
  });

  describe("pair messages from the /pair page", () => {
    const SERVER = "http://127.0.0.1:4827";
    const TOKEN = "synthetic-pair-token-0123456789abcdef";
    const from = { origin: SERVER, url: `${SERVER}/pair` };
    const pair = (extra = {}) => ({ type: "pair", base: SERVER, token: TOKEN, ...extra });
    const listener = () => chrome.runtime.onMessageExternal.listeners[0];
    const respond = (msg, sender) => new Promise((resolve) => { const keep = listener()(msg, sender, resolve); if (keep !== true) resolve("no-response"); });

    it("holds the pair as pending, answers ok asynchronously and saves no settings", async () => {
      expect(await respond(pair(), from)).toEqual({ ok: true });
      expect(chrome.storage.session.data["jf.pendingPair"]).toMatchObject({ base: SERVER, token: TOKEN });
      expect(chrome.storage.local.data).toEqual({});
    });
    it("refuses a page other than /pair with a fixed word, holds nothing and never echoes the token", async () => {
      const reply = await respond(pair(), { origin: SERVER, url: `${SERVER}/jobs/2026-10-13-acme-principal` });
      expect(reply).toEqual({ ok: false, reason: "bad-page" });
      expect(JSON.stringify(reply)).not.toContain(TOKEN);
      expect(chrome.storage.session.data["jf.pendingPair"]).toBeUndefined();
    });
    it("refuses another port", async () => {
      expect(await respond(pair(), { origin: "http://127.0.0.1:9999", url: "http://127.0.0.1:9999/pair" })).toEqual({ ok: false, reason: "bad-origin" });
      expect(chrome.storage.session.data["jf.pendingPair"]).toBeUndefined();
    });
    it("gives a pair message with an extra key no answer and holds nothing", async () => {
      expect(await respond(pair({ extra: 1 }), from)).toBe("no-response");
      expect(chrome.storage.session.data["jf.pendingPair"]).toBeUndefined();
    });
    it("purges an expired pending pair (and its token) in the worker's sweep, keeps a fresh one", async () => {
      const now = Date.now();
      chrome.storage.session.data["jf.pendingPair"] = { base: SERVER, token: TOKEN, at: now - 10 * 60_000 - 1000 };
      await respond({ type: "other" }, from); // any external message sweeps
      await flush();
      expect(chrome.storage.session.data["jf.pendingPair"]).toBeUndefined();
      chrome.storage.session.data["jf.pendingPair"] = { base: SERVER, token: TOKEN, at: now };
      await respond({ type: "other" }, from);
      await flush();
      expect(chrome.storage.session.data["jf.pendingPair"]).toMatchObject({ token: TOKEN });
    });
    it("a second pair message from the same origin right after the first is refused too-fast and the first stays", async () => {
      expect(await respond(pair(), from)).toEqual({ ok: true });
      const first = structuredClone(chrome.storage.session.data["jf.pendingPair"]);
      const reply = await respond(pair({ token: "second-token-second-token-second-11" }), from);
      expect(reply).toEqual({ ok: false, reason: "too-fast" });
      expect(chrome.storage.session.data["jf.pendingPair"]).toEqual(first);
    });
    it("a pair message that wakes the worker over an expired entry leaves the NEW entry in place", async () => {
      const now = Date.now();
      chrome.storage.session.data["jf.pendingPair"] = { base: SERVER, token: "old-token-old-token-old-token-0000", at: now - 10 * 60_000 - 1000 };
      expect(await respond(pair(), from)).toEqual({ ok: true });
      await flush();
      expect(chrome.storage.session.data["jf.pendingPair"]).toMatchObject({ base: SERVER, token: TOKEN });
      expect(chrome.storage.session.data["jf.pendingPair"].at).toBeGreaterThanOrEqual(now);
    });
    it("a stale sweep that read the expired entry cannot delete the new one (compare-and-remove)", async () => {
      const now = Date.now();
      const session = chrome.storage.session;
      session.data["jf.pendingPair"] = { base: SERVER, token: "old-token-old-token-old-token-0000", at: now - 10 * 60_000 - 1000 };
      const realGet = session.get;
      let swapped = false;
      session.get = async (key) => {
        const result = await realGet(key);
        if (!swapped && key === "jf.pendingPair") { swapped = true; session.data["jf.pendingPair"] = { base: SERVER, token: TOKEN, at: now }; } // lands right after the sweep's read
        return result;
      };
      await respond({ type: "other" }, from);
      await flush();
      expect(session.data["jf.pendingPair"]).toMatchObject({ token: TOKEN });
    });
    it("still answers jf-open-job as before", async () => {
      expect(await respond({ type: "jf-open-job", jobId: "2026-10-13-acme-principal" }, { url: `${SERVER}/jobs/x` })).toEqual({ ok: false, reason: "not-paired" });
    });
  });
});
