import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { AnswerBoxLive, type AnswerBoxViewProps } from "@local/components/AnswerBox";
import type { AnswerStatus } from "@local/lib/answers";

// The shipped box with its state and effects really running: React's hooks are swapped for the harness's (no DOM in these tests).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});

const JOB = "2026-10-21-acme-vp";
const answer = (over: Partial<AnswerStatus> = {}): AnswerStatus => ({ job: JOB, n: 1, state: "running", text: null, findings: [], error: null, max_chars: 600, own: false, ...over });
const view = (m: { output: unknown }): AnswerBoxViewProps => (m.output as { props: AnswerBoxViewProps }).props;

describe("AnswerBox, with its state running", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let replies: { status: number; body: unknown }[];
  let calls: { url: string; body: Record<string, unknown>; csrf: string | null }[];
  let clipboard: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    replies = [];
    calls = [];
    clipboard = [];
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown>, csrf: new Headers(init?.headers).get("x-jf-csrf") });
      const next = replies.shift() ?? { status: 500, body: {} };
      return { ok: next.status < 400, status: next.status, json: async () => next.body };
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { clipboard: { writeText: async (text: string) => void clipboard.push(text) } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const props = { csrf: "tok", jobId: JOB };
  const type = async (m: ReturnType<typeof mount<typeof props>>, question: string) => {
    view(m).onQuestion(question);
    await vi.advanceTimersByTimeAsync(0);
  };

  it("posts the question and the length with the CSRF token to /api/answer, and shows the draft once the poll says ready", async () => {
    const m = mount(AnswerBoxLive, props);
    await type(m, "Why this role?");
    view(m).onLength("450");
    replies = [{ status: 202, body: { ok: true, answer: answer({ max_chars: 450 }) } }];
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls[0]).toEqual({ url: "/api/answer", body: { job: JOB, question: "Why this role?", max_chars: 450 }, csrf: "tok" });
    expect(view(m).answer).toMatchObject({ state: "running", n: 1 });
    replies = [{ status: 200, body: { ok: true, answer: answer({ state: "ready", text: "I built a team to 27 people." }) } }];
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls[1]).toEqual({ url: "/api/answer/status", body: { job: JOB, n: 1 }, csrf: "tok" });
    expect(view(m).answer?.state).toBe("ready");
    expect(view(m).text).toBe("I built a team to 27 people.");
    expect(view(m).dirty).toBe(false);
    m.unmount();
  });

  it("polls every 3 seconds while the draft is queued or running, and not at all once it is ready or before any draft", async () => {
    const m = mount(AnswerBoxLive, props);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(0);
    await type(m, "Q");
    replies = [{ status: 202, body: { ok: true, answer: answer({ state: "queued" }) } }];
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    replies = [{ status: 200, body: { ok: true, answer: answer({ state: "queued" }) } }, { status: 200, body: { ok: true, answer: answer({ state: "running" }) } }, { status: 200, body: { ok: true, answer: answer({ state: "ready", text: "Done." }) } }];
    await vi.advanceTimersByTimeAsync(2_900);
    expect(calls.filter((c) => c.url === "/api/answer/status")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.filter((c) => c.url === "/api/answer/status")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls.filter((c) => c.url === "/api/answer/status")).toHaveLength(3);
    expect(view(m).answer?.state).toBe("ready");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls.filter((c) => c.url === "/api/answer/status")).toHaveLength(3); // ready: the polling stopped
    m.unmount();
  });

  it("stops polling when the box goes away", async () => {
    const m = mount(AnswerBoxLive, props);
    await type(m, "Q");
    replies = [{ status: 202, body: { ok: true, answer: answer() } }];
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    m.unmount();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls.filter((c) => c.url === "/api/answer/status")).toHaveLength(0);
  });

  it("shows the server's own error for a refused start (a 429 style answer) and keeps the question", async () => {
    const m = mount(AnswerBoxLive, props);
    await type(m, "Keep me");
    replies = [{ status: 429, body: { ok: false, code: "daily-cap", error: "Daily limit reached: 20 answers were drafted today." } }];
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    expect(view(m).error).toBe("Daily limit reached: 20 answers were drafted today.");
    expect(view(m).answer).toBeNull();
    expect(view(m).question).toBe("Keep me");
    expect(view(m).busy).toBe(false);
    m.unmount();
  });

  it("a request that fails outright says so in a fixed sentence", async () => {
    const m = mount(AnswerBoxLive, props);
    await type(m, "Q");
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    expect(view(m).error).toMatch(/did not go through/i);
    m.unmount();
  });

  it("editing the text turns Copy off until Check again answers ready", async () => {
    const m = mount(AnswerBoxLive, props);
    await type(m, "Q");
    replies = [{ status: 202, body: { ok: true, answer: answer({ state: "ready", text: "First draft." }) } }];
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    expect(view(m).answer?.state).toBe("ready");
    expect(view(m).text).toBe("First draft."); // a draft that is ready on the first answer is shown at once
    view(m).onText("First draft, edited.");
    await vi.advanceTimersByTimeAsync(0);
    expect(view(m).dirty).toBe(true);
    view(m).onCopy();
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboard).toEqual([]); // Copy is off while the text is unchecked, even if something calls it
    replies = [{ status: 200, body: { ok: true, answer: answer({ state: "needs-edits", text: "First draft, edited.", findings: [{ rule: "pronoun", claims: [] }] }) } }];
    view(m).onCheck();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.at(-1)).toEqual({ url: "/api/answer/check", body: { job: JOB, n: 1, text: "First draft, edited." }, csrf: "tok" });
    expect(view(m).answer?.state).toBe("needs-edits");
    expect(view(m).dirty).toBe(false);
    view(m).onCopy();
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboard).toEqual([]); // findings: still off
    view(m).onText("Fixed.");
    replies = [{ status: 200, body: { ok: true, answer: answer({ state: "ready", text: "Fixed." }) } }];
    view(m).onCheck();
    await vi.advanceTimersByTimeAsync(0);
    expect(view(m).answer?.state).toBe("ready");
    view(m).onCopy();
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboard).toEqual(["Fixed."]);
    expect(view(m).copied).toBe(true);
    m.unmount();
  });

  it("a held check clears the text and shows no draft; a failed check keeps what was typed and shows the server's error", async () => {
    const m = mount(AnswerBoxLive, props);
    await type(m, "Q");
    replies = [{ status: 202, body: { ok: true, answer: answer({ state: "ready", text: "Draft." }) } }];
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    view(m).onText("Typed words");
    replies = [{ status: 502, body: { ok: false, error: "The draft could not be checked." } }];
    view(m).onCheck();
    await vi.advanceTimersByTimeAsync(0);
    expect(view(m).error).toBe("The draft could not be checked.");
    expect(view(m).text).toBe("Typed words");
    expect(view(m).dirty).toBe(true);
    replies = [{ status: 200, body: { ok: true, answer: answer({ state: "held", text: null }) } }];
    view(m).onCheck();
    await vi.advanceTimersByTimeAsync(0);
    expect(view(m).answer?.state).toBe("held");
    expect(view(m).text).toBe("");
    m.unmount();
  });

  it("a clipboard that refuses says so, and Copy is not reported as done", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => { throw new Error("denied"); } } });
    const m = mount(AnswerBoxLive, props);
    await type(m, "Q");
    replies = [{ status: 202, body: { ok: true, answer: answer({ state: "ready", text: "Draft." }) } }];
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    view(m).onCopy();
    await vi.advanceTimersByTimeAsync(0);
    expect(view(m).copied).toBe(false);
    expect(view(m).error).toMatch(/copy/i);
    m.unmount();
  });

  it("a second Draft answer while one is running sends nothing", async () => {
    const m = mount(AnswerBoxLive, props);
    await type(m, "Q");
    replies = [{ status: 202, body: { ok: true, answer: answer() } }];
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    const before = calls.length;
    view(m).onDraft();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(before);
    m.unmount();
  });
});
