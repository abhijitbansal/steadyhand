import { describe, expect, it } from "vitest";
import { MAX_SNAPSHOTS, MAX_SNAPSHOT_BYTES, dropRecordSnapshot, getRecordSnapshot, saveRecordSnapshot } from "../src/bindings.js";
import { WITHHELD } from "../src/record.js";

function fakeArea(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
  };
}

const row = (label, value, over = {}) => ({ label, type: "text", value, source: "user", read_back: true, ...over });
const snapshot = (rows, over = {}) => ({ job: "acme-ceo", tabUrl: "https://x.test/apply/1", ats: "greenhouse", rows, filledLabels: [], uploadedNames: [], ...over });

describe("saveRecordSnapshot: what session storage may be asked to hold", () => {
  it("withholds a pay answer by its label even if the caller forgot to (the storage layer is the last check)", async () => {
    const session = fakeArea();
    await saveRecordSnapshot(session, 5, snapshot([row("Desired salary", "123456"), row("Email", "a@b.test")]));
    const stored = await getRecordSnapshot(session, 5);
    expect(stored.rows.map((r) => r.value)).toEqual([WITHHELD, "a@b.test"]);
    expect(JSON.stringify(session.data)).not.toContain("123456");
  });

  it("caps one value and the whole snapshot, dropping rows from the end", async () => {
    const session = fakeArea();
    const rows = Array.from({ length: 400 }, (_, i) => row(`Field ${i}`, "v".repeat(1900)));
    await saveRecordSnapshot(session, 5, snapshot(rows));
    const stored = await getRecordSnapshot(session, 5);
    expect(JSON.stringify(stored).length).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
    expect(stored.rows.length).toBeGreaterThan(10);
    expect(stored.rows.length).toBeLessThan(400);
    expect(stored.rows[0].label).toBe("Field 0");
    expect(MAX_SNAPSHOT_BYTES).toBeLessThan(1024 * 1024); // far under the 10 MB session quota
  });

  it("keeps only the newest MAX_SNAPSHOTS tabs", async () => {
    const session = fakeArea();
    for (let tab = 1; tab <= MAX_SNAPSHOTS + 3; tab += 1) await saveRecordSnapshot(session, tab, snapshot([row("A", "1")]));
    expect(await getRecordSnapshot(session, 1)).toBeNull();
    expect(await getRecordSnapshot(session, 3)).toBeNull();
    expect(await getRecordSnapshot(session, MAX_SNAPSHOTS + 3)).not.toBeNull();
    expect(Object.keys(session.data.recordSnapshots)).toHaveLength(MAX_SNAPSHOTS);
  });

  it("lets a failed write reach the caller (the panel words it as its own message)", async () => {
    const session = fakeArea();
    session.set = async () => { throw new Error("QUOTA_BYTES quota exceeded"); };
    await expect(saveRecordSnapshot(session, 5, snapshot([row("A", "1")]))).rejects.toThrow(/quota/i);
  });
});

describe("dropRecordSnapshot", () => {
  it("removes one tab's snapshot and leaves the others; a tab with none is a no-op", async () => {
    const session = fakeArea();
    await saveRecordSnapshot(session, 5, snapshot([row("A", "1")]));
    await saveRecordSnapshot(session, 6, snapshot([row("A", "2")], { job: "other" }));
    await dropRecordSnapshot(session, 5);
    await dropRecordSnapshot(session, 99);
    expect(await getRecordSnapshot(session, 5)).toBeNull();
    expect((await getRecordSnapshot(session, 6)).job).toBe("other");
  });
});
