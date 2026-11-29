import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { FindLinkButton, type FindLinkViewProps } from "@local/components/FindLinkButton";
import { IDLE_RUN } from "@local/lib/run-activity";
import { RUN_STARTED_EVENT, getSnapshot, resetRunStatusStoreForTests } from "@local/lib/run-status-client";
import type { RunStatus } from "@local/lib/runner";

// The shipped button with its state and effects really running: React's hooks are swapped for the harness's (no DOM in these tests).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const JOB = "2026-10-21-acme-vp";
const RUN_ID = "a".repeat(16);
const linkRun = (over: Partial<RunStatus> = {}): RunStatus => ({ ...IDLE_RUN, state: "running", kind: "find-jobs", find_mode: "link", job: "2026-11-27-find-aaaa", run_id: RUN_ID, entry_id: RUN_ID, target: "Acme · VP", ...over });

describe("FindLinkButton re-reads the job page when its own run ends", () => {
  let listeners: Map<string, () => void>;
  let runs: RunStatus[];
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    resetRunStatusStoreForTests();
    refresh.mockReset();
    listeners = new Map();
    runs = [];
    vi.stubGlobal("window", {
      addEventListener: (name: string, fn: () => void) => void listeners.set(name, fn),
      removeEventListener: (name: string) => void listeners.delete(name),
      dispatchEvent: (event: Event) => { listeners.get(event.type)?.(); return true; },
      confirm: () => true,
    });
    vi.stubGlobal("document", { hidden: false, addEventListener: () => undefined, removeEventListener: () => undefined });
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: true, status: 202, json: async () => ({ ok: true, status: linkRun() }) };
      return { ok: true, json: async () => ({ ok: true, runs }) };
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    resetRunStatusStoreForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const props = { csrf: "tok", job: JOB, availability: { available: true, reason: null, hint: null } };
  const onFind = (m: { output: unknown }) => (m.output as { props: FindLinkViewProps }).props.onFind;

  it("tells the run panel at once, then refreshes the page once the run it started has ended", async () => {
    const m = mount(FindLinkButton, props);
    await vi.advanceTimersByTimeAsync(0);
    onFind(m)();
    await vi.advanceTimersByTimeAsync(0);
    expect(getSnapshot().runs.map((run) => run.run_id)).toEqual([RUN_ID]); // shown before the server's list carries it
    expect(listeners.has(RUN_STARTED_EVENT)).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    runs = [linkRun()];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refresh).not.toHaveBeenCalled(); // still running
    runs = [linkRun({ state: "done" })];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    m.unmount();
  });

  it("does not refresh for a run it did not start", async () => {
    runs = [linkRun({ state: "done" })];
    const m = mount(FindLinkButton, props);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refresh).not.toHaveBeenCalled();
    m.unmount();
  });
});
