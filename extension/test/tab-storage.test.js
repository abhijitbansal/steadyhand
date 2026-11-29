// The service worker and the panel write the same whole-map keys of the session area. These tests give two writers a slow
// area (every read and write waits a turn) and check that no write is lost, with Web Locks and with the in-process queue alone.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_SNAPSHOTS, clearSession, endWatch, markAutoScan, markSession, saveRecordSnapshot, sweepExpired, takeAutoScan } from "../src/bindings.js";
import { withStorageLock } from "../src/tab-storage.js";
import { MAX_WATCHERS, WATCH_MS, dismissCandidate, getWatchers, setCandidate, startWatch } from "../src/watch.js";

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** An area whose every get and set takes a few turns, so unlocked read-modify-write cycles interleave. */
function slowArea(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(key) { await turn(); await turn(); return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(obj) { await turn(); Object.assign(data, structuredClone(obj)); await turn(); },
  };
}

const NOW = 1_000_000;
const SNAPSHOT = (job = "acme-ceo") => ({ job, tabUrl: "https://x.test/apply/1", ats: "greenhouse", rows: [{ label: "Email", type: "text", value: "a@b.test", source: "bank", read_back: true }], filledLabels: [], uploadedNames: [] });
const watch = (session, tab, extra = {}) => startWatch(session, tab, { job: "acme-ceo", url: "https://x.test/apply/1", baseline: [], textWatch: false, now: NOW, ...extra });

describe.each([
  ["Web Locks", () => undefined],
  ["the in-process queue alone", () => vi.stubGlobal("navigator", { userAgent: "no web locks here" })],
])("overlapping writers lose nothing (%s)", (_name, setup) => {
  afterEach(() => vi.unstubAllGlobals());

  it("the worker clears a closed tab while the panel starts a watch, saves a snapshot and marks a flag on other tabs", async () => {
    setup();
    const session = slowArea();
    await watch(session, 1);
    await saveRecordSnapshot(session, 1, SNAPSHOT());
    await markSession(session, 1, "https://x.test/apply/1", "in-progress");
    await Promise.all([
      clearSession(session, 1),
      watch(session, 2),
      saveRecordSnapshot(session, 3, SNAPSHOT("other")),
      markSession(session, 4, "https://x.test/apply/4", "in-progress"),
      markAutoScan(session, 5),
    ]);
    expect(Object.keys(session.data.submitWatch)).toEqual(["2"]);
    expect(Object.keys(session.data.recordSnapshots)).toEqual(["3"]);
    expect(Object.keys(session.data.tabSessions)).toEqual(["4"]);
    expect(Object.keys(session.data.autoScan)).toEqual(["5"]);
  });

  it("many writers at once all land", async () => {
    setup();
    const session = slowArea();
    await Promise.all(Array.from({ length: 8 }, (_, i) => watch(session, i + 1)));
    expect(Object.keys(await getWatchers(session)).map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    await Promise.all(Array.from({ length: 8 }, (_, i) => markSession(session, i + 1, "k", "in-progress")));
    expect(Object.keys(session.data.tabSessions)).toHaveLength(8);
  });

  it("a candidate stored by the worker survives the panel's dismiss on another tab, and the dismiss survives it", async () => {
    setup();
    const session = slowArea();
    await watch(session, 1);
    await watch(session, 2);
    await setCandidate(session, 2, { id: "url:path:thank", key: "url:path:thank@1", source: "url", describe: "x" });
    await Promise.all([
      setCandidate(session, 1, { id: "title:thank you", key: "title:thank you", source: "title", describe: "y" }),
      dismissCandidate(session, 2, { keys: ["title:thank you"], snooze: "abc" }),
    ]);
    const all = await getWatchers(session);
    expect(all[1].candidate).toMatchObject({ id: "title:thank you" });
    expect(all[2]).toMatchObject({ candidate: null, snooze: "abc" });
  });

  it("an auto-scan flag is taken once even when two callers race for it", async () => {
    setup();
    const session = slowArea();
    await markAutoScan(session, 7);
    const taken = await Promise.all([takeAutoScan(session, 7), takeAutoScan(session, 7)]);
    expect(taken.filter(Boolean)).toHaveLength(1);
  });

  it("an error in one step does not stop the next one", async () => {
    setup();
    const session = slowArea();
    const failing = withStorageLock(async () => { throw new Error("storage is full"); });
    await expect(failing).rejects.toThrow("storage is full");
    await expect(withStorageLock(async () => "still runs")).resolves.toBe("still runs");
  });
});

describe("the snapshot and the watch of a tab are pushed out together", () => {
  it(`a snapshot pushed out past ${MAX_SNAPSHOTS} tabs takes its watch with it`, async () => {
    const session = slowArea();
    await watch(session, 1);
    for (let tab = 1; tab <= MAX_SNAPSHOTS + 1; tab += 1) await saveRecordSnapshot(session, tab, SNAPSHOT());
    expect(session.data.recordSnapshots[1]).toBeUndefined();
    expect(await getWatchers(session)).toEqual({}); // tab 1's watch had nothing left to record
  });

  it(`a watch pushed out past ${MAX_WATCHERS} tabs takes its snapshot with it, and the tab being started is never the one pushed out`, async () => {
    const session = slowArea();
    for (let tab = 20; tab < 20 + MAX_WATCHERS; tab += 1) {
      await watch(session, tab);
      await saveRecordSnapshot(session, tab, SNAPSHOT());
    }
    await watch(session, 1); // the lowest id of all: a watch past the limit, with every snapshot slot taken
    expect(Object.keys(await getWatchers(session)).map(Number)).toContain(1);
    expect(Object.keys(await getWatchers(session))).toHaveLength(MAX_WATCHERS);
    expect(await getWatchers(session)).not.toHaveProperty("20");
    expect(session.data.recordSnapshots[20]).toBeUndefined();
    expect(session.data.recordSnapshots[21]).toBeTruthy();
  });
});

describe("sweepExpired", () => {
  it("clears every watch past its deadline with its snapshot and flags, and only those", async () => {
    const session = slowArea();
    for (const tab of [1, 2, 3]) {
      await watch(session, tab);
      await saveRecordSnapshot(session, tab, SNAPSHOT());
      await markSession(session, tab, "k", "in-progress");
      await markAutoScan(session, tab);
    }
    const later = NOW + WATCH_MS + 1;
    await watch(session, 3, { now: later }); // tab 3 was restarted: not expired
    expect(await sweepExpired(session, later)).toEqual([1, 2]);
    expect(Object.keys(await getWatchers(session))).toEqual(["3"]);
    expect(Object.keys(session.data.recordSnapshots)).toEqual(["3"]);
    expect(Object.keys(session.data.tabSessions)).toEqual(["3"]);
    expect(Object.keys(session.data.autoScan)).toEqual(["3"]);
  });

  it("writes nothing when nothing has expired", async () => {
    const session = slowArea();
    await watch(session, 1);
    const set = vi.spyOn(session, "set");
    expect(await sweepExpired(session, NOW + 1000)).toEqual([]);
    expect(set).not.toHaveBeenCalled();
  });

  it("endWatch leaves the tab's flags alone", async () => {
    const session = slowArea();
    await watch(session, 1);
    await saveRecordSnapshot(session, 1, SNAPSHOT());
    await markSession(session, 1, "k", "in-progress");
    await endWatch(session, 1);
    expect(await getWatchers(session)).toEqual({});
    expect(session.data.recordSnapshots).toEqual({});
    expect(Object.keys(session.data.tabSessions)).toEqual(["1"]);
  });
});
