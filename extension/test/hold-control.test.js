// hold-control.js: putting the hold on the run's tab, and knowing that it is on in every frame that matters.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addHeldSite, answerMode, armHold, checkHold, dropHold, holdRun, protectForm, setHold } from "../src/hold-control.js";

const SITE = "https://jobs.example.test";
const ATS = "https://boards.embed.test";
const START = { runKey: "2027-01-01-acme-ceo/1", origins: [SITE], url: `${SITE}/acme/1` };
const report = (extra = {}) => ({ mode: "on", scan: "", blocked: 0, changed: [], unsorted: 0, frames: [], ...extra });

let chrome;
let frames; // tabId -> [{ frameId, origin, hold: null | report }]
let calls;
let granted;
beforeEach(() => {
  frames = new Map();
  calls = [];
  granted = new Set([`${SITE}/*`]);
  const data = {};
  const registered = new Map();
  chrome = {
    runtime: { id: "ext" },
    data, registered,
    tabs: { query: vi.fn(async () => [{ id: 1 }, { id: 2 }]), get: vi.fn(async (id) => { if (!frames.has(id)) throw new Error("No tab with id"); return { id, url: frames.get(id).url ?? `${SITE}/acme/1` }; }) },
    permissions: { contains: vi.fn(async ({ origins }) => origins.every((one) => granted.has(one))) },
    storage: { session: { get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}), set: async (next) => { Object.assign(data, structuredClone(next)); }, remove: async (key) => { delete data[key]; } } },
    scripting: {
      getRegisteredContentScripts: async ({ ids }) => ids.filter((id) => registered.has(id)).map((id) => registered.get(id)),
      registerContentScripts: vi.fn(async (list) => { for (const one of list) { if (registered.has(one.id)) throw new Error(`Duplicate script ID '${one.id}'`); registered.set(one.id, one); } }),
      updateContentScripts: vi.fn(async (list) => { for (const one of list) { if (!registered.has(one.id)) throw new Error("no such script"); registered.set(one.id, { ...registered.get(one.id), ...one }); } }),
      unregisterContentScripts: vi.fn(async ({ ids }) => { for (const id of ids) registered.delete(id); }),
      // Each frame runs the function against its own small page: { __jf: { hold } }, location and window.top.
      executeScript: vi.fn(async ({ target, func, files, args = [] }) => {
        if (files) return calls.push([target.tabId, "files", target.allFrames, ...files]);
        const all = frames.get(target.tabId);
        if (!all) throw new Error("No tab with id");
        return all.filter((frame) => target.allFrames || target.frameIds.includes(frame.frameId)).map((frame) => {
          const hold = frame.hold && { report: () => frame.hold, set: (...a) => calls.push([target.tabId, frame.frameId, "set", ...a]), protect: (...a) => calls.push([target.tabId, frame.frameId, "protect", ...a]) };
          const run = new Function("globalThis", "location", `return (${func.toString()})(...arguments[2])`);
          return { frameId: frame.frameId, result: run({ __jf: hold ? { hold } : undefined }, { origin: frame.origin }, args) };
        });
      }),
    },
  };
});
const tab = (id, list, url) => { frames.set(id, Object.assign(list, { url })); };
const ask = (tabId, { frameId = 0, origin = SITE } = {}) => answerMode(chrome, { id: "ext", tab: { id: tabId }, frameId, url: `${origin}/acme/1`, origin });
const bound = async (list = [{ frameId: 0, origin: SITE, hold: report() }]) => { await armHold(chrome, START); tab(7, list); await ask(7); };

