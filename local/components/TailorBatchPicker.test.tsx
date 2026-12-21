import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { MAX_BATCH, TailorBatchPicker, TailorBatchView, batchConfirmText, type TailorBatchViewProps } from "@local/components/TailorBatchPicker";
import { BATCH_STATUSES, tailorBatchJobs, type BatchJob } from "@local/lib/batch-jobs";
import { KINDS } from "@local/lib/runner-config";
import { BATCH_FAILED } from "@local/lib/documents-copy";
import { RUN_STARTED_EVENT, resetRunStatusStoreForTests } from "@local/lib/run-status-client";

// The container with its state really running: React's hooks are swapped for the harness's (no DOM in these tests).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});

const YES = { available: true, reason: null, hint: null };
const A: BatchJob = { id: "2026-11-20-acme-vp", company: "Acme", title: "VP Engineering", score: 88, status: "pursue" };
const B: BatchJob = { id: "2026-11-21-borealis-head", company: "Borealis", title: "Head of Platform", score: 75, status: "pursue" };
const C: BatchJob = { id: "2026-11-22-cobalt-cto", company: "Cobalt", title: "CTO", score: null, status: "pursue" };
const D: BatchJob = { id: "2026-11-23-delta-vp", company: "Delta", title: "VP Platform", score: 60, status: "tailored" };

const viewProps = (over: Partial<TailorBatchViewProps> = {}): TailorBatchViewProps => ({
  jobs: [A, B, C], selected: new Set<string>(), busy: false, available: YES, results: null, error: null, onToggle: () => undefined, onStart: () => undefined, ...over,
});
const render = (over: Partial<TailorBatchViewProps> = {}) => renderToStaticMarkup(<TailorBatchView {...viewProps(over)} />);

describe("batchConfirmText", () => {
  it("names each job and the most the batch can cost", () => {
    expect(batchConfirmText([A, B], 5)).toBe(
      "Generate documents for 2 jobs: Acme (VP Engineering); Borealis (Head of Platform). Each run uses your Claude usage, up to $5 each, at most $10 in all. Three run at once; the rest wait in the queue.",
    );
  });

  it("uses the singular for one job, and keeps cents out of whole amounts and rounding noise out of fractions", () => {
    expect(batchConfirmText([A], 5)).toBe("Generate documents for 1 job: Acme (VP Engineering). Each run uses your Claude usage, up to $5 each, at most $5 in all. Three run at once; the rest wait in the queue.");
    expect(batchConfirmText([A, B, C], 0.1)).toContain("up to $0.1 each, at most $0.3 in all");
    expect(batchConfirmText([A, B], 4.5)).toContain("up to $4.5 each, at most $9 in all");
  });

  it("says that a tailored job's documents are redrafted and must be approved again, and still shows the most it can cost", () => {
    expect(batchConfirmText([A, D], 5)).toBe(
      "Generate documents for 2 jobs: Acme (VP Engineering); Delta (VP Platform). Each run uses your Claude usage, up to $5 each, at most $10 in all. Three run at once; the rest wait in the queue."
      + " Delta (VP Platform) is already tailored: Claude redrafts its documents, the current drafts are replaced, and you must approve them again.",
    );
    const two = batchConfirmText([D, { ...D, id: "x", company: "Echo", title: "CTO" }], 5);
    expect(two).toContain("Delta (VP Platform); Echo (CTO) are already tailored: Claude redrafts their documents, the current drafts are replaced, and you must approve them again.");
    expect(two).toContain("at most $10 in all");
    expect(batchConfirmText([A, B], 5)).not.toContain("tailored");
  });
});

