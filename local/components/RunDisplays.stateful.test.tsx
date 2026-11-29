import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { CheckEmailPanel, type CheckEmailViewProps } from "@local/components/CheckEmailPanel";
import { DocumentsPanel, type DocumentsViewProps } from "@local/components/DocumentsPanel";
import { DoctorView } from "@local/components/DoctorView";
import { FindPanel, type FindViewProps } from "@local/components/FindPanel";
import { IDLE_RUN } from "@local/lib/run-activity";
import { RUN_STARTED_EVENT, getSnapshot, resetRunStatusStoreForTests } from "@local/lib/run-status-client";
import type { RunStatus } from "@local/lib/runner";

// The shipped containers with their state and effects really running: React's hooks are swapped for the harness's (no DOM in these tests).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect, useId: () => "d", useCallback: <T,>(fn: T) => fn };
});
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const JOB_A = "2026-11-20-acme-vp";
const JOB_B = "2026-11-21-borealis-head";
const ID = (c: string) => c.repeat(16);
const YES = { available: true, reason: null, hint: null };

const tailor = (job: string, c: string, over: Partial<RunStatus> = {}): RunStatus => ({
  ...IDLE_RUN, state: "running", kind: "tailor", job, target: "Co · Role", started_at: "2026-11-27T10:00:00.000Z", run_id: ID(c), entry_id: ID(c), ...over,
});
const findRun = (over: Partial<RunStatus> = {}): RunStatus => ({ ...IDLE_RUN, state: "running", kind: "find-jobs", find_mode: "alerts", job: "2026-11-27-find-aaaa", run_id: ID("f"), entry_id: ID("f"), ...over });
const doctorRun = (over: Partial<RunStatus> = {}): RunStatus => ({ ...IDLE_RUN, state: "running", kind: "doctor", run_id: ID("d"), entry_id: ID("d"), ...over });
const checkRun = (job: string, over: Partial<RunStatus> = {}): RunStatus => ({ ...IDLE_RUN, state: "running", kind: "check-email", job, run_id: ID("c"), entry_id: ID("c"), ...over });

