import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { RunActivityPanel, RunActivityView } from "@local/components/RunActivityPanel";
import { NO_COST, QUIET_AFTER_S, groupEntries, IDLE_RUN, type FoundLink } from "@local/lib/run-activity";
import { RUN_STARTED_EVENT, resetRunStatusStoreForTests } from "@local/lib/run-status-client";
import type { RunStatus } from "@local/lib/runner";

// The container with its effects really running: React's hooks are swapped for the harness's (no DOM in these tests).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});
// A pass-through, so the view renders to markup without the app router.
vi.mock("next/link", () => ({
  default: (props: Record<string, unknown> & { children?: unknown }) => {
    const { prefetch: _prefetch, children, ...rest } = props;
    return <a {...(rest as object)}>{children as never}</a>;
  },
}));

const router = { refresh: vi.fn() };
const page = { path: "/" };
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => page.path }));

const T0 = Date.parse("2026-11-27T10:00:00.000Z");
const iso = (secondsAfter: number) => new Date(T0 + secondsAfter * 1000).toISOString();
const ID = (c: string) => c.repeat(16);

const base = (over: Partial<RunStatus>): RunStatus => ({ ...IDLE_RUN, run_id: ID("a"), entry_id: ID("a"), started_at: iso(0), ...over });
const tailorRunning = (over: Partial<RunStatus> = {}) => base({ state: "running", kind: "tailor", job: "2026-11-20-acme-vp", target: "Acme · VP Engineering", last_event_at: iso(1), via: "manager", ...over });
const tailorDone = (over: Partial<RunStatus> = {}) => tailorRunning({ state: "done", outcome: "ok", cost_usd: 0.357, last_event_at: iso(192), ...over });
const steps = (labels: string[]) => labels.map((label, i) => ({ at: i * 4, kind: "tool" as const, label }));

const view = (entries: ReturnType<typeof groupEntries>, nowMs = T0 + 25_000) =>
  renderToStaticMarkup(<RunActivityView entries={entries} nowMs={nowMs} onDismiss={() => undefined} onCancel={() => undefined} onConfirmLink={() => undefined} />);

