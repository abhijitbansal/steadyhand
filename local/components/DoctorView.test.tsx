import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DoctorPanelView, startDoctor, type DoctorPanelProps } from "@local/components/DoctorView";
import { whenText } from "@local/components/doctor-display";
import type { DoctorCheck } from "@local/lib/doctor";
import { DOCTOR_CONFIRM, DOCTOR_ERROR_TEXT, DOCTOR_GMAIL_UNAVAILABLE, ERROR_TEXT } from "@local/lib/documents-copy";
import type { Post } from "@local/lib/find-client";
import type { RunStatus } from "@local/lib/runner";

const AT = "2026-10-26T14:03:09.000Z";
const check = (over: Partial<DoctorCheck>): DoctorCheck => ({ id: "x", label: "X", status: "ok", detail: "fine", usedFor: "something", hint: null, checkedAt: AT, ...over });
const CHECKS: DoctorCheck[] = [
  check({ id: "uv", label: "uv", detail: "0.9.1", usedFor: "every jf command" }),
  check({ id: "git-branch", label: "Branch", status: "warning", detail: "on main", usedFor: "Commit and push", hint: "Switch to a session branch." }),
  check({ id: "gh-auth", label: "GitHub login", status: "failing", detail: "not logged in", usedFor: "pull request status", hint: "Run `gh auth login`." }),
  check({ id: "extension", label: "Chrome extension", status: "not-checked", detail: "never seen", usedFor: "the apply panel", hint: "Pair the extension again." }),
];
const IDLE: RunStatus = { state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null, steps: [], steps_dropped: 0, last_event_at: null, run_id: null, entry_id: null, target: null };
const YES = { available: true, reason: null, hint: null };
const noop = () => undefined;
const base: DoctorPanelProps = { checks: CHECKS, billed: null, run: IDLE, availability: YES, busy: false, refreshing: false, error: null, onRefresh: noop, onRun: noop, onCancel: noop };
const render = (over: Partial<DoctorPanelProps> = {}) => renderToStaticMarkup(<DoctorPanelView {...base} {...over} />);
const running = (over: Partial<RunStatus> = {}): RunStatus => ({ ...IDLE, state: "running", kind: "doctor", job: "doctor-0a1b2c3d", started_at: AT, ...over });