describe("armHold", () => {
  it("registers hold.js for the site in every frame, before the page's scripts, and not past a browser restart", async () => {
    expect(await armHold(chrome, START)).toEqual({ ok: true });
    expect([...chrome.registered.values()]).toEqual([{ id: "jf-hold", js: ["src/hold.js"], matches: [`${SITE}/*`], allFrames: true, runAt: "document_start", persistAcrossSessions: false, matchOriginAsFallback: true }]);
    expect(await holdRun(chrome)).toMatchObject({ runKey: START.runKey, tabId: null, mode: "on", tabsBefore: [1, 2] });
  });
  it("without access to a site it registers and stores nothing", async () => {
    expect(await armHold(chrome, { ...START, origins: [SITE, ATS] })).toEqual({ ok: false, reason: "no-access" });
    expect(chrome.registered.size).toBe(0);
    expect(await holdRun(chrome)).toBe(null);
  });
  it.each(["https://www.linkedin.com", "http://127.0.0.1:3000", "chrome://settings", "not an address"])("refuses %s", async (origin) => {
    granted.add(`${origin}/*`);
    expect(await armHold(chrome, { ...START, origins: [origin] })).toEqual({ ok: false, reason: "bad-site" });
  });
  it("replaces what a crash left behind", async () => {
    await armHold(chrome, START);
    expect(await armHold(chrome, { ...START, runKey: "other/2" })).toEqual({ ok: true });
    expect((await holdRun(chrome)).runKey).toBe("other/2");
  });
  it("stores nothing when Chrome refuses the script", async () => {
    chrome.scripting.registerContentScripts.mockRejectedValueOnce(new Error("no"));
    expect(await armHold(chrome, START)).toEqual({ ok: false, reason: "failed" });
    expect(await holdRun(chrome)).toBe(null);
  });
});

describe("which tab is the run's", () => {
  it("a tab that was open before is never the run's, and is left alone", async () => {
    await armHold(chrome, START);
    expect(await ask(1)).toEqual({ mode: "off", text: "" });
    expect((await holdRun(chrome)).tabId).toBe(null);
  });
  it("the first new tab on the site is the run's; a second new one is held too, and is not", async () => {
    await armHold(chrome, START);
    expect(await ask(7)).toMatchObject({ mode: "on" });
    await setHold(chrome, "person", "Your turn").catch(() => undefined);
    expect((await ask(7)).mode).toBe("person");
    expect((await ask(8)).mode).toBe("on");
    expect(await holdRun(chrome)).toMatchObject({ tabId: 7, extra: [8] });
  });
  it("two tabs asking at once: one is the run's", async () => {
    await armHold(chrome, START);
    await Promise.all([ask(7), ask(8)]);
    const run = await holdRun(chrome);
    expect([run.tabId, ...run.extra].sort()).toEqual([7, 8]);
  });
  it("an embedded frame alone does not make a tab the run's, and is held", async () => {
    await armHold(chrome, START);
    expect((await ask(7, { frameId: 3 })).mode).toBe("on");
    expect((await holdRun(chrome)).tabId).toBe(null);
  });
  it("with no run stored the page is free and the leftover script goes", async () => {
    await armHold(chrome, START);
    delete chrome.data.holdRun;
    expect(await ask(7)).toEqual({ mode: "off", text: "" });
    expect(chrome.registered.size).toBe(0);
  });
});

describe("checkHold", () => {
  it("is good when every frame that matters reports on", async () => {
    await bound([{ frameId: 0, origin: SITE, hold: report({ frames: [ATS] }) }, { frameId: 4, origin: ATS, hold: report({ scan: "s1", changed: ["Terms"] }) }]);
    expect(await checkHold(chrome)).toEqual({ ok: true, tabId: 7, scan: "s1", frameId: 4, changed: ["Terms"] });
  });
  it.each([
    ["no tab yet", async () => { await armHold(chrome, START); }, { reason: "no-tab" }],
    ["the tab is gone", async () => { await bound(); frames.delete(7); }, { reason: "tab-closed" }],
    ["another site", async () => { await bound(); frames.get(7).url = "https://elsewhere.test/x"; }, { reason: "left-site" }],
    ["the page has no hold", async () => bound([{ frameId: 0, origin: SITE, hold: null }]), { reason: "not-held" }],
    ["only an embedded frame has the hold", async () => bound([{ frameId: 0, origin: SITE, hold: null }, { frameId: 4, origin: ATS, hold: report({ scan: "s1" }) }]), { reason: "not-held" }],
    ["a visible frame Chrome will not let it read", async () => bound([{ frameId: 0, origin: SITE, hold: report({ frames: [ATS] }) }]), { reason: "frame", host: "boards.embed.test" }],
    ["a visible frame it may read that has no hold", async () => bound([{ frameId: 0, origin: SITE, hold: report({ frames: [ATS] }) }, { frameId: 4, origin: ATS, hold: null }]), { reason: "frame", host: "boards.embed.test" }],
    ["a frame inside a frame", async () => bound([{ frameId: 0, origin: SITE, hold: report({ frames: [ATS] }) }, { frameId: 4, origin: ATS, hold: report({ frames: ["https://deep.test"] }) }]), { reason: "frame", host: "deep.test" }],
    ["a field nobody sorted", async () => bound([{ frameId: 0, origin: SITE, hold: report({ scan: "s1", unsorted: 1 }) }]), { reason: "unsorted" }],
    ["two frames with a form each", async () => bound([{ frameId: 0, origin: SITE, hold: report({ scan: "s1", frames: [ATS] }) }, { frameId: 4, origin: ATS, hold: report({ scan: "s2" }) }]), { reason: "unsorted" }],
    ["a frame that is open", async () => bound([{ frameId: 0, origin: SITE, hold: report({ mode: "person" }) }]), { reason: "open" }],
  ])("is not good: %s", async (_name, arrange, want) => {
    await arrange();
    expect(await checkHold(chrome)).toMatchObject({ ok: false, ...want });
  });
  it("with no run there is nothing to check", async () => {
    expect(await checkHold(chrome)).toMatchObject({ ok: false, reason: "no-run" });
  });
});