describe("RunActivityView", () => {
  it("renders nothing with no entry", () => {
    expect(view([])).toBe("");
  });

  it("a running entry: title, live marker, elapsed time, its steps oldest first in a polite live list, and a Cancel button", () => {
    const html = view(groupEntries([tailorRunning({ steps: steps(["started (Generate documents, budget $5)", "read request.json", "wrote resume.md"]) })]));
    expect(html).toContain("Generate documents: Acme · VP Engineering");
    expect(html).toMatch(/data-live/);
    expect(html).toContain(">0:25<");
    expect(html).toMatch(/<ol[^>]*aria-live="polite"/);
    expect(html.indexOf("started (Generate")).toBeLessThan(html.indexOf("read request.json"));
    expect(html.indexOf("read request.json")).toBeLessThan(html.indexOf("wrote resume.md"));
    expect(html).toContain(">0:04<"); // a step's own time
    expect(html).toMatch(/<button[^>]*data-testid="run-cancel"[^>]*>Cancel<\/button>/);
    expect(html).not.toContain("Dismiss");
  });

  it("an entry with dropped steps opens its list with 'N earlier steps'", () => {
    const html = view(groupEntries([tailorRunning({ steps: steps(["wrote resume.md"]), steps_dropped: 17 })]));
    expect(html.indexOf("17 earlier steps")).toBeGreaterThan(-1);
    expect(html.indexOf("17 earlier steps")).toBeLessThan(html.indexOf("wrote resume.md"));
  });

  it("an ended entry stays: outcome, duration, cost to two decimals, the result link and Dismiss, with no Cancel and no live marker", () => {
    const html = view(groupEntries([tailorDone({ steps: steps(["wrote resume.md"]) })]));
    expect(html).toContain("Drafted. Review the documents on the job page, then approve.");
    expect(html).toContain("took 3:12");
    expect(html).toContain("$0.36");
    expect(html).toMatch(/<a[^>]*href="\/jobs\/2026-11-20-acme-vp#documents"/);
    expect(html).toMatch(/<button[^>]*data-testid="run-dismiss"[^>]*>Dismiss<\/button>/);
    expect(html).not.toContain(">Cancel<");
    expect(html).not.toMatch(/data-live/);
  });

  it("says the cost was not reported for a run that ended with no result", () => {
    const html = view(groupEntries([tailorDone({ state: "cancelled", cost_usd: null, outcome: null })]));
    expect(html).toContain(NO_COST);
    expect(html).toContain("Cancelled. Nothing was published.");
  });

  it("shows the quiet line only past the threshold", () => {
    const run = tailorRunning({ last_event_at: iso(0) });
    expect(view(groupEntries([run]), T0 + QUIET_AFTER_S * 1000)).not.toContain("quiet for");
    expect(view(groupEntries([run]), T0 + 47_000)).toContain("quiet for 47 s, still running");
  });

  it("a queued entry reads 'queued (position N)' with Remove and no Cancel or live marker", () => {
    const html = view(groupEntries([tailorRunning({ state: "queued", queue_position: 2, started_at: null, last_event_at: null })]));
    expect(html).toContain("queued (position 2)");
    expect(html).toMatch(/<button[^>]*data-testid="run-remove"[^>]*>Remove<\/button>/);
    expect(html).not.toContain(">Cancel<");
    expect(html).not.toMatch(/data-live/);
  });

  it("the header shows the total over the entries listed", () => {
    const entries = groupEntries([tailorDone({ cost_usd: 0.36 }), tailorDone({ run_id: ID("b"), entry_id: ID("b"), cost_usd: 1.2 }), tailorRunning({ run_id: ID("c"), entry_id: ID("c") })]);
    expect(view(entries)).toContain("Total $1.56");
  });

  it("a search with its scoring and link runs shows one entry with three titled sections", () => {
    const find = (over: Partial<RunStatus>) => base({ state: "done", kind: "find-jobs", job: "2026-11-27-find-aaaa", entry_id: ID("1"), cost_usd: 0.5, last_event_at: iso(60), ...over });
    const html = view(groupEntries([
      find({ run_id: ID("1"), find_mode: "alerts", started_at: iso(0) }),
      find({ run_id: ID("2"), find_mode: "score", started_at: iso(70) }),
      find({ run_id: ID("3"), find_mode: "links", started_at: iso(140), state: "running", cost_usd: null }),
    ]));
    expect(html.match(/data-testid="run-entry"/g)).toHaveLength(1);
    expect(html.indexOf(">Search<")).toBeLessThan(html.indexOf(">Scoring<"));
    expect(html.indexOf(">Scoring<")).toBeLessThan(html.indexOf(">Application links<"));
    expect(html).toContain("Find jobs: LinkedIn job alerts");
  });

  it("every control is a real button of its own, and a step label is escaped, never markup", () => {
    const html = view(groupEntries([tailorRunning({ steps: steps(["<img src=x onerror=alert(1)>"]) }), tailorDone({ run_id: ID("b"), entry_id: ID("b") })]));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    for (const button of html.match(/<button[^>]*>/g) ?? []) expect(button).toContain('type="button"');
  });

  it("carries no autofocus", () => {
    expect(view(groupEntries([tailorRunning(), tailorDone({ run_id: ID("b"), entry_id: ID("b") })])).toLowerCase()).not.toContain("autofocus");
  });
});

describe("the layout", () => {
  const layout = readFileSync(join(__dirname, "..", "app", "layout.tsx"), "utf8");

  it("mounts the panel once, right after the header, with the page's CSRF value, and only when the tracker view loaded", () => {
    expect(layout.match(/<RunActivityPanel /g)).toHaveLength(1);
    expect(layout.indexOf("<Nav ")).toBeLessThan(layout.indexOf("<RunActivityPanel "));
    expect(layout.indexOf("<RunActivityPanel ")).toBeLessThan(layout.indexOf("{children}"));
    expect(layout).toMatch(/shell !== null && <RunActivityPanel csrf=\{shell\.csrf\} links=\{shell\.links\} linksAt=\{shell\.linksAt\} \/>/);
  });
});

