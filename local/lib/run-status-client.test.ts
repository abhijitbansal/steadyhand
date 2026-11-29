import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { FIND_RUN_EVENT } from "@local/lib/find-client";
import { IDLE_RUN } from "@local/lib/run-activity";
import { RUN_STARTED_EVENT, getSnapshot, noteRunStarted, resetRunStatusStoreForTests, subscribe, useRunStatus } from "@local/lib/run-status-client";
import type { RunStatus } from "@local/lib/runner";

// The hook with its effects really running: React's hooks are swapped for the harness's (no DOM in these tests).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});

const tailor = (over: Partial<RunStatus> = {}): RunStatus => ({ ...IDLE_RUN, state: "running", kind: "tailor", job: "job-a", target: "Acme · VP", run_id: "a".repeat(16), entry_id: "a".repeat(16), started_at: "2026-11-27T10:00:00.000Z", ...over });
const done = (over: Partial<RunStatus> = {}) => tailor({ state: "done", cost_usd: 0.4, ...over });

describe("the shared run status store", () => {
  let listeners: Map<string, () => void>;
  let docListeners: Map<string, () => void>;
  let doc: { hidden: boolean; addEventListener: (name: string, fn: () => void) => void; removeEventListener: (name: string) => void };
  let runs: RunStatus[];
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    resetRunStatusStoreForTests();
    listeners = new Map();
    docListeners = new Map();
    runs = [];
    vi.stubGlobal("window", {
      addEventListener: (name: string, fn: () => void) => void listeners.set(name, fn),
      removeEventListener: (name: string) => void listeners.delete(name),
      dispatchEvent: (event: Event) => { listeners.get(event.type)?.(); return true; },
    });
    doc = {
      hidden: false,
      addEventListener: (name, fn) => void docListeners.set(name, fn),
      removeEventListener: (name) => void docListeners.delete(name),
    };
    vi.stubGlobal("document", doc);
    fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, status: runs[0] ?? IDLE_RUN, runs }) }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    resetRunStatusStoreForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);

  it("starts nothing until the first subscriber, and reads the lightweight status route", async () => {
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).not.toHaveBeenCalled();
    const off = subscribe(() => undefined);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/run/status?status_only=1");
    off();
  });

  it("polls every second while a run is running or queued, and every ten seconds when idle", async () => {
    const off = subscribe(() => undefined);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1); // idle
    await vi.advanceTimersByTimeAsync(9_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    runs = [tailor()];
    await vi.advanceTimersByTimeAsync(10_000); // this tick sees the run
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    runs = [tailor({ state: "queued", queue_position: 1 })];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    runs = [done()];
    await vi.advanceTimersByTimeAsync(1_000); // sees the end, then slows
    const after = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock.mock.calls.length).toBe(after);
    off();
  });

  it("reads again at once on focus, when the tab becomes visible, and on the run-started and find-run events", async () => {
    const off = subscribe(() => undefined);
    await flush();
    const base = fetchMock.mock.calls.length;
    listeners.get("focus")?.();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(base + 1);
    docListeners.get("visibilitychange")?.();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(base + 2);
    listeners.get(RUN_STARTED_EVENT)?.();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(base + 3);
    listeners.get(FIND_RUN_EVENT)?.();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(base + 4);
    off();
  });

  it("speeds up to one second right after a run-started event", async () => {
    const off = subscribe(() => undefined);
    await flush();
    runs = [tailor()];
    listeners.get(RUN_STARTED_EVENT)?.();
    await flush();
    const base = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock.mock.calls.length).toBe(base + 2);
    off();
  });

  it("does not read while the tab is hidden", async () => {
    doc.hidden = true;
    const off = subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).not.toHaveBeenCalled();
    off();
  });

  it("is shared: two subscribers cause one read per tick, and the last one leaving stops it and removes every listener", async () => {
    const offA = subscribe(() => undefined);
    const offB = subscribe(() => undefined);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    offA();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    offB();
    expect(listeners.size).toBe(0);
    expect(docListeners.size).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps what it has when a read fails or the answer is not a list of runs", async () => {
    runs = [tailor()];
    const off = subscribe(() => undefined);
    await flush();
    expect(getSnapshot().runs).toHaveLength(1);
    fetchMock.mockImplementationOnce(async () => { throw new Error("down"); });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getSnapshot().runs).toHaveLength(1);
    fetchMock.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ ok: true, runs: "no" }) }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getSnapshot().runs).toHaveLength(1);
    fetchMock.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ ok: false }) }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getSnapshot().runs).toHaveLength(1);
    off();
  });

  it("drops an entry of the list that has no run id or state, so a bad row never reaches the panel", async () => {
    runs = [tailor(), { state: "running" } as unknown as RunStatus, null as unknown as RunStatus];
    const off = subscribe(() => undefined);
    await flush();
    expect(getSnapshot().runs).toHaveLength(1);
    off();
  });

  it("a run the page just started shows at once and survives a read that began before the server knew it", async () => {
    const off = subscribe(() => undefined);
    await flush();
    expect(getSnapshot().runs).toEqual([]);
    noteRunStarted(tailor());
    expect(getSnapshot().loaded).toBe(true);
    expect(getSnapshot().runs.map((r) => r.run_id)).toEqual(["a".repeat(16)]);
    runs = []; // a stale read: the server's answer does not list it yet
    await flush();
    expect(getSnapshot().runs.map((r) => r.run_id)).toEqual(["a".repeat(16)]);
    runs = [tailor({ cost_usd: null, last_event_at: "2026-11-27T10:00:05.000Z" })];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getSnapshot().runs).toHaveLength(1);
    expect(getSnapshot().runs[0].last_event_at).toBe("2026-11-27T10:00:05.000Z"); // the server's copy replaced it
    off();
  });

  it("tells its listeners only when the answer changed, so an idle poll re-renders nobody", async () => {
    runs = [tailor()];
    const listener = vi.fn();
    const off = subscribe(listener);
    await flush();
    expect(listener).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000); // three identical answers
    expect(listener).toHaveBeenCalledTimes(1);
    runs = [tailor({ last_event_at: "2026-11-27T10:00:09.000Z" })];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(listener).toHaveBeenCalledTimes(2);
    off();
  });

  it("keeps the steps it already showed for a run that ends, when the server then sends only the last 20", async () => {
    const step = (n: number) => ({ at: n, kind: "tool" as const, label: `step ${n}` });
    const all = Array.from({ length: 30 }, (_, n) => step(n));
    runs = [tailor({ steps: all })];
    const off = subscribe(() => undefined);
    await flush();
    expect(getSnapshot().runs[0].steps).toHaveLength(30);
    runs = [done({ steps: Array.from({ length: 32 }, (_, n) => step(n)).slice(-20), steps_dropped: 12 })]; // the run ended after two more steps: 32 in all, the last 20 sent
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getSnapshot().runs[0].steps.map((s) => s.label)).toEqual(Array.from({ length: 32 }, (_, n) => `step ${n}`)); // the 30 it had, then the 2 that came after
    expect(getSnapshot().runs[0].steps_dropped).toBe(0);
    await vi.advanceTimersByTimeAsync(3_000); // the same light answer again changes nothing
    expect(getSnapshot().runs[0].steps).toHaveLength(32);
    off();
  });

  it("gives up on a run the server never lists after ten seconds", async () => {
    const off = subscribe(() => undefined);
    await flush();
    noteRunStarted(tailor());
    await vi.advanceTimersByTimeAsync(12_000);
    expect(getSnapshot().runs).toEqual([]);
    off();
  });

  describe("useRunStatus", () => {
    const Probe = (props: { job?: string; initial?: RunStatus }) => useRunStatus(props.job, props.initial);

    it("answers with the page's own first status until the store has its first answer, then with the store's", async () => {
      runs = [done({ job: "job-a" })];
      const initial = tailor({ job: "job-a", state: "running" });
      const view = mount(Probe, { job: "job-a", initial });
      expect((view.output as { status: RunStatus }).status).toBe(initial);
      await flush();
      expect((view.output as { status: RunStatus }).status.state).toBe("done");
      view.unmount();
    });

    it("answers per job from the one shared list: this job's run while another job's run is also active", async () => {
      runs = [tailor({ job: "job-b", run_id: "b".repeat(16), entry_id: "b".repeat(16) }), tailor({ job: "job-a" })];
      const a = mount(Probe, { job: "job-a" });
      const b = mount(Probe, { job: "job-b" });
      const none = mount(Probe, { job: "job-c" });
      const all = mount(Probe, {});
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((a.output as { status: RunStatus }).status.job).toBe("job-a");
      expect((b.output as { status: RunStatus }).status.job).toBe("job-b");
      expect((none.output as { status: RunStatus }).status.state).toBe("idle");
      expect((all.output as { runs: RunStatus[] }).runs).toHaveLength(2);
      for (const view of [a, b, none, all]) view.unmount();
    });

    it("refresh reads at once", async () => {
      const view = mount(Probe, {});
      await flush();
      const base = fetchMock.mock.calls.length;
      (view.output as { refresh: () => void }).refresh();
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(base + 1);
      view.unmount();
    });
  });
});