describe("tailorBatchJobs", () => {
  const job = (id: string, status: string, score: number | null, company = "Co", applied_on: string | null = null) => ({ id, status, score, company, title: "T", applied_on, extra: "dropped" });

  it("keeps the scored, pursue and tailored jobs that are not applied, best score first, an unscored job last, ties by company", () => {
    const out = tailorBatchJobs([job("a", "pursue", 70, "Zed"), job("b", "applied", 99), job("c", "pursue", null), job("d", "tailored", 90), job("e", "pursue", 70, "Alpha"), job("f", "tailored", 95, "Co", "2026-11-01"), job("g", "scored", 99), job("h", "found", 99), job("i", "skip", 99)]);
    expect(out.map((j) => j.id)).toEqual(["g", "d", "e", "a", "c"]);
    expect(Object.keys(out[0]).sort()).toEqual(["company", "id", "score", "status", "title"]);
    expect(out.map((j) => j.status)).toEqual(["scored", "tailored", "pursue", "pursue", "pursue"]);
  });

  it("says which jobs have no posting text: one the run fetches first, one that has to be pasted; a job that has its text says nothing", () => {
    const row = { ...job("a", "scored", 70), jd_empty: true };
    const [fetch, missing, ready, older] = tailorBatchJobs([{ ...row, jd_fetchable: true }, { ...row, id: "b", jd_fetchable: false }, job("c", "scored", 70), { ...row, id: "d", jd_empty: undefined }]);
    expect([fetch.posting, missing.posting, ready.posting, older.posting]).toEqual(["fetch", "missing", undefined, undefined]);
  });

  it("offers exactly the statuses the manager's tailor run accepts", () => {
    expect([...BATCH_STATUSES]).toEqual([...(KINDS.tailor.statuses ?? [])]);
  });
});

describe("TailorBatchView", () => {
  it("lists the jobs it is given, each as a real checkbox inside a label", () => {
    const html = render();
    expect(html.match(/<label[^>]*>[^]*?<\/label>/g)).toHaveLength(3);
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).toContain("Acme");
    expect(html).toContain("VP Engineering");
    expect(html.indexOf("Acme")).toBeLessThan(html.indexOf("Borealis"));
    expect(html).toContain("88");
  });

  it("labels each row by its status: a tailored job reads as a redraft, a pursue job as pursue", () => {
    const html = render({ jobs: [A, D] });
    const rows = html.match(/<label[^>]*>[^]*?<\/label>/g) ?? [];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('data-testid="batch-status"');
    expect(rows[0]).toMatch(/>pursue</);
    expect(rows[1]).toMatch(/data-testid="batch-status"[^>]*>tailored \(redraft\)</);
  });

  it("a scored job reads as a first draft that moves it to Pursuing", () => {
    const html = render({ jobs: [{ ...A, id: "2026-11-24-echo-cto", status: "scored" }] });
    expect(html).toMatch(/data-testid="batch-status"[^>]*>scored \(first draft\)</);
  });

  it("the block's hint says it takes scored, pursuing and tailored jobs", () => {
    expect(render()).toContain("scored, pursuing or already tailored");
  });

  it("a job with no posting text to read cannot be ticked and says what to do; one the run can fetch says so and can", () => {
    const html = render({ jobs: [{ ...A, posting: "missing" }, { ...B, posting: "fetch" }] });
    const [missing, fetch] = html.match(/<label[^>]*>[^]*?<\/label>/g) ?? [];
    expect(missing).toMatch(/type="checkbox"[^>]*disabled/);
    expect(missing).toContain("no posting text: paste it into the job&#x27;s jd.md first");
    expect(fetch).not.toContain("disabled");
    expect(fetch).toContain("the posting is fetched first");
  });

  it("a refused job is announced as an alert, apart from the ones that started", () => {
    const html = render({ results: [{ job: A.id, state: "running" }, { job: C.id, state: "refused", error: "This job has no posting text." }] });
    expect(html).toMatch(/<ul[^>]*role="status"[^>]*><li>Acme \(VP Engineering\): started<\/li><\/ul>/);
    expect(html).toMatch(/<ul[^>]*role="alert"[^>]*><li>Cobalt \(CTO\): This job has no posting text\.<\/li><\/ul>/);
    const allRefused = render({ results: [{ job: C.id, state: "refused" }] });
    expect(allRefused).not.toContain('role="status"');
    expect(render({ results: [{ job: A.id, state: "queued" }] })).not.toContain('role="alert"');
  });

  it("the button counts the selection and is disabled at zero", () => {
    expect(render()).toMatch(/data-testid="batch-start"[^>]*disabled[^>]*>Generate documents for 0 selected</);
    const html = render({ selected: new Set([A.id, B.id]) });
    expect(html).toContain(">Generate documents for 2 selected<");
    expect(html).not.toMatch(/data-testid="batch-start"[^>]*disabled/);
    expect(html).toMatch(/<input[^>]*checked=""[^>]*>/);
  });

  it("is disabled while a request is in flight", () => {
    expect(render({ selected: new Set([A.id]), busy: true })).toMatch(/data-testid="batch-start"[^>]*disabled/);
  });

  it("is disabled with the reason when the runner is unavailable", () => {
    const html = render({ selected: new Set([A.id]), available: { available: false, reason: "Claude will not edit the tracker on main.", hint: "Run it by hand." } });
    expect(html).toMatch(/data-testid="batch-start"[^>]*disabled/);
    expect(html).toContain("Claude will not edit the tracker on main.");
    expect(html).toContain("Run it by hand.");
  });

  it("stops offering more than the route takes at once", () => {
    const many = Array.from({ length: MAX_BATCH + 1 }, (_, i): BatchJob => ({ id: `job-${i}`, company: `Co${i}`, title: "T", score: 50, status: "pursue" }));
    const html = render({ jobs: many, selected: new Set(many.slice(0, MAX_BATCH).map((j) => j.id)) });
    expect(html.match(/type="checkbox"[^>]*disabled/g)).toHaveLength(1); // only the unchecked one left over
    expect(html).toContain(`Up to ${MAX_BATCH} at a time.`);
  });

  it("shows each job's answer, a refusal as the route worded it, and a request error as an alert", () => {
    const html = render({ results: [{ job: A.id, state: "running" }, { job: B.id, state: "queued" }, { job: C.id, state: "refused", error: "Claude is busy with another job." }] });
    expect(html).toContain("Acme (VP Engineering): started");
    expect(html).toContain("Borealis (Head of Platform): queued");
    expect(html).toContain("Cobalt (CTO): Claude is busy with another job.");
    expect(render({ error: "That did not go through." })).toMatch(/role="alert"[^>]*>That did not go through\./);
    expect(render({ error: BATCH_FAILED })).toContain("check the run panel");
  });

  it("every control is a real button or input, with no autofocus", () => {
    const html = render({ selected: new Set([A.id]) });
    expect(html.toLowerCase()).not.toContain("autofocus");
    for (const button of html.match(/<button[^>]*>/g) ?? []) expect(button).toContain('type="button"');
  });
});

