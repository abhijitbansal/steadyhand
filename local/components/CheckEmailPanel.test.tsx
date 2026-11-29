import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CheckEmailView, type CheckEmailViewProps } from "@local/components/CheckEmailPanel";
import { DocumentsView, type DocumentsViewProps } from "@local/components/DocumentsPanel";
import { CHECK_EMAIL_CONFIRM } from "@local/lib/documents-copy";
import type { RunStatus } from "@local/lib/runner";
import type { CheckEmailSummary } from "@local/lib/runner-email";

const JOB = "2026-10-21-acme-vp";
const OTHER = "2026-10-22-globex-cto";
const noop = () => undefined;
const IDLE: RunStatus = { state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null, steps: [], steps_dropped: 0, last_event_at: null, run_id: null, entry_id: null, target: null };
const SUMMARY: CheckEmailSummary = { messages_filed: 2, contacts_added: 1, contacts_changed: 0, needs_review: false, status_change: null, drafts: 0, gmail_unavailable: false, needs_attention: [], notes: 0, block: "ok" };
const finished = (over: Partial<RunStatus> = {}, summary: Partial<CheckEmailSummary> = {}): RunStatus =>
  ({ ...IDLE, state: "done", kind: "check-email", job: JOB, outcome: "ok", cost_usd: 0.31, check_email: { ...SUMMARY, ...summary }, ...over });

const base: CheckEmailViewProps = {
  jobId: JOB, company: "Acme", run: IDLE, availability: { available: true, reason: null, hint: null }, busy: false, error: null, onRun: noop, onCancel: noop,
};
const render = (over: Partial<CheckEmailViewProps> = {}) => renderToStaticMarkup(<CheckEmailView {...base} {...over} />);