describe("RunActivityPanel", () => {
  let listeners: Map<string, () => void>;
  let runs: RunStatus[];
  let fetchMock: ReturnType<typeof vi.fn>;
  let storage: Map<string, string>;
  let htmlAttrs: Set<string>;
  let pinned: { dataset: Record<string, string>; scrollHeight: number; scrollTop: number; focus: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    router.refresh.mockClear();
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 25_000);
    resetRunStatusStoreForTests();
    listeners = new Map();
    runs = [];
    storage = new Map();
    htmlAttrs = new Set();
    pinned = { dataset: {}, scrollHeight: 900, scrollTop: 0, focus: vi.fn() };
    vi.stubGlobal("window", {
      addEventListener: (name: string, fn: () => void) => void listeners.set(name, fn),
      removeEventListener: (name: string) => void listeners.delete(name),
      dispatchEvent: (event: Event) => { listeners.get(event.type)?.(); return true; },
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      querySelectorAll: () => [pinned],
      documentElement: { setAttribute: (name: string) => void htmlAttrs.add(name), removeAttribute: (name: string) => void htmlAttrs.delete(name) },
    });
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value) });
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: true, status: 200, json: async () => ({ ok: true }) };
      return { ok: true, json: async () => ({ ok: true, status: runs[0] ?? IDLE_RUN, runs }) };
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    resetRunStatusStoreForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);
  const html = (m: { output: unknown }) => renderToStaticMarkup(m.output as never);
  const props = (m: { output: unknown }) => (m.output as { props: Parameters<typeof RunActivityView>[0] }).props;

  const LINK_JOB = "2026-11-06-acme-director";
  const FOUND = "https://careers.acme.test/jobs/341420";
  const linkRun = (over: Partial<RunStatus> = {}) => base({ state: "done", kind: "find-jobs", find_mode: "link", job: "2026-11-28-find-aaaa", link_job: LINK_JOB, target: "Acme · Director", cost_usd: 0.33, last_event_at: iso(62), ...over });

  // The page is re-read by the panel, which is on every page: the button that started a run may be gone by the time it ends.
  it("re-reads the page once when a run it saw going ends", async () => {
    runs = [linkRun({ state: "running", cost_usd: null })];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(router.refresh).not.toHaveBeenCalled();
    runs = [linkRun()];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    m.unmount();
  });

  it("does not re-read the page for a run that had already ended when the page opened, or for a dismissed one leaving the list", async () => {
    runs = [tailorDone()];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    await vi.advanceTimersByTimeAsync(20_000);
    runs = [];
    await vi.advanceTimersByTimeAsync(20_000);
    expect(router.refresh).not.toHaveBeenCalled();
    m.unmount();
  });

  it("re-reads the page for a run that started and ended between two reads", async () => {
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    runs = [linkRun()];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    m.unmount();
  });

  it("an ended link run shows the link waiting for the owner, with Confirm, and links to the job", async () => {
    runs = [linkRun()];
    const m = mount(RunActivityPanel, { csrf: "tok", links: { [LINK_JOB]: { suggested: FOUND, saved: null, posting: null } } });
    await flush();
    expect(html(m)).toMatch(new RegExp(`<a[^>]*href="${FOUND}"[^>]*target="_blank"`));
    expect(html(m)).toMatch(/<button[^>]*data-testid="run-link-confirm"[^>]*>Confirm<\/button>/);
    expect(html(m)).toContain("Found by search, please check");
    expect(html(m)).toContain("Finished. Check the link, then confirm it.");
    expect(html(m)).not.toContain("waits on the job page");
    expect(html(m)).toMatch(new RegExp(`<a[^>]*href="/jobs/${LINK_JOB}#application"[^>]*>Open job</a>`));
    m.unmount();
  });

  it("Confirm names the job only, then re-reads the page; the saved link shows with no button", async () => {
    runs = [linkRun()];
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: true, status: 200, json: async () => ({ ok: true, lines: [], validate: 0 }) };
      return { ok: true, json: async () => ({ ok: true, status: runs[0] ?? IDLE_RUN, runs }) };
    });
    const m = mount(RunActivityPanel, { csrf: "tok", links: { [LINK_JOB]: { suggested: FOUND, saved: null, posting: null } } as Record<string, FoundLink> });
    await flush();
    props(m).onConfirmLink(LINK_JOB);
    await flush();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[0]).toBe("/api/action");
    expect(post?.[1].headers).toMatchObject({ "x-jf-csrf": "tok" });
    expect(JSON.parse(post?.[1].body as string)).toEqual({ action: "confirm-suggested-link", job: LINK_JOB });
    expect(router.refresh).toHaveBeenCalledTimes(1);
    m.setProps({ csrf: "tok", links: { [LINK_JOB]: { suggested: null, saved: FOUND, posting: null } } });
    expect(html(m)).toContain("Saved application link");
    expect(html(m)).toContain("Finished. This job has a saved application link.");
    expect(html(m)).toContain(`href="${FOUND}"`);
    expect(html(m)).not.toContain("run-link-confirm");
    m.unmount();
  });

  const POSTING = "https://www.linkedin.com/jobs/view/4482159029/";
  const READ_AFTER = T0 + 90_000;

  it("an ended link run that found nothing says so plainly and sends the owner to LinkedIn's Apply button", async () => {
    runs = [linkRun()];
    const m = mount(RunActivityPanel, { csrf: "tok", links: { [LINK_JOB]: { suggested: null, saved: null, posting: POSTING } }, linksAt: READ_AFTER });
    await flush();
    expect(html(m)).toMatch(/data-testid="run-outcome" data-tone="warn">No application link found\.</);
    expect(html(m)).toContain("press Apply");
    expect(html(m)).toMatch(new RegExp(`<a[^>]*href="${POSTING}"[^>]*target="_blank"[^>]*>Open the LinkedIn posting</a>`));
    expect(html(m)).not.toContain("run-link-confirm");
    m.unmount();
  });

  it("a failed link run keeps its reason and adds the same way out", async () => {
    runs = [linkRun({ state: "failed", error: "budget" })];
    const m = mount(RunActivityPanel, { csrf: "tok", links: { [LINK_JOB]: { suggested: null, saved: null, posting: POSTING } }, linksAt: READ_AFTER });
    await flush();
    expect(html(m)).toContain("Open the LinkedIn posting");
    m.unmount();
  });

  it("claims no miss while the links were read before the run ended", async () => {
    runs = [linkRun()];
    const m = mount(RunActivityPanel, { csrf: "tok", links: {}, linksAt: T0 + 1_000 });
    await flush();
    expect(html(m)).toContain("Finished. Reading the result.");
    expect(html(m)).not.toContain("No application link found.");
    m.unmount();
  });

  it("re-reads the page once for a link run that had ended at the first read but after the links were read", async () => {
    runs = [linkRun()];
    const m = mount(RunActivityPanel, { csrf: "tok", links: {}, linksAt: T0 + 1_000 });
    await flush();
    expect(router.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    m.unmount();
  });

  it("calls it no miss when the tracker's export withheld a link", async () => {
    runs = [linkRun()];
    const m = mount(RunActivityPanel, { csrf: "tok", links: { [LINK_JOB]: { suggested: null, saved: null, posting: POSTING, withheld: true } }, linksAt: READ_AFTER });
    await flush();
    expect(html(m)).toContain("Finished. A link was withheld; see the job&#x27;s page.");
    expect(html(m)).not.toContain("No application link found.");
    m.unmount();
  });

  it("a job that has a saved link, whoever saved it, shows it and no miss", async () => {
    runs = [linkRun()];
    const m = mount(RunActivityPanel, { csrf: "tok", links: { [LINK_JOB]: { suggested: null, saved: FOUND, posting: POSTING } }, linksAt: READ_AFTER });
    await flush();
    expect(html(m)).toContain("Finished. This job has a saved application link.");
    expect(html(m)).not.toContain("No application link found.");
    expect(html(m)).not.toContain("Open the LinkedIn posting");
    m.unmount();
  });

  it("offers no Open job on that job's own page, and keeps it on any other", async () => {
    runs = [linkRun()];
    page.path = `/jobs/${LINK_JOB}`;
    const here = mount(RunActivityPanel, { csrf: "tok", links: {} });
    await flush();
    expect(html(here)).not.toContain("Open job");
    expect(html(here)).toContain(">Dismiss<");
    here.unmount();
    resetRunStatusStoreForTests();
    page.path = "/queue";
    const away = mount(RunActivityPanel, { csrf: "tok", links: {} });
    await flush();
    expect(html(away)).toContain(">Open job</a>");
    away.unmount();
    page.path = "/";
  });

  it("keeps Open documents on the job's own page, because it jumps to a section; drops a plain open of the page you are on", async () => {
    const job = tailorDone().job as string;
    page.path = `/jobs/${job}`;
    runs = [tailorDone()];
    const docs = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(html(docs)).toContain(">Open documents</a>");
    docs.unmount();
    resetRunStatusStoreForTests();
    runs = [tailorDone({ kind: "check-email" })];
    const mail = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(html(mail)).not.toContain("Open job");
    mail.unmount();
    page.path = "/";
  });

  it("a Confirm the server refuses says why and keeps the button", async () => {
    runs = [linkRun()];
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: false, status: 409, json: async () => ({ ok: false, error: "Claude is running; try again when it ends." }) };
      return { ok: true, json: async () => ({ ok: true, status: runs[0] ?? IDLE_RUN, runs }) };
    });
    const m = mount(RunActivityPanel, { csrf: "tok", links: { [LINK_JOB]: { suggested: FOUND, saved: null, posting: null } } });
    await flush();
    props(m).onConfirmLink(LINK_JOB);
    await flush();
    expect(html(m)).toContain("Claude is running; try again when it ends.");
    expect(html(m)).toContain("run-link-confirm");
    expect(router.refresh).not.toHaveBeenCalled();
    m.unmount();
  });

  it("shows no link block while the link run is going, for another kind of run, or for an address that is not https", async () => {
    const links = { [LINK_JOB]: { suggested: "javascript:alert(1)", saved: null, posting: null } };
    runs = [linkRun()];
    const m = mount(RunActivityPanel, { csrf: "tok", links });
    await flush();
    expect(html(m)).not.toContain('href="javascript:');
    expect(html(m)).not.toContain("run-link-confirm");
    m.unmount();
    resetRunStatusStoreForTests();
    runs = [linkRun({ state: "running", cost_usd: null })];
    const going = mount(RunActivityPanel, { csrf: "tok", links: { [LINK_JOB]: { suggested: FOUND, saved: null, posting: null } } });
    await flush();
    expect(html(going)).not.toContain(FOUND);
    going.unmount();
  });

  it("renders nothing with no run", async () => {
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(html(m)).toBe("");
    expect(htmlAttrs.size).toBe(0);
    m.unmount();
  });

  it("appears when a run starts and lists its steps, and marks the page so its body leaves room", async () => {
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    runs = [tailorRunning({ steps: steps(["wrote resume.md"]) })];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(html(m)).toContain("wrote resume.md");
    expect(html(m)).toContain("Generate documents: Acme");
    expect(htmlAttrs.has("data-run-panel")).toBe(true);
    m.unmount();
    expect(htmlAttrs.has("data-run-panel")).toBe(false);
  });

  it("ticks the elapsed time each second while a run is going", async () => {
    runs = [tailorRunning()];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(html(m)).toContain(">0:25<");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(html(m)).toContain(">0:28<");
    m.unmount();
  });

  it("stays after the run ends, showing outcome, duration and cost, until Dismiss; the panel never closes by itself", async () => {
    runs = [tailorRunning()];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    runs = [tailorDone()];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(html(m)).toContain("$0.36");
    expect(html(m)).toContain("took 3:12");
    await vi.advanceTimersByTimeAsync(10 * 60_000); // ten idle minutes later it is still there
    expect(html(m)).toContain("$0.36");
    props(m).onDismiss(ID("a"));
    expect(html(m)).toBe("");
    expect(htmlAttrs.has("data-run-panel")).toBe(false);
    m.unmount();
  });

  it("a dismissed entry stays hidden across a re-mount, and a new run shows again", async () => {
    runs = [tailorDone()];
    const first = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    props(first).onDismiss(ID("a"));
    first.unmount();
    resetRunStatusStoreForTests();
    const second = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(html(second)).toBe("");
    runs = [tailorRunning({ run_id: ID("b"), entry_id: ID("b") }), tailorDone()];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(html(second)).toContain("Generate documents");
    expect(props(second).entries.map((e) => e.entry_id)).toEqual([ID("b")]);
    second.unmount();
  });

  it("a run that joins a dismissed entry (scoring after a search) shows it again, and a dismissed ended entry is not shown by a running one's id", async () => {
    const search = base({ state: "done", kind: "find-jobs", find_mode: "alerts", job: "2026-11-27-find-aaaa", run_id: ID("1"), entry_id: ID("1"), cost_usd: 1 });
    runs = [search];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    props(m).onDismiss(ID("1"));
    expect(html(m)).toBe("");
    runs = [base({ state: "running", kind: "find-jobs", find_mode: "score", job: "2026-11-27-find-aaaa", run_id: ID("2"), entry_id: ID("1"), started_at: iso(30) }), search];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(html(m)).toContain("Scoring");
    m.unmount();
  });

  it("shows the quiet line when the last event is over 30 s old", async () => {
    runs = [tailorRunning({ last_event_at: iso(-10) })];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(html(m)).toContain("quiet for 35 s, still running");
    m.unmount();
  });

  it("Cancel posts the run_id to /api/run/cancel with the CSRF header", async () => {
    runs = [tailorRunning()];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    props(m).onCancel(ID("a"));
    await flush();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[0]).toBe("/api/run/cancel");
    expect(post?.[1].headers).toMatchObject({ "x-jf-csrf": "tok", "content-type": "application/json" });
    expect(JSON.parse(post?.[1].body as string)).toEqual({ run_id: ID("a") });
    m.unmount();
  });

  it("Dismiss also tells the server, one POST per run of the entry, with the CSRF header, and still hides the entry", async () => {
    const search = base({ state: "done", kind: "find-jobs", find_mode: "alerts", job: "2026-11-27-find-aaaa", run_id: ID("1"), entry_id: ID("1"), cost_usd: 1 });
    const scoring = base({ state: "done", kind: "find-jobs", find_mode: "score", job: "2026-11-27-find-aaaa", run_id: ID("2"), entry_id: ID("1"), cost_usd: 0.5 });
    runs = [scoring, search];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    props(m).onDismiss(ID("1"));
    await flush();
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts.map(([url]) => url)).toEqual(["/api/run/dismiss", "/api/run/dismiss"]);
    expect(posts.map(([, init]) => JSON.parse(init.body as string)).sort((a, b) => a.run_id.localeCompare(b.run_id))).toEqual([{ run_id: ID("1") }, { run_id: ID("2") }]);
    expect(posts[0][1].headers).toMatchObject({ "x-jf-csrf": "tok", "content-type": "application/json" });
    expect(html(m)).toBe("");
    m.unmount();
  });

  it("Dismiss still hides the entry when the server cannot be reached", async () => {
    runs = [tailorDone()];
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") throw new Error("offline");
      return { ok: true, json: async () => ({ ok: true, status: runs[0] ?? IDLE_RUN, runs }) };
    });
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    props(m).onDismiss(ID("a"));
    await flush();
    expect(html(m)).toBe("");
    m.unmount();
  });

  it("a queued entry shows its position and Remove, and Remove posts its run_id", async () => {
    runs = [tailorRunning({ state: "queued", queue_position: 1, started_at: null, last_event_at: null })];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(html(m)).toContain("queued (position 1)");
    expect(html(m)).toContain("Remove");
    props(m).onCancel(ID("a"));
    await flush();
    expect(JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[1].body as string)).toEqual({ run_id: ID("a") });
    m.unmount();
  });

  it("polls every second while a run is running and every ten when idle, and at once on focus and on the run-started event", async () => {
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    const polls = () => fetchMock.mock.calls.filter(([, init]) => init?.method !== "POST").length;
    expect(polls()).toBe(1);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(polls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(polls()).toBe(2);
    listeners.get("focus")?.();
    await flush();
    expect(polls()).toBe(3);
    runs = [tailorRunning()];
    window.dispatchEvent(new Event(RUN_STARTED_EVENT));
    await flush();
    expect(polls()).toBe(4);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(polls()).toBe(7);
    m.unmount();
  });

  it("the step list is aria-live polite, and nothing takes focus when the panel appears", async () => {
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    runs = [tailorRunning({ steps: steps(["wrote resume.md"]) })];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(html(m)).toMatch(/<ol[^>]*aria-live="polite"/);
    expect(pinned.focus).not.toHaveBeenCalled();
    m.unmount();
  });

  it("scrolls the step list to the newest step, unless the reader scrolled up", async () => {
    runs = [tailorRunning({ steps: steps(["a"]) })];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(pinned.scrollTop).toBe(900);
    pinned.scrollTop = 100;
    pinned.dataset.pinned = "false";
    runs = [tailorRunning({ steps: steps(["a", "b"]) })];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pinned.scrollTop).toBe(100);
    pinned.dataset.pinned = "true";
    runs = [tailorRunning({ steps: steps(["a", "b", "c"]) })];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pinned.scrollTop).toBe(900);
    m.unmount();
  });

  it("still renders, and Dismiss still works, when localStorage throws", async () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
    runs = [tailorDone()];
    const m = mount(RunActivityPanel, { csrf: "tok" });
    await flush();
    expect(html(m)).toContain("$0.36");
    expect(() => props(m).onDismiss(ID("a"))).not.toThrow();
    expect(html(m)).toBe("");
    m.unmount();
  });
});