describe("TailorBatchPicker", () => {
  let events: string[];
  let confirmed: string[];
  let answer: boolean;
  let fetchMock: ReturnType<typeof vi.fn>;
  let reply: { status: number; body: unknown };

  beforeEach(() => {
    vi.useFakeTimers();
    resetRunStatusStoreForTests();
    events = [];
    confirmed = [];
    answer = true;
    reply = { status: 202, body: { ok: true, results: [{ job: A.id, state: "running" }, { job: B.id, state: "queued" }] } };
    vi.stubGlobal("window", {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: (event: Event) => { events.push(event.type); return true; },
      confirm: (message: string) => { confirmed.push(message); return answer; },
    });
    vi.stubGlobal("document", { hidden: false, addEventListener: () => undefined, removeEventListener: () => undefined });
    fetchMock = vi.fn(async () => ({ ok: reply.status < 400, status: reply.status, json: async () => reply.body }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    resetRunStatusStoreForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const props = { csrf: "tok", jobs: [A, B, C], budgetUsd: 5, availability: YES };
  const view = (m: { output: unknown }) => (m.output as { props: TailorBatchViewProps }).props;
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const posted = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");

  it("posts the selected job ids, in list order, to /api/run/queue with the CSRF header, and fires the run-started event", async () => {
    const m = mount(TailorBatchPicker, props);
    view(m).onToggle(B.id);
    view(m).onToggle(A.id);
    expect([...view(m).selected].sort()).toEqual([A.id, B.id].sort());
    view(m).onStart();
    await flush();
    expect(confirmed).toEqual([batchConfirmText([A, B], 5)]);
    expect(posted()).toHaveLength(1);
    expect(posted()[0][0]).toBe("/api/run/queue");
    expect(posted()[0][1].headers).toMatchObject({ "x-jf-csrf": "tok", "content-type": "application/json" });
    expect(JSON.parse(posted()[0][1].body as string)).toEqual({ jobs: [A.id, B.id] });
    expect(events).toContain(RUN_STARTED_EVENT);
    m.unmount();
  });

  it("shows each job's answer and clears the selection after a 202", async () => {
    const m = mount(TailorBatchPicker, props);
    view(m).onToggle(A.id);
    view(m).onToggle(B.id);
    view(m).onStart();
    await flush();
    expect(view(m).results).toEqual([{ job: A.id, state: "running" }, { job: B.id, state: "queued" }]);
    expect(view(m).selected.size).toBe(0);
    expect(view(m).busy).toBe(false);
    m.unmount();
  });

  it("a declined confirm sends nothing and keeps the selection", async () => {
    answer = false;
    const m = mount(TailorBatchPicker, props);
    view(m).onToggle(A.id);
    view(m).onStart();
    await flush();
    expect(confirmed).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events).not.toContain(RUN_STARTED_EVENT);
    expect(view(m).selected.has(A.id)).toBe(true);
    m.unmount();
  });

  it("starting with nothing selected does nothing, not even a confirm", async () => {
    const m = mount(TailorBatchPicker, props);
    view(m).onStart();
    await flush();
    expect(confirmed).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    m.unmount();
  });

  it("shows the route's own refusal text when the request is refused, and keeps the selection", async () => {
    reply = { status: 400, body: { ok: false, error: "jobs must be a list of 1 to 20 job references" } };
    const m = mount(TailorBatchPicker, props);
    view(m).onToggle(A.id);
    view(m).onStart();
    await flush();
    expect(view(m).error).toBe("jobs must be a list of 1 to 20 job references");
    expect(view(m).selected.has(A.id)).toBe(true);
    expect(events).not.toContain(RUN_STARTED_EVENT);
    m.unmount();
  });

  it("shows a fixed sentence when the request cannot be made, and ignores an answer that is not a list of results", async () => {
    fetchMock.mockImplementationOnce(async () => { throw new Error("down"); });
    const m = mount(TailorBatchPicker, props);
    view(m).onToggle(A.id);
    view(m).onStart();
    await flush();
    expect(view(m).error).toBe(BATCH_FAILED);
    reply = { status: 202, body: { ok: true, results: "nope" } };
    view(m).onStart();
    await flush();
    expect(view(m).results).toBeNull();
    expect(view(m).error).toBe(BATCH_FAILED);
    m.unmount();
  });

  it("will not take more than the cap into one request", async () => {
    const many = Array.from({ length: MAX_BATCH + 2 }, (_, i): BatchJob => ({ id: `job-${i}`, company: `Co${i}`, title: "T", score: 50, status: "pursue" }));
    const m = mount(TailorBatchPicker, { ...props, jobs: many });
    for (const job of many) view(m).onToggle(job.id);
    expect(view(m).selected.size).toBe(MAX_BATCH);
    m.unmount();
  });
});

describe("the dashboard", () => {
  const page = readFileSync(join(__dirname, "..", "app", "page.tsx"), "utf8");

  it("passes the picker as the owner's links slot, only when a job is being pursued, with the tailor budget and availability", () => {
    expect(page).toMatch(/linksSlot=\{/);
    expect(page).toContain("<TailorBatchPicker");
    expect(page).toContain('budgetFor("tailor")');
    expect(page).toContain('availability("tailor"');
    expect(page).toContain("tailorBatchJobs(");
    expect(page).toMatch(/batchJobs\.length > 0/);
  });

  it("calls only server-safe code: the module the page takes tailorBatchJobs from is not a client module, which a server page cannot call", () => {
    const from = /import \{[^}]*\btailorBatchJobs\b[^}]*\} from "@local\/([^"]+)"/.exec(page);
    expect(from).not.toBeNull();
    const source = readFileSync(join(__dirname, "..", `${from![1]}.ts`), "utf8");
    expect(source).not.toMatch(/^["']use client["']/m);
    // the picker itself is a client module: the page renders it and calls nothing else from it
    expect(page).not.toMatch(/\{[^}]*\b(batchConfirmText|MAX_BATCH)\b[^}]*\} from "@local\/components\/TailorBatchPicker"/);
  });
});
