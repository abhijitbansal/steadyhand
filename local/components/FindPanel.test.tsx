import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FindView, type FindViewProps } from "@local/components/FindPanel";
import { FIND_ALERTS_LOOKUP, FIND_CONFIRM, FIND_WEB_WARNING } from "@local/lib/documents-copy";
import { beginFind, findConfirmText, linkBody, scoreBody } from "@local/lib/find-client";
import type { RunStatus } from "@local/lib/runner";

const noop = () => undefined;
const IDLE: RunStatus = { state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null, steps: [], steps_dropped: 0, last_event_at: null, run_id: null, entry_id: null, target: null };
const YES = { available: true, reason: null, hint: null };
const MODES = { alerts: YES, boards: YES, free: YES };
const base: FindViewProps = { run: IDLE, modes: MODES, busy: false, error: null, text: "", onText: noop, onStart: noop, onCancel: noop };
const render = (over: Partial<FindViewProps> = {}) => renderToStaticMarkup(<FindView {...base} {...over} />);
const running = (over: Partial<RunStatus> = {}): RunStatus => ({ ...IDLE, state: "running", kind: "find-jobs", job: "2026-10-26-find-0a1b2c3d", started_at: "2026-10-26T10:00:00.000Z", ...over });
const finished = (find: Partial<NonNullable<RunStatus["find"]>> = {}, over: Partial<RunStatus> = {}): RunStatus =>
  ({ ...IDLE, state: "done", kind: "find-jobs", job: "2026-10-26-find-0a1b2c3d", outcome: "ok", cost_usd: 0.42, find: { candidates: 3, skipped: 2, gmail_unavailable: false, notes: [], ...find }, ...over });

