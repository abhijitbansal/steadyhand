import { describe, expect, it } from "vitest";
import { startWatch, getWatchers } from "../src/watch.js";
import { MAX_BINDINGS, clearSession, getBindings, getRecordSnapshot, getSessions, hasAutoScan, markAutoScan, markSession, saveRecordSnapshot, setBinding, takeAutoScan } from "../src/bindings.js";

function fakeArea(initial = {}) {
  const data = { ...initial };
  const writes = [];
  return {
    data, writes,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(obj) { writes.push(obj); Object.assign(data, structuredClone(obj)); },
    async remove(key) { delete data[key]; },
  };
}

describe("urlBindings", () => {
  it("stores key -> job id in the local area under urlBindings", async () => {
    const local = fakeArea();
    await setBinding(local, "https://x.test/apply/1", "acme-ceo");
    expect(await getBindings(local)).toEqual({ "https://x.test/apply/1": "acme-ceo" });
    expect(Object.keys(local.data)).toEqual(["urlBindings"]);
  });
  it("ignores an empty key or job and a poisoned stored value", async () => {
    const local = fakeArea({ urlBindings: ["nope"] });
    expect(await getBindings(local)).toEqual({});
    await setBinding(local, "", "a");
    await setBinding(local, "https://x.test/a", "");
    expect(local.writes).toEqual([]);
  });
  it("keeps at most MAX_BINDINGS, dropping the oldest", async () => {
    const local = fakeArea();
    for (let i = 0; i < MAX_BINDINGS + 3; i++) await setBinding(local, `https://x.test/${i}`, "j");
    const keys = Object.keys(await getBindings(local));
    expect(keys).toHaveLength(MAX_BINDINGS);
    expect(keys).not.toContain("https://x.test/0");
    expect(keys).toContain(`https://x.test/${MAX_BINDINGS + 2}`);
  });
  it("re-binding a key replaces its job", async () => {
    const local = fakeArea();
    await setBinding(local, "https://x.test/a", "one");
    await setBinding(local, "https://x.test/a", "two");
    expect(await getBindings(local)).toEqual({ "https://x.test/a": "two" });
  });
});

describe("session flags", () => {
  it("marks and clears a tab", async () => {
    const session = fakeArea();
    await markSession(session, 5, "https://x.test/a", "in-progress");
    expect(await getSessions(session)).toEqual({ 5: { key: "https://x.test/a", state: "in-progress" } });
    await clearSession(session, 5);
    expect(await getSessions(session)).toEqual({});
  });
  it("holds no answer values: only key and state", async () => {
    const session = fakeArea();
    await markSession(session, 1, "https://x.test/a", "in-progress");
    expect(JSON.stringify(session.data)).toBe(JSON.stringify({ tabSessions: { 1: { key: "https://x.test/a", state: "in-progress" } } }));
  });
});

describe("auto-scan flag (a tab the Apply button opened)", () => {
  it("is set per tab, peeked without being used up, and taken exactly once", async () => {
    const session = fakeArea();
    expect(await hasAutoScan(session, 7)).toBe(false);
    await markAutoScan(session, 7);
    expect(await hasAutoScan(session, 7)).toBe(true);
    expect(await hasAutoScan(session, 8)).toBe(false);
    expect(await hasAutoScan(session, 7)).toBe(true);
    expect(await takeAutoScan(session, 7)).toBe(true);
    expect(await takeAutoScan(session, 7)).toBe(false);
    expect(await hasAutoScan(session, 7)).toBe(false);
  });
  it("is dropped with the rest of a closed tab's flags and holds only tab ids", async () => {
    const session = fakeArea();
    await markAutoScan(session, 7);
    await markSession(session, 7, "https://x.test/a", "in-progress");
    expect(JSON.stringify(session.data.autoScan)).toBe(JSON.stringify({ 7: true }));
    await clearSession(session, 7);
    expect(await hasAutoScan(session, 7)).toBe(false);
    expect(await getSessions(session)).toEqual({});
  });
  it("ignores a poisoned stored value", async () => {
    const session = fakeArea({ autoScan: ["x"] });
    expect(await hasAutoScan(session, 0)).toBe(false);
  });
});