describe("opening and ending", () => {
  it("setHold tells every frame of the run's tab, and the next page gets the same answer", async () => {
    await bound([{ frameId: 0, origin: SITE, hold: report() }, { frameId: 4, origin: ATS, hold: report() }]);
    await ask(8);
    await setHold(chrome, "person", "Your turn");
    expect(calls).toEqual([[7, 0, "set", "person", "Your turn"], [7, 4, "set", "person", "Your turn"]]);
    expect(await ask(7)).toEqual({ mode: "person", text: "Your turn" });
  });
  it("setHold knows two modes: anything but person is on", async () => {
    await bound();
    await setHold(chrome, "off", "x");
    expect((await ask(7)).mode).toBe("on");
  });
  it("protectForm gives one frame its scan", async () => {
    await bound();
    await protectForm(chrome, 0, "s1", [{ label: "Pay", widget: "text", held: true }]);
    expect(calls).toEqual([[7, 0, "protect", "s1", [{ label: "Pay", widget: "text", held: true }]]]);
  });
  it("dropHold frees the run's tab and the extra ones, removes the script and forgets the run", async () => {
    await bound();
    tab(8, [{ frameId: 0, origin: SITE, hold: report() }]);
    await ask(8);
    await ask(9); // closed since
    await dropHold(chrome);
    expect(calls).toEqual([[7, 0, "set", "off", ""], [8, 0, "set", "off", ""]]);
    expect(chrome.registered.size).toBe(0);
    expect(await holdRun(chrome)).toBe(null);
  });
});

describe("addHeldSite: an embedded form's site, allowed while the run is going", () => {
  it("registers the script there too, puts it into the page that is open, and keeps the run's tab", async () => {
    await bound();
    granted.add(`${ATS}/*`);
    expect(await addHeldSite(chrome, ATS)).toEqual({ ok: true });
    expect([...chrome.registered.values()]).toMatchObject([{ id: "jf-hold", js: ["src/hold.js"], matches: [`${SITE}/*`, `${ATS}/*`], allFrames: true }]);
    expect(await holdRun(chrome)).toMatchObject({ tabId: 7, origins: [SITE, ATS], mode: "on" });
    expect(calls).toEqual([[7, "files", true, "src/hold.js"]]);
  });
  it.each([
    ["without access", ATS, "no-access"], ["LinkedIn", "https://www.linkedin.com", "bad-site"], ["a frame with no address", "null", "bad-site"],
  ])("changes nothing: %s", async (_name, origin, reason) => {
    await bound();
    expect(await addHeldSite(chrome, origin)).toEqual({ ok: false, reason });
    expect((await holdRun(chrome)).origins).toEqual([SITE]);
  });
  it("with no run there is nothing to add to", async () => {
    granted.add(`${ATS}/*`);
    expect(await addHeldSite(chrome, ATS)).toEqual({ ok: false, reason: "no-run" });
  });
});