describe("Check email", () => {
  it("offers the button on an idle runner, with the help line and no result", () => {
    const html = render();
    expect(html).toContain("Check email");
    expect(html).toMatch(/data-testid="check-email-run"/);
    expect(html).not.toMatch(/data-testid="check-email-run"[^>]*disabled/);
    expect(html).not.toContain("check-email-result");
  });

  it("exports the exact confirmation text", () => {
    expect(CHECK_EMAIL_CONFIRM).toBe("Claude reads your Gmail for messages about this company and files them here. It never sends anything. Uses your Claude usage.");
    expect(render()).toContain("never sends anything");
  });

  it("explains an unavailable runner with the command to run by hand, and disables the button", () => {
    const html = render({ availability: { available: false, reason: "Claude Code (`claude`) was not found on this machine.", hint: `Or run it by hand in a Claude Code session in this repository: /jf-check-email-job ${JOB}` } });
    expect(html).toContain("was not found");
    expect(html).toContain(`/jf-check-email-job ${JOB}`);
    expect(html).toMatch(/data-testid="check-email-run"[^>]*disabled/);
  });

  it("while Claude checks this job: progress text and Cancel, no button", () => {
    const html = render({ run: { ...IDLE, state: "running", kind: "check-email", job: JOB, started_at: "2026-10-25T10:00:00.000Z" } });
    expect(html).toContain("Claude is checking your Gmail");
    expect(html).toContain("Acme");
    expect(html).toContain("data-testid=\"check-email-cancel\"");
    expect(html).not.toContain("data-testid=\"check-email-run\"");
  });

  it("while a document draft runs on this job: says Claude is busy, disables the button and shows no progress or Cancel", () => {
    const html = render({ run: { ...IDLE, state: "running", kind: "tailor", job: JOB } });
    expect(html).toContain("Claude is busy");
    expect(html).not.toContain("Claude is checking");
    expect(html).not.toContain("check-email-cancel");
    expect(html).toMatch(/data-testid="check-email-run"[^>]*disabled/);
  });

  it("while Claude works on another job: busy, nothing of that job, button disabled", () => {
    const html = render({ run: { ...IDLE, state: "running", kind: "check-email", job: OTHER } });
    expect(html).toContain("Claude is busy");
    expect(html).not.toContain(OTHER);
    expect(html).toMatch(/data-testid="check-email-run"[^>]*disabled/);
  });

  it("a finished run of another job or of the other kind shows none of its result", () => {
    for (const run of [finished({ job: OTHER }), finished({ kind: "tailor" }), { ...finished({ job: OTHER }), state: "failed" as const, error: "budget" as const }]) {
      const html = render({ run });
      expect(html).not.toContain("check-email-result");
      expect(html).not.toContain("$0.31");
      expect(html).not.toContain("spending cap");
    }
  });

  it("a good run: the counts from the tracker, the cost, and the commit hint", () => {
    const html = render({ run: finished() });
    expect(html).toContain("2 messages filed");
    expect(html).toContain("1 contact added");
    expect(html).toContain("$0.31");
    expect(html).toContain("Nothing is committed");
    expect(html).toContain(`git add tracker/jobs/${JOB} tracker/contacts`);
  });

  it("uses the singular and the zero forms", () => {
    expect(render({ run: finished({}, { messages_filed: 1, contacts_added: 0 }) })).toContain("1 message filed");
    const none = render({ run: finished({}, { messages_filed: 0, contacts_added: 0 }) });
    expect(none).toContain("No new messages");
    expect(none).not.toContain("contact");
    expect(none).not.toContain("git add"); // nothing changed, so there is nothing to commit
  });

  it("shows a status change as the transition only, with the thread named only by the tracker's own words", () => {
    const html = render({ run: finished({}, { status_change: { from: "applied", to: "screen", thread: "18f2a3b4c5d6e7f0" } }) });
    expect(html).toContain("applied");
    expect(html).toContain("screen");
    expect(html).toMatch(/applied[^<]*(→|to)[^<]*screen/);
    expect(html).not.toContain("18f2a3b4c5d6e7f0");
  });

  it("says the draft count is the manager's own (the hook's), not Claude's, where to look, and never claims to have read Gmail back", () => {
    const html = render({ run: finished({}, { drafts: 2 }) });
    expect(html).toContain("The manager counted 2 drafts");
    expect(html).toContain("Gmail Drafts");
    expect(html).toContain("Claude&#x27;s own report is not used");
    expect(html).toContain("Gmail was not read back");
    expect(render({ run: finished({}, { drafts: 0 }) })).not.toContain("draft");
  });

  it("says so when the manager could not count the drafts, instead of showing none", () => {
    const html = render({ run: finished({}, { drafts: null }) });
    expect(html).toContain("could not count the drafts");
    expect(html).toContain("Gmail Drafts");
  });

  it("Gmail unavailable is stated plainly, not as a failure of the app", () => {
    const html = render({ run: finished({}, { gmail_unavailable: true, messages_filed: 0, contacts_added: 0 }) });
    expect(html).toContain("could not reach Gmail");
    expect(html).toContain("connector");
    expect(html).toContain("Nothing was filed");
    expect(html).not.toContain("No new messages");
  });

  it("Gmail unavailable with a changed tracker is a contradiction: the tracker's facts are shown and the Gmail-down line is not", () => {
    const html = render({ run: finished({}, { gmail_unavailable: true, messages_filed: 2, contacts_added: 1, status_change: { from: "applied", to: "screen", thread: null } }) });
    expect(html).toContain('data-testid="check-email-contradiction"');
    expect(html).toContain("Contradiction: Claude reported that Gmail was unavailable, but the tracker changed");
    expect(html).toContain("2 messages filed");
    expect(html).toContain("1 contact added");
    expect(html).toContain("applied");
    expect(html).toContain("screen");
    expect(html).not.toContain("could not reach Gmail");
    expect(html).not.toContain("Nothing was filed");
  });

  it.each([
    ["a filed message", { messages_filed: 1, contacts_added: 0 }],
    ["an added contact", { messages_filed: 0, contacts_added: 1 }],
    ["a changed contact", { messages_filed: 0, contacts_added: 0, contacts_changed: 1, needs_review: true }],
    ["a status change", { messages_filed: 0, contacts_added: 0, status_change: { from: "applied", to: "screen", thread: null } }],
  ] as const)("Gmail unavailable plus %s is a contradiction", (_name, over) => {
    expect(render({ run: finished({}, { gmail_unavailable: true, ...over }) })).toContain("check-email-contradiction");
  });

  it.each([
    ["a draft the hook let through", { drafts: 1 }],
    ["a thing the run suggested for the owner", { needs_attention: ["offer"] as CheckEmailSummary["needs_attention"] }],
  ] as const)("Gmail unavailable plus %s and no tracker change is still a contradiction, with the facts shown and not 'nothing was read'", (_name, over) => {
    const html = render({ run: finished({}, { gmail_unavailable: true, messages_filed: 0, contacts_added: 0, ...over }) });
    expect(html).toContain("check-email-contradiction");
    expect(html).not.toContain("nothing was read");
    expect(html).not.toContain("Nothing was filed");
    if ("drafts" in over) expect(html).toContain("1 draft");
    else expect(html).toContain("check-email-attention");
  });

  it("Gmail unavailable with no drafts and nothing to report is believed", () => {
    const html = render({ run: finished({}, { gmail_unavailable: true, messages_filed: 0, contacts_added: 0, drafts: 0, needs_attention: [] }) });
    expect(html).not.toContain("check-email-contradiction");
    expect(html).toContain("nothing was read");
  });

  it("Gmail unavailable with an unchanged tracker is believed, whatever the cost line says", () => {
    const html = render({ run: finished({}, { gmail_unavailable: true, messages_filed: 0, contacts_added: 0 }) });
    expect(html).not.toContain("check-email-contradiction");
    expect(html).toContain("Nothing was filed");
  });

  it("a result that suggests accepted or declined tells the owner to change the status by hand", () => {
    const html = render({ run: finished({}, { needs_attention: ["accepted", "declined", "withdrawn"] }) });
    expect(html).toContain("accepted");
    expect(html).toContain("declined");
    expect(html).toContain("withdrawn");
    expect(html).toMatch(/change the status yourself/i);
    expect(render({ run: finished() })).not.toMatch(/change the status yourself/i);
  });

  it("an offer or a rejection is reported with the exact set-status line for the owner, and why Claude did not apply it", () => {
    const html = render({ run: finished({}, { needs_attention: ["offer", "rejected"] }) });
    expect(html).toContain("an offer, a rejection");
    expect(html).toContain("a forged email");
    expect(html).toContain(`uv run jf set-status ${JOB} offer`);
    expect(html).toContain(`uv run jf set-status ${JOB} rejected`);
    expect(render({ run: finished({}, { needs_attention: ["applied", "other"] }) })).not.toContain("jf set-status");
  });

  it("a status change shows how to undo it before committing", () => {
    const html = render({ run: finished({}, { status_change: { from: "applied", to: "screen", thread: null } }) });
    expect(html).toContain(`git restore tracker/jobs/${JOB}/job.md`);
    expect(render({ run: finished() })).not.toContain("git restore");
  });

  it("a changed existing contact needs the owner's review and says how to undo it", () => {
    const html = render({ run: finished({}, { contacts_changed: 1, needs_review: true }) });
    expect(html).toContain('data-testid="check-email-review"');
    expect(html).toContain("Needs your review");
    expect(html).toContain("1 existing contact was changed");
    expect(html).toContain("git restore tracker/contacts");
    expect(render({ run: finished({}, { contacts_changed: 2, needs_review: true }) })).toContain("2 existing contacts were changed");
    expect(render({ run: finished() })).not.toContain("Needs your review");
    expect(render({ run: finished() })).toContain("1 contact added");
  });

  it("a changed contact alone also offers the commit hint (it is a change)", () => {
    const html = render({ run: finished({}, { messages_filed: 0, contacts_added: 0, contacts_changed: 1, needs_review: true }) });
    expect(html).toContain("git add");
  });

  it("a report above the run's limits is shown with the tracker's counts and a note that Claude's numbers are not trusted, not as a failure", () => {
    const html = render({ run: finished({}, { block: "over-cap", drafts: 4 }) });
    expect(html).toContain('data-testid="check-email-over-cap"');
    expect(html).toContain("not trusted");
    expect(html).toContain("2 messages filed");
    expect(html).not.toContain("did not report");
    expect(render({ run: finished() })).not.toContain("not trusted");
  });

  it("a failed run says why in plain words and shows the counts the tracker holds, never Claude's last lines (they may quote an email)", () => {
    const html = render({ run: finished({ state: "failed", outcome: "failed", error: "no-result", tail: ["Looked at 3 threads."] }, { block: "missing", messages_filed: 1 }) });
    expect(html).toContain("did not report");
    expect(html).toContain("1 message filed");
    expect(html).not.toContain("Looked at 3 threads.");
    expect(html).toContain("run log");
    const budget = render({ run: finished({ state: "failed", error: "budget", outcome: null }, { block: "missing", messages_filed: 0, contacts_added: 0 }) });
    expect(budget).toContain("spending cap");
  });

  it("a cancelled run is reported as cancelled", () => {
    expect(render({ run: finished({ state: "cancelled", outcome: null }, { block: "missing", messages_filed: 0, contacts_added: 0 }) })).toContain("Cancelled");
  });

  it("a cancelled run still shows what the tracker holds: the counts, the review alert and the status change with its undo", () => {
    const html = render({
      run: finished({ state: "cancelled", outcome: null }, {
        block: "missing", messages_filed: 2, contacts_added: 1, contacts_changed: 1, needs_review: true, drafts: 1, status_change: { from: "applied", to: "screen", thread: null },
      }),
    });
    expect(html).toContain("Cancelled");
    expect(html).toContain("2 messages filed");
    expect(html).toContain("1 contact added");
    expect(html).toContain('data-testid="check-email-review"');
    expect(html).toContain('data-testid="check-email-status"');
    expect(html).toContain(`git restore tracker/jobs/${JOB}/job.md`);
    expect(html).toContain("The manager counted 1 draft");
    expect(html).toContain('role="alert"');
  });

  it("a cancelled run before anything started shows only the cancellation", () => {
    const html = render({ run: { ...IDLE, state: "cancelled", kind: "check-email", job: JOB } });
    expect(html).toContain("Cancelled");
    expect(html).not.toContain("messages filed");
  });

  it("every undo says that it also discards the owner's own edits to that file and that the index needs `uv run jf index` afterwards", () => {
    const status = render({ run: finished({}, { status_change: { from: "applied", to: "screen", thread: null } }) });
    const contacts = render({ run: finished({}, { contacts_changed: 1, needs_review: true }) });
    for (const html of [status, contacts]) {
      expect(html).toContain("throws away any edit of your own");
      expect(html).toContain("tracker/INDEX.md out of date");
      expect(html).toContain("uv run jf index");
    }
    expect(status).toMatch(/git restore tracker\/jobs\/[^<]*job\.md<\/code> then <code>uv run jf index/);
    expect(contacts).toMatch(/git restore tracker\/contacts<\/code> then <code>uv run jf index/);
  });

  it("a start error from the route is shown", () => {
    expect(render({ error: "Claude is working on another job; wait or cancel." })).toContain("wait or cancel");
  });

  it("never renders notes, subjects or addresses: the summary has no field that could hold them", () => {
    const summary = finished({}, { notes: 3 }).check_email!;
    expect(Object.keys(summary).sort()).toEqual(["block", "contacts_added", "contacts_changed", "drafts", "gmail_unavailable", "messages_filed", "needs_attention", "needs_review", "notes", "status_change"]);
    expect(render({ run: finished({}, { notes: 3 }) })).not.toContain("note");
  });
});