describe("FindPanel", () => {
  it("offers the three searches by the names the owner knows, the web one with a text box of 500 characters", () => {
    const html = render({ text: "VP engineering, fintech" });
    expect(html).toContain(">Check job alert emails<");
    expect(html).toContain(">Search company job boards<");
    expect(html).toContain(">Search the web for…<");
    expect(html).toMatch(/<input[^>]*maxLength="500"/);
    expect(html).toContain('value="VP engineering, fintech"');
    expect(html).not.toMatch(/data-testid="find-(alerts|boards|free)"[^>]*disabled/);
  });

  it("the web search waits for a request text", () => {
    expect(render({ text: "" })).toMatch(/data-testid="find-free"[^>]*disabled/);
    expect(render({ text: "   " })).toMatch(/data-testid="find-free"[^>]*disabled/);
    expect(render({ text: "x" })).not.toMatch(/data-testid="find-free"[^>]*disabled/);
  });

  it("confirms before starting and shows the web warning only for the web search", async () => {
    expect(FIND_CONFIRM).toBe("Runs Claude to look for postings. It adds nothing to your tracker: you choose Add or Ignore for each result. Uses your Claude usage. Results are scored when the search ends, which uses your Claude usage too and holds saves until it finishes.");
    expect(FIND_WEB_WARNING).toBe("It may search and open web pages.");
    expect(FIND_ALERTS_LOOKUP).toBe("After the search, a link lookup may open web pages to find each LinkedIn result's own application page, and it uses your Claude usage too. From the Chrome panel, one search can take up to 3 of the day's runs: the search, its scoring and the lookup.");
    expect(findConfirmText("alerts")).toBe(`${FIND_CONFIRM} ${FIND_ALERTS_LOOKUP}`);
    expect(findConfirmText("boards")).toBe(FIND_CONFIRM);
    expect(findConfirmText("free")).toBe(`${FIND_CONFIRM} ${FIND_WEB_WARNING}`);
    const post = vi.fn(async () => ({ status: 202, body: { status: { state: "running" } } }));
    for (const mode of ["alerts", "boards", "free"] as const) {
      const confirm = vi.fn(() => true);
      const out = await beginFind({ mode, text: "CTO roles", csrf: "tok", confirm, post });
      expect(out).toMatchObject({ started: true });
      expect(confirm).toHaveBeenCalledTimes(1);
      const asked = confirm.mock.calls[0] as unknown as [string];
      expect(asked[0].includes(FIND_WEB_WARNING)).toBe(mode === "free");
    }
  });

  it("starts nothing when the confirm is declined, and sends only the mode (and the text for the web search)", async () => {
    const post = vi.fn(async () => ({ status: 202, body: { status: { state: "running" } } }));
    expect(await beginFind({ mode: "boards", text: "ignored text", csrf: "tok", confirm: () => false, post })).toEqual({ started: false, error: null });
    expect(post).not.toHaveBeenCalled();
    await beginFind({ mode: "boards", text: "ignored text", csrf: "tok", confirm: () => true, post });
    await beginFind({ mode: "alerts", text: "", csrf: "tok", confirm: () => true, post });
    await beginFind({ mode: "free", text: "  CTO roles  ", csrf: "tok", confirm: () => true, post });
    expect(post.mock.calls).toEqual([
      ["/api/run", "tok", { kind: "find-jobs", mode: "boards" }],
      ["/api/run", "tok", { kind: "find-jobs", mode: "alerts" }],
      ["/api/run", "tok", { kind: "find-jobs", mode: "free", text: "CTO roles" }],
    ]);
  });

  it("a web search without text asks for it before any confirm or request", async () => {
    const confirm = vi.fn(() => true);
    const post = vi.fn();
    expect(await beginFind({ mode: "free", text: "  ", csrf: "tok", confirm, post })).toEqual({ started: false, error: "Say what to search for first." });
    expect(confirm).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("shows the route's own refusal text, and a fixed one when the request cannot be made", async () => {
    const refused = await beginFind({ mode: "boards", text: "", csrf: "t", confirm: () => true, post: async () => ({ status: 409, body: { ok: false, error: "Claude is working on a job search; wait or cancel." } }) });
    expect(refused).toEqual({ started: false, error: "Claude is working on a job search; wait or cancel." });
    const down = await beginFind({ mode: "boards", text: "", csrf: "t", confirm: () => true, post: async () => { throw new Error("network 250000"); } });
    expect(down).toEqual({ started: false, error: "That did not go through." });
  });

  it("the Score and Find application link bodies name the target run and the job", () => {
    expect(scoreBody("2026-10-26-find-0a1b2c3d")).toEqual({ kind: "find-jobs", mode: "score", target: "2026-10-26-find-0a1b2c3d" });
    expect(linkBody("2026-10-21-acme-vp")).toEqual({ kind: "find-jobs", mode: "link", job: "2026-10-21-acme-vp" });
  });

  it("explains an unavailable mode and disables only that button", () => {
    const html = render({ text: "x", modes: { ...MODES, alerts: { available: false, reason: "This workspace has no profile/search-criteria.public.md.", hint: null } } });
    expect(html).toMatch(/data-testid="find-alerts"[^>]*disabled/);
    expect(html).not.toMatch(/data-testid="find-boards"[^>]*disabled/);
    expect(html).toContain("search-criteria.public.md");
  });

  it("says a shared reason once, naming every search it holds back", () => {
    const no = { available: false, reason: "Claude only runs when the workspace and the repository are the same folder.", hint: null };
    const html = render({ text: "x", modes: { alerts: no, boards: no, free: no } });
    expect(html.match(/same folder/g)).toHaveLength(1);
    expect(html).toContain("Check job alert emails, Search company job boards, Search the web for…: Claude only runs");
  });

  it("while a search runs: progress text, Cancel, and every search button disabled", () => {
    const html = render({ run: running(), text: "x" });
    expect(html).toContain("Claude is searching");
    expect(html).toContain('data-testid="find-cancel"');
    for (const mode of ["alerts", "boards", "free"]) expect(html).toMatch(new RegExp(`data-testid="find-${mode}"[^>]*disabled`));
  });

  it("while another kind of run is active: busy text, no Cancel, buttons disabled", () => {
    const html = render({ run: running({ kind: "tailor", job: "2026-10-21-acme-vp" }), text: "x" });
    expect(html).toContain("Claude is busy");
    expect(html).not.toContain("find-cancel");
    expect(html).toMatch(/data-testid="find-boards"[^>]*disabled/);
  });

  it("a finished search says how many results it stored and skipped, and what it cost", () => {
    const html = render({ run: finished({ candidates: 1, skipped: 2 }) });
    expect(html).toContain("1 new result");
    expect(html).toContain("2 skipped");
    expect(html).toContain("$0.42");
    expect(render({ run: finished({ candidates: 3 }) })).toContain("3 new results");
  });

  it("a finished search shows the cleaned notes and the Gmail note, and a failed one its fixed words", () => {
    expect(render({ run: finished({ notes: ["Skipped one page."] }) })).toContain("Skipped one page.");
    expect(render({ run: finished({ gmail_unavailable: true }) })).toContain("could not reach Gmail");
    const failed = render({ run: { ...IDLE, state: "failed", kind: "find-jobs", job: "2026-10-26-find-0a1b2c3d", error: "timeout" } });
    expect(failed).toContain("took longer than 20 minutes");
    expect(render({ run: { ...IDLE, state: "cancelled", kind: "find-jobs", job: "2026-10-26-find-0a1b2c3d" } })).toContain("Cancelled");
  });

  it("a links run reads as a link lookup, not as a search: its progress and its structured count", () => {
    const html = render({ run: running({ find_mode: "links" }), text: "x" });
    expect(html).toContain("Looking up company links");
    expect(html).not.toContain("Claude is searching");
    const done = render({ run: finished({ candidates: 4, skipped: 0, notes: ["model words"] }, { find_mode: "links" }) });
    expect(done).toContain("Company links: 4 suggested");
    expect(done).toContain("$0.42");
    expect(done).not.toContain("new result");
    expect(done).not.toContain("skipped");
    expect(done).not.toContain("model words"); // a links run reads web pages: its notes are model text and are not shown
    expect(render({ run: finished({ candidates: 0 }, { find_mode: "links" }) })).toContain("Company links: 0 suggested");
    expect(render({ run: { ...IDLE, state: "done", kind: "find-jobs", find_mode: "links", job: "2026-10-26-find-0a1b2c3d", outcome: "ok" } })).toContain("Company links: lookup finished");
  });

  it("another kind's finished run is not this section's result", () => {
    const html = render({ run: { ...IDLE, state: "done", kind: "tailor", job: "2026-10-21-acme-vp", outcome: "ok", files: ["resume.md"] } });
    expect(html).not.toContain("new result");
    expect(html).not.toContain("Cancelled");
  });

  it("shows a start error as an alert", () => {
    expect(render({ error: "Claude is busy." })).toMatch(/role="alert"[^>]*>Claude is busy\./);
  });
});