describe("the run displays share the one poller", () => {
  let runs: RunStatus[];
  let events: string[];
  let fetchMock: ReturnType<typeof vi.fn>;
  let intervals: ReturnType<typeof vi.spyOn>;
  let startResult: { status: number; body: unknown };

  beforeEach(() => {
    vi.useFakeTimers();
    resetRunStatusStoreForTests();
    refresh.mockReset();
    runs = [];
    events = [];
    startResult = { status: 202, body: { ok: true, status: tailor(JOB_A, "1") } };
    vi.stubGlobal("window", {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: (event: Event) => { events.push(event.type); return true; },
      confirm: () => true,
    });
    vi.stubGlobal("document", { hidden: false, addEventListener: () => undefined, removeEventListener: () => undefined });
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url === "/api/run") return { ok: startResult.status < 400, status: startResult.status, json: async () => startResult.body };
      if (init?.method === "POST") return { ok: true, status: 200, json: async () => ({ ok: true }) };
      if (url.startsWith("/api/doctor")) return { ok: true, json: async () => ({ ok: true, checks: [], billed: null }) };
      return { ok: true, json: async () => ({ ok: true, status: runs[0] ?? IDLE_RUN, runs, availability: { doctor: YES }, find_modes: null }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    intervals = vi.spyOn(globalThis, "setInterval");
  });
  afterEach(() => {
    resetRunStatusStoreForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);
  const html = (m: { output: unknown }) => renderToStaticMarkup(m.output as never);
  const props = <P,>(m: { output: unknown }) => (m.output as { props: P }).props;
  const posts = (path: string) => fetchMock.mock.calls.filter(([url, init]) => init?.method === "POST" && url === path).map(([, init]) => JSON.parse(init.body as string));
  const statusReads = () => fetchMock.mock.calls.filter(([url, init]) => init?.method !== "POST" && String(url).startsWith("/api/run/status")).map(([url]) => String(url));

  describe("DocumentsPanel", () => {
    const docs = { csrf: "tok", jobId: JOB_A, company: "Acme", status: "pursue", initialRun: IDLE_RUN, availability: YES, draftReady: false, draftFiles: [], hasLink: false, initialLinkLive: null, branch: null };

    it("shows this job's run while another job's run is also active", async () => {
      runs = [tailor(JOB_B, "2"), tailor(JOB_A, "1")];
      const m = mount(DocumentsPanel, docs);
      await flush();
      expect(html(m)).toContain("Claude is drafting your documents.");
      expect(html(m)).not.toContain("busy with another job");
      m.unmount();
    });

    it("a queued run reads as waiting in the queue with its position, with no Generate", async () => {
      runs = [tailor(JOB_B, "2"), tailor(JOB_A, "1", { state: "queued", queue_position: 2, started_at: null })];
      const m = mount(DocumentsPanel, docs);
      await flush();
      expect(html(m)).toContain("Waiting in the queue (position 2).");
      expect(html(m)).not.toContain("docs-generate");
      expect(html(m)).toContain("docs-cancel");
      m.unmount();
    });

    it("Cancel sends this run's run_id", async () => {
      runs = [tailor(JOB_B, "2"), tailor(JOB_A, "1")];
      const m = mount(DocumentsPanel, docs);
      await flush();
      props<DocumentsViewProps>(m).onCancel();
      await flush();
      expect(posts("/api/run/cancel")).toEqual([{ run_id: ID("1") }]);
      m.unmount();
    });

    it("shows the page's own run for its job until the poller has answered, and never another job's", async () => {
      const m = mount(DocumentsPanel, { ...docs, initialRun: tailor(JOB_B, "2") });
      expect(html(m)).not.toContain("busy with another job"); // the other job's run is not this job's to show
      expect(html(m)).not.toContain("Claude is drafting");
      m.unmount();
      const own = mount(DocumentsPanel, { ...docs, initialRun: tailor(JOB_A, "1") });
      expect(html(own)).toContain("Claude is drafting your documents.");
      own.unmount();
    });

    it("tells the run panel when it starts a run, and shows the run from the 202 at once", async () => {
      const m = mount(DocumentsPanel, docs);
      await flush();
      props<DocumentsViewProps>(m).onGenerate();
      await flush();
      expect(events).toContain(RUN_STARTED_EVENT);
      expect(getSnapshot().runs.map((run) => run.run_id)).toContain(ID("1"));
      expect(html(m)).toContain("Claude is drafting your documents.");
      m.unmount();
    });

    it("refreshes the page once when the run it follows ends", async () => {
      runs = [tailor(JOB_A, "1")];
      const m = mount(DocumentsPanel, docs);
      await flush();
      expect(refresh).not.toHaveBeenCalled();
      runs = [tailor(JOB_A, "1", { state: "done", outcome: "ok", cost_usd: 0.4 })];
      await vi.advanceTimersByTimeAsync(2_000);
      expect(refresh).toHaveBeenCalledTimes(1);
      m.unmount();
    });
  });

  describe("FindPanel", () => {
    const find = { csrf: "tok", initialRun: IDLE_RUN, modes: { alerts: YES, boards: YES, free: YES } };

    it("starts no interval of its own: the shared poller is its only source", async () => {
      runs = [findRun()];
      const m = mount(FindPanel, find);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(intervals).not.toHaveBeenCalled();
      expect(new Set(statusReads())).toEqual(new Set(["/api/run/status?status_only=1"]));
      m.unmount();
    });

    it("fires the run-started event when it starts a run", async () => {
      startResult = { status: 202, body: { ok: true, status: findRun() } };
      const m = mount(FindPanel, find);
      await flush();
      props<FindViewProps>(m).onStart("alerts");
      await flush();
      expect(events).toContain(RUN_STARTED_EVENT);
      expect(getSnapshot().runs.map((run) => run.run_id)).toContain(ID("f"));
      m.unmount();
    });

    it("Cancel names the run, because a queued tailor job would make a bare cancel ambiguous", async () => {
      runs = [findRun()];
      const m = mount(FindPanel, find);
      await flush();
      props<FindViewProps>(m).onCancel();
      await flush();
      expect(posts("/api/run/cancel")).toEqual([{ run_id: ID("f") }]);
      m.unmount();
    });

    it("refreshes the list when a search ends, and when it becomes its scoring run", async () => {
      runs = [findRun()];
      const m = mount(FindPanel, find);
      await flush();
      // as the runner mints it: the scoring run carries the search's own `job`, so only its run_id tells the two apart
      runs = [findRun({ run_id: ID("g"), entry_id: ID("f"), find_mode: "score" }), findRun({ state: "done" })];
      await vi.advanceTimersByTimeAsync(2_000);
      expect(refresh).toHaveBeenCalledTimes(1);
      runs = [findRun({ run_id: ID("g"), entry_id: ID("f"), state: "done", find_mode: "score" })];
      await vi.advanceTimersByTimeAsync(2_000);
      expect(refresh).toHaveBeenCalledTimes(2);
      m.unmount();
    });
  });

  describe("CheckEmailPanel", () => {
    const check = { csrf: "tok", jobId: JOB_A, company: "Acme", initialRun: IDLE_RUN, availability: YES };

    it("starts no interval of its own: the shared poller is its only source", async () => {
      runs = [checkRun(JOB_A)];
      const m = mount(CheckEmailPanel, check);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(intervals).not.toHaveBeenCalled();
      expect(new Set(statusReads())).toEqual(new Set(["/api/run/status?status_only=1"]));
      m.unmount();
    });

    it("fires the run-started event when it starts a run", async () => {
      startResult = { status: 202, body: { ok: true, status: checkRun(JOB_A) } };
      const m = mount(CheckEmailPanel, check);
      await flush();
      props<CheckEmailViewProps>(m).onRun();
      await flush();
      expect(events).toContain(RUN_STARTED_EVENT);
      expect(html(m)).toContain("Claude is checking your Gmail");
      m.unmount();
    });

    it("Cancel sends this run's run_id", async () => {
      runs = [checkRun(JOB_A)];
      const m = mount(CheckEmailPanel, check);
      await flush();
      props<CheckEmailViewProps>(m).onCancel();
      await flush();
      expect(posts("/api/run/cancel")).toEqual([{ run_id: ID("c") }]);
      m.unmount();
    });

    it("says Claude is busy while any other run is running or waiting in the queue, and shows nothing of it", async () => {
      runs = [tailor(JOB_B, "2")];
      const m = mount(CheckEmailPanel, check);
      await flush();
      expect(html(m)).toContain("Claude is busy");
      expect(html(m)).toMatch(/data-testid="check-email-run"[^>]*disabled/);
      runs = [tailor(JOB_B, "2", { state: "queued", queue_position: 1, started_at: null })];
      await vi.advanceTimersByTimeAsync(10_000);
      expect(html(m)).toContain("Claude is busy");
      expect(html(m)).toMatch(/data-testid="check-email-run"[^>]*disabled/);
      m.unmount();
    });
  });

  describe("DoctorView", () => {
    const doctor = { checks: [], billed: null, csrf: "tok", runAvailability: YES };

    it("starts no interval of its own: the shared poller is its only source", async () => {
      runs = [doctorRun()];
      const m = mount(DoctorView, { ...doctor, initialRun: doctorRun() });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(intervals).not.toHaveBeenCalled();
      expect(new Set(statusReads())).toEqual(new Set(["/api/run/status?status_only=1"]));
      m.unmount();
    });

    it("fires the run-started event when it starts a run", async () => {
      startResult = { status: 202, body: { ok: true, status: doctorRun() } };
      const m = mount(DoctorView, doctor);
      await flush();
      (m.output as { props: { onRun: () => void } }).props.onRun();
      await flush();
      expect(events).toContain(RUN_STARTED_EVENT);
      m.unmount();
    });

    it("Cancel sends this run's run_id; when the run ends it reads the saved result and the availability once", async () => {
      runs = [doctorRun()];
      const m = mount(DoctorView, { ...doctor, initialRun: doctorRun() });
      await flush();
      (m.output as { props: { onCancel: () => void } }).props.onCancel();
      await flush();
      expect(posts("/api/run/cancel")).toEqual([{ run_id: ID("d") }]);
      runs = [doctorRun({ state: "done", outcome: "ok", cost_usd: 0.1 })];
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/run/status")).toHaveLength(1); // the one full read, for availability
      expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/doctor")).toHaveLength(1);
      m.unmount();
    });
  });
});