describe("the Documents section does not mistake a check-email run for a draft", () => {
  const docs: DocumentsViewProps = {
    jobId: JOB, company: "Acme", status: "pursue", run: IDLE, availability: { available: true, reason: null, hint: null }, draftReady: false, draftFiles: [], hasLink: false, linkLive: null,
    branch: "jobs/2026-10-25-local", actionBusy: false, actionOutcome: null, onGenerate: noop, onCancel: noop, onApprove: noop, onCheckAgain: noop,
  };

  it("a check-email run on this job shows no drafting text and no Cancel here, and keeps Generate disabled", () => {
    const html = renderToStaticMarkup(<DocumentsView {...docs} run={{ ...IDLE, state: "running", kind: "check-email", job: JOB }} draftReady />);
    expect(html).not.toContain("Claude is drafting");
    expect(html).not.toContain("docs-cancel");
    expect(html).toContain("Claude is busy");
    expect(html).toMatch(/data-testid="docs-generate"[^>]*disabled/);
    expect(html).toMatch(/data-testid="docs-approve"[^>]*disabled/);
  });

  it("a finished check-email run on this job shows none of its result in the Documents section", () => {
    const html = renderToStaticMarkup(<DocumentsView {...docs} run={finished()} />);
    expect(html).not.toContain("$0.31");
    expect(html).not.toContain("Drafted");
    expect(html).not.toContain("Claude finished but did not report");
  });
});

