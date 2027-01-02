import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { ApplyRunStatus, ApplyRunView, type ApplyRunViewProps } from "@local/components/ApplyRunStatus";
import { ACTIVE_POLL_MS } from "@local/lib/run-activity";
import type { ApplyProgress } from "@local/lib/apply-run-client";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});

const JOB = "2026-11-20-acme-vp";
const OTHER = "2026-11-21-borealis-head";
const noop = () => undefined;
const run = (over: Partial<ApplyProgress> = {}): ApplyProgress => ({ job: JOB, n: 1, state: "working", reason: null, page: 2, questions: 8, open: 0, steps: [], ...over });
const base: ApplyRunViewProps = { jobId: JOB, blocked: null, run: null, busy: "", note: null, onStart: noop, onStop: noop };
const html = (over: Partial<ApplyRunViewProps> = {}) => renderToStaticMarkup(<ApplyRunView {...base} {...over} />);
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const button = (markup: string, id: string) => markup.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))?.[0] ?? "";

describe("the button", () => {
  it("is on for a ready job with no run", () => {
    expect(button(html(), "apply-run-start")).not.toBe("");
    expect(button(html(), "apply-run-start")).not.toContain("disabled");
  });
  it("is off with its reason when the job is not ready", () => {
    const off = html({ blocked: "Approve this job's documents first." });
    expect(button(off, "apply-run-start")).toContain("disabled");
    expect(text(off)).toContain("Approve this job's documents first.");
  });
  it("is off while Claude fills another application, and links to that job", () => {
    const off = html({ run: run({ job: OTHER }) });
    expect(button(off, "apply-run-start")).toContain("disabled");
    expect(text(off)).toContain("Claude is filling another application");
    expect(off).toContain(`href="/jobs/${OTHER}"`);
    expect(button(off, "apply-run-stop")).toBe(""); // it is stopped on its own page
  });
  it("another job's run that ended says nothing here", () => {
    const on = html({ run: run({ job: OTHER, state: "ended", reason: "finished" }) });
    expect(button(on, "apply-run-start")).not.toContain("disabled");
    expect(text(on)).not.toContain("another application");
  });
});

describe("the progress", () => {
  it.each([
    [run({ state: "starting", page: 0, questions: 0 }), "Claude is opening the form."],
    [run(), "Claude is working on page 2 (8 questions)."],
    [run({ questions: 1 }), "page 2 (1 question)"],
    [run({ state: "waiting", open: 2 }), "2 questions in the panel"],
    [run({ state: "waiting", open: 1 }), "1 question in the panel"],
    [run({ state: "waiting" }), "Claude waits for you to check the page and go to the next one."],
    [run({ state: "paused" }), "You have the page. Press I'm done in the panel when Claude may go on."],
    [run({ reason: "stopped" }), "Claude is being stopped."],
  ])("%j", (progress, words) => {
    expect(text(html({ run: progress }))).toContain(words);
  });
  it("shows the last steps and a Stop, in place of the start button", () => {
    const live = html({ run: run({ steps: [1, 2, 3, 4, 5].map((n) => ({ at: n, kind: "tool" as const, label: `Step ${n}` })) }) });
    expect(button(live, "apply-run-stop")).not.toContain("disabled");
    expect(button(live, "apply-run-start")).toBe("");
    expect(text(live)).toContain("Step 5");
    expect(text(live)).not.toContain("Step 1 ");
  });
  it("Stop is off once it was pressed", () => {
    expect(button(html({ run: run(), busy: "stop" }), "apply-run-stop")).toContain("disabled");
    expect(button(html({ run: run({ reason: "stopped" }) }), "apply-run-stop")).toContain("disabled");
  });
  it.each([["finished", /Check every answer/], ["pay-shown", /never sees/], ["tab-closed", /tab was closed/], ["something-new", /stopped with an error/]])("an end says why: %s", (reason, words) => {
    const ended = html({ run: run({ state: "ended", reason }) });
    expect(text(ended)).toMatch(words);
    expect(button(ended, "apply-run-start")).not.toContain("disabled");
  });
});

describe("the container", () => {
  let now: ApplyProgress | null;
  let posts: { url: string; body: unknown; csrf: string | undefined }[];
  let stopAnswer: { ok: boolean; status: number; body: unknown };
  const view = (mounted: { output: unknown }) => (mounted.output as { props: ApplyRunViewProps }).props;
  const mounted = () => mount(ApplyRunStatus, { csrf: "c", jobId: JOB, blocked: null });

  beforeEach(() => {
    vi.useFakeTimers();
    now = null;
    posts = [];
    stopAnswer = { ok: true, status: 200, body: { ok: true } };
    vi.stubGlobal("document", { hidden: false, addEventListener: noop, removeEventListener: noop });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return { ok: true, status: 200, json: async () => ({ ok: true, run: now }) };
      posts.push({ url, body: JSON.parse(String(init.body)), csrf: (init.headers as Record<string, string>)["x-jf-csrf"] });
      return { ok: stopAnswer.ok, status: stopAnswer.status, json: async () => stopAnswer.body };
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  it("follows the run, and stops asking once it is gone from the page", async () => {
    now = run();
    const page = mounted();
    await wait();
    expect(view(page).run).toMatchObject({ state: "working", page: 2 });
    now = run({ state: "waiting", open: 2 });
    await wait(ACTIVE_POLL_MS);
    expect(view(page).run).toMatchObject({ state: "waiting", open: 2 });
    page.unmount();
    const asked = vi.mocked(fetch).mock.calls.length;
    await wait(ACTIVE_POLL_MS * 5);
    expect(vi.mocked(fetch).mock.calls.length).toBe(asked);
  });
  it("keeps what it showed when the manager does not answer, and ignores an odd answer", async () => {
    now = run();
    const page = mounted();
    await wait();
    vi.mocked(fetch).mockRejectedValueOnce(new Error("down"));
    await wait(ACTIVE_POLL_MS);
    expect(view(page).run).toMatchObject({ page: 2 });
    now = { job: 5 } as unknown as ApplyProgress;
    await wait(ACTIVE_POLL_MS);
    expect(view(page).run).toMatchObject({ page: 2 });
  });
  it("Stop names the job, with the session's token", async () => {
    now = run();
    const page = mounted();
    await wait();
    view(page).onStop();
    await wait();
    expect(posts).toEqual([{ url: "/api/apply-run", body: { job: JOB, stop: true }, csrf: "c" }]);
    expect(view(page).busy).toBe("");
  });
  it("a refused Stop shows the reason", async () => {
    now = run();
    stopAnswer = { ok: false, status: 409, body: { ok: false, error: "That apply run is not active any more." } };
    const page = mounted();
    await wait();
    view(page).onStop();
    await wait();
    expect(view(page).note).toEqual({ tone: "error", text: "That apply run is not active any more." });
  });
  it("the start goes to the extension, and its answer is shown", async () => {
    const page = mounted();
    await wait();
    view(page).onStart();
    await wait();
    expect(view(page).note).toEqual({ tone: "error", text: "Claude was not started (extension not detected)." });
    expect(posts).toEqual([]); // the page itself starts nothing
  });
});