describe("DoctorView", () => {
  it("renders every check with its status and hint", () => {
    const html = render();
    for (const word of ["uv", "Branch", "GitHub login", "Chrome extension", "0.9.1", "on main", "not logged in", "never seen", "every jf command", "Commit and push"]) expect(html).toContain(word);
    for (const word of [">OK<", ">Warning<", ">Failing<", ">Not checked<"]) expect(html).toContain(word);
    expect(html).toContain("Switch to a session branch.");
    expect(html).toContain("Run <code>gh auth login</code>.");
    expect(html).toContain("Pair the extension again.");
    for (const column of ["Check", "Status", "Detail", "Used for", "What to do", "Checked"]) expect(html).toContain(`>${column}<`);
    expect(html).toContain("2026-10-26 14:03 UTC");
    expect(html).toMatch(/data-testid="doctor-row-gh-auth"[^>]*data-status="failing"/);
    expect(html.match(/data-label="What to do"/g)).toHaveLength(CHECKS.length);
    // an ok check has no hint to show
    expect(html).toMatch(/data-testid="doctor-row-uv"[\s\S]*?<td data-label="What to do"><\/td>/);
  });

  it("has a Refresh button, disabled while it works", () => {
    expect(render()).toContain(">Check again<");
    expect(render()).not.toMatch(/data-testid="doctor-refresh"[^>]*disabled/);
    expect(render({ refreshing: true })).toMatch(/data-testid="doctor-refresh"[^>]*disabled/);
  });

  it("the billed button is disabled with the runner's reason when the runner is unavailable", () => {
    const html = render({ availability: { available: false, reason: "Claude will not edit the tracker on main.", hint: "Switch to a session branch first." } });
    expect(html).toMatch(/data-testid="doctor-run"[^>]*disabled/);
    expect(html).toContain("Claude will not edit the tracker on main. Switch to a session branch first.");
    expect(render()).not.toMatch(/data-testid="doctor-run"[^>]*disabled/);
    expect(render({ busy: true })).toMatch(/data-testid="doctor-run"[^>]*disabled/);
    expect(render()).toContain(">Check Gmail and Claude<");
    expect(render()).toContain(DOCTOR_CONFIRM);
  });

  it("the billed button confirms first, with the fixed text, and starts a doctor run only after yes", async () => {
    expect(DOCTOR_CONFIRM).toBe("Runs a short Claude check: it signs in and makes one harmless Gmail search. It keeps no message content. Uses your Claude usage.");
    const post = vi.fn<Post>(async () => ({ status: 202, body: { status: { state: "running", kind: "doctor" } } }));
    expect(await startDoctor(post, "tok", () => false)).toEqual({ started: false, error: null });
    expect(post).not.toHaveBeenCalled();
    const confirm = vi.fn((_message: string) => true);
    const out = await startDoctor(post, "tok", confirm);
    expect(confirm).toHaveBeenCalledWith(DOCTOR_CONFIRM);
    expect(post).toHaveBeenCalledWith("/api/run", "tok", { kind: "doctor" });
    expect(out).toMatchObject({ started: true });
  });

  it("does not trust a 202 whose body is not a Doctor run status", async () => {
    for (const status of [undefined, "running", 7, {}, { state: "weird", kind: "doctor" }, { state: "running", kind: "tailor" }]) {
      const out = await startDoctor(async () => ({ status: 202, body: { status } }), "t", () => true);
      expect(out).toEqual({ started: false, error: "That did not go through." });
    }
  });

  it("shows the route's refusal, and a fixed text when the request cannot be made", async () => {
    const refused = await startDoctor(async () => ({ status: 409, body: { ok: false, error: "Claude is busy." } }), "t", () => true);
    expect(refused).toEqual({ started: false, error: "Claude is busy." });
    const down = await startDoctor(async () => { throw new Error("net /Users/x 250000"); }, "t", () => true);
    expect(down).toEqual({ started: false, error: "That did not go through." });
  });

  it("shows the time and result of the last billed check, or says there is none", () => {
    expect(render()).toContain("No billed check has run yet.");
    const ok = render({ billed: { at: AT, claude: true, gmail: "ok" } });
    expect(ok).toContain("Last checked 2026-10-26 14:03 UTC");
    expect(ok).toContain("Claude signed in");
    expect(ok).toContain("Gmail answered");
    const down = render({ billed: { at: AT, claude: true, gmail: "unavailable" } });
    expect(down).toContain("Unavailable: the Gmail connector did not answer, or a headless run could not reach it (see the manual checklist).");
    expect(down).toContain(DOCTOR_GMAIL_UNAVAILABLE);
    expect(down).not.toContain("not connected or not signed in"); // the check cannot tell a missing connector from a headless run that could not use it
    expect(down).not.toContain("Gmail answered");
  });

  it("the explainer's text for the billed check says the same thing as the page", () => {
    const explainers = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "..", "content", "explainers.json"), "utf8")) as { doctor: { actions: Array<{ name: string; does: string }> } };
    const action = explainers.doctor.actions.find((entry) => entry.name === "Check Gmail and Claude");
    expect(action?.does).toContain(DOCTOR_GMAIL_UNAVAILABLE);
  });

  it("shows the run line and a Cancel while a doctor run works, and the busy words when another run does", () => {
    const html = render({ run: running() });
    expect(html).toContain("Claude is checking");
    expect(html).toContain('data-testid="doctor-cancel"');
    expect(html).not.toContain('data-testid="doctor-run"'); // the Cancel line takes its place
    const other = render({ run: running({ kind: "tailor", job: "2026-10-21-acme-vp" }) });
    expect(other).toMatch(/data-testid="doctor-run"[^>]*disabled/);
    expect(other).toContain('data-testid="doctor-busy"');
    expect(other).not.toContain('data-testid="doctor-cancel"');
  });

  it("says why a finished doctor run failed in the fixed words, never the run's own text", () => {
    const html = render({ run: { ...IDLE, state: "failed", kind: "doctor", error: "no-result", cost_usd: 0.04 } });
    expect(html).toContain('data-testid="doctor-result"');
    expect(html).toContain("Claude answered, but not with the one line the check expects; nothing was saved.");
    expect(html).not.toContain("did not report a result");
    expect(html).not.toContain("check Gmail before you trust it"); // that is the Check email wording
    expect(html).toContain("Cost $0.04.");
    expect(render({ run: { ...IDLE, state: "failed", kind: "tailor", error: "budget" } })).not.toContain('data-testid="doctor-result"');
  });

  it("each error word has copy that is true of a health check: nothing about drafts, publishing or Gmail files", () => {
    const failed = (error: string) => render({ run: { ...IDLE, state: "failed", kind: "doctor", error: error as RunStatus["error"] } });
    expect(failed("no-result")).toContain("Claude answered, but not with the one line the check expects; nothing was saved.");
    expect(failed("claude-error")).toContain("Claude stopped with an error before the check finished. Nothing was saved.");
    expect(failed("claude-error")).not.toContain("published");
    expect(failed("timeout")).toContain("Claude took longer than 3 minutes and was stopped.");
    expect(failed("timeout")).not.toContain("20 minutes"); // the Doctor's own limit, not the other runs'
    expect(failed("budget")).toContain("Claude reached its spending cap for this run and stopped.");
    expect(failed("could-not-start")).toContain("Claude could not be started.");
    expect(failed("reported-failure")).toContain("The check did not finish."); // a tailor word: never the draft text on this page
    expect(failed("reported-failure")).not.toContain("draft");
    expect(render({ run: { ...IDLE, state: "failed", kind: "doctor", error: null } })).toContain("The check did not finish.");
    // the words the other kinds share are untouched
    expect(ERROR_TEXT["no-result"]).toContain("check Gmail before you trust it");
    expect(ERROR_TEXT["claude-error"]).toContain("Nothing was published.");
    expect(Object.keys(DOCTOR_ERROR_TEXT).sort()).toEqual(["budget", "claude-error", "could-not-start", "no-result", "timeout"]);
  });

  it("mentions the daily check in one quiet line, as something that may run, with the way to turn it off", () => {
    expect(render()).toContain("A short Claude check may also run once a day while the manager is on a branch other than main; JF_DOCTOR_SCHEDULE=0 turns it off.");
    expect(render()).not.toContain("also runs once a day");
  });

  it("a page error shows fixed words in place of the table", () => {
    const html = render({ checks: [], error: "The checks could not run." });
    expect(html).toContain("The checks could not run.");
    expect(html).not.toContain("<table");
  });

  it("formats a time as UTC minutes and ignores anything that is not a time", () => {
    expect(whenText(AT)).toBe("2026-10-26 14:03 UTC");
    expect(whenText("not a time")).toBe("unknown time");
  });
});