describe("Check email on a Needs action row (compact)", () => {
  it("keeps the button, the unavailable reason, the start error and the result, and drops the long help line", () => {
    expect(render({ compact: true })).toMatch(/data-testid="check-email-run"/);
    expect(render({ compact: true })).not.toContain(CHECK_EMAIL_CONFIRM);
    expect(render()).toContain(CHECK_EMAIL_CONFIRM);
    expect(render({ compact: true, availability: { available: false, reason: "Claude Code (`claude`) was not found on this machine.", hint: null } })).toContain("was not found");
    expect(render({ compact: true, error: "There is no company website, and no contact known for this job." })).toContain("no company website");
    expect(render({ compact: true, run: finished() })).toContain("data-testid=\"check-email-result\"");
  });

  it("the button is a quiet one, like Dismiss and Add to calendar", () => {
    expect(render({ compact: true })).toMatch(/<button[^>]*class="lm-quiet"[^>]*data-testid="check-email-run"|<button[^>]*data-testid="check-email-run"[^>]*class="lm-quiet"/);
  });


  it("on a row, a rejection points at the Dismiss form: no Advanced, no jf set-status line", () => {
    const html = render({ compact: true, run: finished({}, { needs_attention: ["rejected"] }) });
    expect(html).toContain("a rejection");
    expect(html).toMatch(/Use Dismiss on this row/);
    expect(html).not.toContain("Advanced");
    expect(html).not.toContain("jf set-status");
    // another word with no Dismiss path points at the job page
    const offer = render({ compact: true, run: finished({}, { needs_attention: ["offer"] }) });
    expect(offer).toContain("an offer");
    expect(offer).toContain("Open this job&#x27;s page to change the status");
    expect(offer).not.toContain("jf set-status");
    // the job page keeps its own wording
    expect(render({ run: finished({}, { needs_attention: ["rejected"] }) })).toContain("under Advanced");
  });
});