describe("record snapshot (the end of Fill and attach, kept for the record step)", () => {
  const snapshot = { job: "acme-ceo", tabUrl: "https://x.test/apply/1", how: "ats-id", ats: "greenhouse", rows: [{ label: "Email", type: "text", value: "a@b.test", source: "bank", read_back: true }], filledLabels: ["Email"], uploadedNames: ["Jordan-Example-Resume-Acme.pdf"] };

  it("is saved per tab in the session area, read back, and dropped with the tab's other flags", async () => {
    const session = fakeArea();
    await saveRecordSnapshot(session, 5, snapshot);
    await saveRecordSnapshot(session, 6, { ...snapshot, job: "other" });
    expect(await getRecordSnapshot(session, 5)).toEqual(snapshot);
    expect(Object.keys(session.data)).toEqual(["recordSnapshots"]);
    await clearSession(session, 5);
    expect(await getRecordSnapshot(session, 5)).toBeNull();
    expect((await getRecordSnapshot(session, 6)).job).toBe("other");
  });

  it("keeps only the promised keys and at most 500 rows", async () => {
    const session = fakeArea();
    const rows = Array.from({ length: 600 }, (_, i) => ({ label: `L${i}`, type: "text", value: "v", source: "user", read_back: true }));
    await saveRecordSnapshot(session, 1, { ...snapshot, rows, extra: "no", token: "secret" });
    const stored = await getRecordSnapshot(session, 1);
    expect(Object.keys(stored).sort()).toEqual(["ats", "dropped", "filledLabels", "how", "job", "rows", "tabUrl", "uploadedNames"]);
    expect(stored.rows).toHaveLength(500);
    expect(stored.dropped).toEqual({ count: 100, labels: Array.from({ length: 20 }, (_, i) => `L${500 + i}`) }); // the rows that did not fit are counted and named (the first 20)
  });

  it("a snapshot that fits has no dropped note", async () => {
    const session = fakeArea();
    await saveRecordSnapshot(session, 1, { ...snapshot, rows: [{ label: "A", type: "text", value: "v", source: "user", read_back: true }] });
    expect(Object.keys(await getRecordSnapshot(session, 1))).not.toContain("dropped");
  });

  it("ignores a poisoned stored value and a snapshot with no job", async () => {
    const session = fakeArea({ recordSnapshots: ["x"] });
    expect(await getRecordSnapshot(session, 0)).toBeNull();
    await saveRecordSnapshot(session, 2, { ...snapshot, job: "" });
    expect(await getRecordSnapshot(session, 2)).toBeNull();
  });
});

describe("the submission watch goes with the tab's other flags", () => {
  it("clearSession drops the watcher together with the session flag and the snapshot, and only for that tab", async () => {
    const session = fakeArea();
    const snapshot = { job: "acme-ceo", tabUrl: "https://x.test/apply/1", ats: "greenhouse", rows: [], filledLabels: [], uploadedNames: [] };
    for (const tab of [5, 6]) {
      await markSession(session, tab, "https://x.test/apply/1", "in-progress");
      await saveRecordSnapshot(session, tab, snapshot);
      await startWatch(session, tab, { job: "acme-ceo", url: "https://x.test/apply/1", baseline: [], textWatch: false, now: 1000 });
    }
    await clearSession(session, 5);
    expect(Object.keys(await getWatchers(session))).toEqual(["6"]);
    expect(await getRecordSnapshot(session, 5)).toBeNull();
    expect(await getSessions(session)).toEqual({ 6: { key: "https://x.test/apply/1", state: "in-progress" } });
  });
  it("a watcher alone (no flag, no snapshot) is still dropped", async () => {
    const session = fakeArea();
    await startWatch(session, 7, { job: "acme-ceo", url: "https://x.test/apply/1", baseline: [], textWatch: false, now: 1000 });
    await clearSession(session, 7);
    expect(await getWatchers(session)).toEqual({});
  });
});