describe("the documents run in progress", () => {
  const props: DocumentsViewProps = {
    jobId: "2026-11-06-acme-vp", company: "Acme", status: "pursue", availability: { available: true, reason: null, hint: null }, draftReady: false, draftFiles: [],
    hasLink: false, linkLive: null, branch: null, actionBusy: false, actionOutcome: null, onGenerate: () => undefined, onCancel: () => undefined, onApprove: () => undefined, onCheckAgain: () => undefined,
    run: { state: "running", kind: "tailor", job: "2026-11-06-acme-vp", started_at: "2026-11-06T00:00:00Z", exit_code: null, cost_usd: null, outcome: null, error: null, files: ["resume.md"], tail: [], check_email: null, find: null, via: "manager", steps: [], steps_dropped: 0, last_event_at: null, run_id: null, entry_id: null, target: null } as DocumentsViewProps["run"],
  };
  it("shows each file as written or waiting, the time so far and that the page updates itself", () => {
    const html = renderToStaticMarkup(<DocumentsView {...props} elapsedSeconds={125} />);
    expect(html).toContain("Written: Resume (draft)");
    expect(html).toContain("Waiting: Cover letter (draft)");
    expect(html).toContain("2 min 05 sec");
    expect(html).toContain("updates by itself");
    expect(html).toContain("lm-pulse");
  });
  it("leaves the time out until the browser has counted", () => {
    expect(renderToStaticMarkup(<DocumentsView {...props} />)).not.toContain("so far");
  });
});
