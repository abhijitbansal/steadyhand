import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocumentsView, type DocumentsViewProps } from "@local/components/DocumentsPanel";
import { BATCH_STATUSES } from "@local/lib/batch-jobs";
import { APPROVE_AGAIN_NOTE, DRAFT_COMPLETE, DRAFT_FILE_LABELS, GENERATE_AGAIN_CONFIRM, GENERATE_CONFIRM, HOW_TO_APPROVE, MERGE_REMINDER, MOVES_TO_PURSUING_NOTE, REDRAFT_NOTE, approveAgainConfirm, approveConfirm, approveConfirmFor, generateConfirmFor } from "@local/lib/documents-copy";
import type { RunStatus } from "@local/lib/runner";

const noop = () => undefined;
const IDLE: RunStatus = { state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null, steps: [], steps_dropped: 0, last_event_at: null, run_id: null, entry_id: null, target: null };
const ALL_FILES = ["resume.html", "resume.md", "cover.md", "claims.md", "case.yaml", "link-intro.txt"];

const base: DocumentsViewProps = {
  csrf: "csrf-test", jobId: "2026-10-21-acme-vp", company: "Acme", status: "pursue", run: IDLE, availability: { available: true, reason: null, hint: null },
  draftReady: false, draftFiles: [], hasLink: false, linkLive: null, branch: "jobs/2026-10-25-local", actionBusy: false, actionOutcome: null,
  onGenerate: noop, onCancel: noop, onApprove: noop, onCheckAgain: noop,
};
const render = (over: Partial<DocumentsViewProps> = {}) => renderToStaticMarkup(<DocumentsView {...base} {...over} />);

describe("a job with no posting text", () => {
  it("says before the press that the posting is fetched first, or that it has to be pasted; a job that has its text says neither", () => {
    expect(render({ posting: "fetch" })).toMatch(/data-testid="docs-posting-note"[^>]*>This job has no posting text yet: Generate reads it from the job board first\./);
    expect(render({ posting: "missing" })).toMatch(/data-testid="docs-posting-note"[^>]*>This job has no posting text yet\. Paste the posting into its jd\.md \(or run \/jf-find-jobs linkedin\) before you press Generate\./);
    expect(render()).not.toContain("docs-posting-note");
  });

  it("a queued draft that was refused at its turn shows the reason, not only that Claude could not be started", () => {
    const html = render({ run: { ...IDLE, state: "failed", kind: "tailor", job: "2026-10-21-acme-vp", error: "could-not-start", refusal: "This job has no posting text." } });
    expect(html).toContain("This job has no posting text.");
    expect(html).not.toContain("Claude could not be started.");
  });
});

describe("Documents section", () => {
  it("a finished draft opens as a resume PDF, a cover letter PDF and a case page, each in a new tab", () => {
    const html = render({ draftReady: true, draftFiles: ALL_FILES });
    expect(html).toContain('data-testid="docs-review-links"');
    for (const href of ["/api/draft-pdf?job=2026-10-21-acme-vp&amp;doc=resume", "/api/draft-pdf?job=2026-10-21-acme-vp&amp;doc=cover", "/jobs/2026-10-21-acme-vp/case-preview"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html.match(/data-testid="docs-review-link"[^>]*target="_blank"/g)).toHaveLength(3);
  });

  it("says the link in a draft is a stand-in until Approve", () => {
    expect(render({ draftReady: true, draftFiles: ALL_FILES })).toContain("stand-in");
  });

  it("the source files stay available but collapsed", () => {
    const html = render({ draftReady: true, draftFiles: ALL_FILES });
    expect(html).toMatch(/<details[^>]*data-testid="docs-source-files"(?![^>]*\bopen\b)/);
    expect(html).toContain("Resume (draft)");
  });

  it("no review links before the draft is complete, or while Claude works", () => {
    expect(render({ draftFiles: ["resume.md"] })).not.toContain("docs-review-links");
    expect(render({ draftReady: true, draftFiles: ALL_FILES, run: { ...IDLE, state: "running", kind: "tailor", job: "2026-10-21-acme-vp", started_at: "t" } })).not.toContain("docs-review-links");
  });

  it("an approved job opens the approved resume PDF on file and, beside it, the current draft (a redraft is reviewed before it is approved again)", () => {
    const html = render({ status: "tailored", draftReady: true, draftFiles: ALL_FILES, finalResume: "Jordan-Example-Resume-Acme.pdf" });
    expect(html).toContain('href="/api/file?job=2026-10-21-acme-vp&amp;name=Jordan-Example-Resume-Acme.pdf"');
    expect(html).toContain("Resume PDF (approved)");
    expect(html).toContain("Resume PDF (current draft)");
    expect(html).toContain("doc=resume");
    expect(html).toContain("doc=cover");
    expect(html).toContain("stand-in link until you approve again");
  });

  it("an approved job with no resume PDF on file offers no approved-resume link, only the draft", () => {
    const html = render({ status: "tailored", draftReady: true, draftFiles: ALL_FILES, finalResume: null });
    expect(html).not.toContain("Resume PDF (approved)");
    expect(html).toContain("Resume PDF (current draft)");
    expect(html).toContain("Cover letter PDF");
  });

  describe("approved cover letter and Show in Finder (2026-11-27)", () => {
    const RESUME = "Jordan-Example-Resume-Acme.pdf";
    const COVER = "Jordan-Example-Cover-Letter-Acme.pdf";
    const labels = (html: string) => [...html.matchAll(/data-testid="docs-review-link"[^>]*>([^<]*)</g)].map((m) => m[1]);

    it("an approved job lists the approved and draft files in order, the approved cover opening through the file route", () => {
      const html = render({ status: "tailored", draftReady: true, draftFiles: ALL_FILES, finalResume: RESUME, finalCover: COVER });
      expect(labels(html)).toEqual(["Resume PDF (approved)", "Resume PDF (current draft)", "Cover letter PDF (approved)", "Cover letter PDF (current draft)", "Case page"]);
      expect(html).toContain(`href="/api/file?job=2026-10-21-acme-vp&amp;name=${COVER}"`);
    });

    it("with no approved cover on file there is no approved cover link, and the draft one keeps its current-draft label", () => {
      const html = render({ status: "tailored", draftReady: true, draftFiles: ALL_FILES, finalResume: RESUME, finalCover: null });
      expect(labels(html)).toEqual(["Resume PDF (approved)", "Resume PDF (current draft)", "Cover letter PDF (current draft)", "Case page"]);
      expect(labels(render({ status: "tailored", draftReady: true, draftFiles: ALL_FILES, finalResume: RESUME }))).not.toContain("Cover letter PDF (approved)");
    });

    it("a pursue job keeps the plain Cover letter PDF label and offers no approved cover", () => {
      const html = render({ draftReady: true, draftFiles: ALL_FILES, finalCover: COVER });
      expect(labels(html)).toEqual(["Resume PDF", "Cover letter PDF", "Case page"]);
    });

    it("an approved job shows one Show in Finder button per approved file, and a pursue job none", () => {
      const both = render({ status: "tailored", draftReady: true, draftFiles: ALL_FILES, finalResume: RESUME, finalCover: COVER });
      expect(both.match(/data-testid="reveal-file"/g)).toHaveLength(2);
      const resumeOnly = render({ status: "tailored", draftReady: true, draftFiles: ALL_FILES, finalResume: RESUME, finalCover: null });
      expect(resumeOnly.match(/data-testid="reveal-file"/g)).toHaveLength(1);
      expect(render({ draftReady: true, draftFiles: ALL_FILES, finalResume: RESUME, finalCover: COVER })).not.toContain("reveal-file");
    });
  });

  it("a pursue job keeps the plain labels and the stand-in note it had", () => {
    const html = render({ draftReady: true, draftFiles: ALL_FILES });
    expect(html).toContain(">Resume PDF<");
    expect(html).not.toContain("(approved)");
    expect(html).toContain("The case-study link in these is a stand-in until you approve.");
  });

  describe("Generate again, for a tailored job that is not applied (owner decision 2026-11-27)", () => {
    const tailored = { status: "tailored", draftReady: true, draftFiles: ALL_FILES, hasLink: true, linkLive: { live: true, reason: "live" } } as const;

    it("offers Generate again, plain, with the note that the drafts are replaced and must be approved again", () => {
      const html = render(tailored);
      expect(html).toMatch(/data-testid="docs-generate"[^>]*>\s*Generate again\s*</);
      expect(html).not.toMatch(/class="lm-primary"[^>]*data-testid="docs-generate"/);
      expect(html).not.toMatch(/data-testid="docs-generate"[^>]*disabled/);
      expect(html).toContain(REDRAFT_NOTE);
      expect(REDRAFT_NOTE).toBe("The current drafts will be replaced, and the new documents must be approved again.");
    });

    it("offers Approve documents again once the drafts are there, with its own hint, and not when they are not", () => {
      const html = render(tailored);
      expect(html).toMatch(/data-testid="docs-approve"[^>]*>Approve documents again</);
      expect(html).toContain(APPROVE_AGAIN_NOTE);
      expect(render({ ...tailored, draftReady: false, draftFiles: [] })).not.toContain('data-testid="docs-approve"');
      expect(render(tailored)).not.toContain("How to approve");
    });

    it("lists the source files of the redraft", () => {
      expect(render(tailored)).toContain('data-testid="docs-source-files"');
    });

    it("is disabled when the runner is unavailable or busy with another job, and gone while a run of this job waits or runs", () => {
      expect(render({ ...tailored, availability: { available: false, reason: "no claude", hint: null } })).toMatch(/data-testid="docs-generate"[^>]*disabled/);
      expect(render({ ...tailored, run: { ...IDLE, state: "running", kind: "tailor", job: "2026-10-22-globex-cto" } })).toMatch(/data-testid="docs-generate"[^>]*disabled/);
      for (const state of ["running", "queued"] as const) {
        const html = render({ ...tailored, run: { ...IDLE, state, kind: "tailor", job: base.jobId } });
        expect(html, state).not.toContain("docs-generate");
        expect(html, state).not.toContain('data-testid="docs-approve"');
        expect(html, state).toContain("docs-cancel");
      }
    });

    it("keeps saying the job is approved, and how else to redo it", () => {
      const html = render(tailored);
      expect(html).toContain("Documents are approved.");
      expect(html).toContain("/jf-tailor 2026-10-21-acme-vp");
    });

    it("the confirms say what a redraft does: replaced drafts, approve again, and the link is kept", () => {
      expect(generateConfirmFor("pursue")).toBe(GENERATE_CONFIRM);
      expect(generateConfirmFor("tailored")).toBe(GENERATE_AGAIN_CONFIRM);
      expect(GENERATE_AGAIN_CONFIRM).toBe("Runs Claude on this job to draft the resume and cover letter again. The current drafts are replaced and the documents must be approved again. Uses your Claude usage. Takes a few minutes. Nothing is sent or published.");
      expect(approveConfirmFor("pursue", "Acme")).toBe(approveConfirm("Acme"));
      expect(approveConfirmFor("tailored", "Acme")).toBe(approveAgainConfirm("Acme"));
      expect(approveAgainConfirm("Acme")).toBe("This renders the resume PDF for Acme again from the current drafts. The existing case-study link is kept and no second link is made. The new page goes live only after you merge this branch and it deploys.");
    });
  });

  it("offers Generate on a pursue job with nothing drafted yet", () => {
    const html = render();
    expect(html).toContain("Generate resume and cover letter");
    expect(html).not.toContain('data-testid="docs-approve"');
    expect(html).not.toMatch(/data-testid="docs-generate"[^>]*disabled/);
  });

  it("explains an unavailable runner, with the command to run by hand, and disables Generate", () => {
    const html = render({ availability: { available: false, reason: "Claude Code (`claude`) was not found on this machine.", hint: "Or run it by hand in a Claude Code session in this repository: /jf-tailor 2026-10-21-acme-vp" } });
    expect(html).toContain("was not found on this machine");
    expect(html).toContain("/jf-tailor 2026-10-21-acme-vp");
    expect(html).toMatch(/data-testid="docs-generate"[^>]*disabled/);
  });

  it("while Claude works: progress text, Cancel, and no Generate or Approve", () => {
    const html = render({ run: { ...IDLE, state: "running", kind: "tailor", job: "2026-10-21-acme-vp", started_at: "2026-10-25T10:00:00.000Z" }, draftReady: true });
    expect(html).toContain("Claude is drafting");
    expect(html).toContain("Cancel");
    expect(html).not.toContain("docs-generate");
    expect(html).not.toContain("data-testid=\"docs-approve\"");
  });

  it("a queued run reads as waiting in the queue with its position, keeps Cancel (to leave the queue) and offers no Generate or Approve", () => {
    const html = render({ run: { ...IDLE, state: "queued", kind: "tailor", job: "2026-10-21-acme-vp", queue_position: 3 }, draftReady: true });
    expect(html).toContain("Waiting in the queue (position 3).");
    expect(html).toContain("docs-cancel");
    expect(html).not.toContain("docs-generate");
    expect(html).not.toContain("data-testid=\"docs-approve\"");
    expect(html).not.toContain("Claude is drafting");
  });

  it("after a good run: the files, the cost, and Approve documents", () => {
    const html = render({ run: { ...IDLE, state: "done", kind: "tailor", outcome: "ok", cost_usd: 0.42, files: ALL_FILES }, draftReady: true });
    expect(html).toContain("Drafted");
    expect(html).toContain("resume.md");
    expect(html).toContain("$0.42");
    expect(html).toContain('data-testid="docs-approve"');
    expect(html).toContain("Review");
    expect(html).toContain("Nothing is committed");
    expect(html).toContain("git add tracker/jobs/2026-10-21-acme-vp");
  });

  it("says that generating over an existing draft replaces it, and how to redo a tailored job", () => {
    expect(render({ draftReady: true })).toContain("generating again replaces it");
    expect(render()).not.toContain("replaces it");
    const tailored = render({ status: "tailored", hasLink: true, linkLive: { live: true, reason: "live" } });
    expect(tailored).toContain("/jf-tailor 2026-10-21-acme-vp");
    expect(tailored).toContain("Generate again");
  });

  it("a failed run says why in plain words and still lets a reviewed draft be approved only if files exist", () => {
    const failed = render({ run: { ...IDLE, state: "failed", kind: "tailor", error: "budget" } });
    expect(failed).toContain("spending cap");
    expect(failed).not.toContain('data-testid="docs-approve"');
    expect(failed).toContain("Generate resume and cover letter");
  });

  it("a cancelled run is reported as cancelled", () => {
    expect(render({ run: { ...IDLE, state: "cancelled", kind: "tailor" } })).toContain("Cancelled");
  });

  it("shows Approve documents for a draft that was already on disk", () => {
    expect(render({ draftReady: true })).toContain('data-testid="docs-approve"');
  });

  it("tailored and live: says the link is live, no reminder, no Approve", () => {
    const html = render({ status: "tailored", hasLink: true, linkLive: { live: true, reason: "live" } });
    expect(html).toContain("Case-study link is live");
    expect(html).not.toContain("gh pr merge");
    expect(html).not.toContain("data-testid=\"docs-approve\"");
  });

  it("tailored but not live: the reason, the merge reminder with the branch, and Check again", () => {
    const html = render({ status: "tailored", hasLink: true, linkLive: { live: false, reason: "case-study page not live (HTTP 404)" } });
    expect(html).toContain("not live");
    expect(html).toContain("HTTP 404");
    expect(html).toContain("Merge your branch");
    expect(html).toContain("gh pr merge");
    expect(html).toContain("&lt;N&gt;");
    expect(html).toContain("jobs/2026-10-25-local");
    expect(html).toContain("Check again");
    expect(html).not.toMatch(/override|attach anyway|skip the check/i);
  });

  it("shows nothing for a status that has no documents step", () => {
    for (const status of ["found", "applied", "screen"]) expect(render({ status })).toBe("");
  });

  describe("a scored job (owner ruling 2026-12-01)", () => {
    it("offers Generate, plain and primary, with a note that the job moves to Pursuing when Generate starts", () => {
      const html = render({ status: "scored" });
      expect(html).toContain('data-testid="docs-section"');
      expect(html).toMatch(/<button[^>]*class="lm-primary"[^>]*data-testid="docs-generate"[^>]*>Generate resume and cover letter</);
      expect(html).toContain('data-testid="docs-moves-note"');
      expect(html).toContain(MOVES_TO_PURSUING_NOTE);
      expect(MOVES_TO_PURSUING_NOTE).toBe("This job moves to Pursuing when Generate starts.");
    });

    it("the confirm says so too, and no other status says it", () => {
      expect(generateConfirmFor("scored")).toBe(`${GENERATE_CONFIRM} ${MOVES_TO_PURSUING_NOTE}`);
      expect(generateConfirmFor("pursue")).toBe(GENERATE_CONFIRM);
      expect(render({ status: "pursue" })).not.toContain("docs-moves-note");
      expect(render({ status: "tailored", draftReady: true, draftFiles: ALL_FILES })).not.toContain("docs-moves-note");
    });

    it("offers no Approve, no approved line and no How to approve: the job is not pursued yet", () => {
      const html = render({ status: "scored", draftReady: true, draftFiles: ALL_FILES });
      expect(html).not.toContain('data-testid="docs-approve"');
      expect(html).not.toContain("docs-approved");
      expect(html).not.toContain("docs-how-to-approve");
    });

    it("is disabled when the runner is unavailable, and gone while a run of this job waits or runs", () => {
      expect(render({ status: "scored", availability: { available: false, reason: "No Claude.", hint: null } })).toMatch(/data-testid="docs-generate"[^>]*disabled/);
      const run = { ...IDLE, state: "queued" as const, kind: "tailor" as const, job: "2026-10-21-acme-vp", queue_position: 1 };
      expect(render({ status: "scored", run })).not.toContain('data-testid="docs-generate"');
    });

    it("the page and the section take their statuses from the batch list, which a test ties to the runner's", () => {
      expect([...BATCH_STATUSES]).toEqual(["scored", "pursue", "tailored"]);
    });
  });

  it("shows the action outcome (Approve documents result) and never a token", () => {
    const html = render({ draftReady: true, actionOutcome: { tone: "ok", text: ["Saved.", "link: https://build.example/c/[…]"] } });
    expect(html).toContain("Saved.");
    expect(html).not.toMatch(/c\/[A-Za-z0-9_-]{20,}/);
  });

  describe("a run for another job", () => {
    const OTHER = "2026-10-22-globex-cto";

    it("while Claude works on another job: says so, no progress, no Cancel, no Generate or Approve to press", () => {
      const html = render({ run: { ...IDLE, state: "running", kind: "tailor", job: OTHER, started_at: "2026-10-25T10:00:00.000Z" }, draftReady: true });
      expect(html).toContain("Claude is busy with another job");
      expect(html).not.toContain("Claude is drafting");
      expect(html).not.toContain("docs-cancel");
      expect(html).not.toContain(OTHER);
      expect(html).toMatch(/data-testid="docs-generate"[^>]*disabled/);
      expect(html).toMatch(/data-testid="docs-approve"[^>]*disabled/);
    });

    it("a finished run of another job shows none of its files, cost, hint or error", () => {
      for (const state of ["done", "failed", "cancelled"] as const) {
        const html = render({ run: { ...IDLE, state, kind: "tailor", job: OTHER, outcome: "ok", cost_usd: 1.23, files: ALL_FILES, error: state === "failed" ? "budget" : null } });
        expect(html, state).not.toContain("resume.md");
        expect(html, state).not.toContain("$1.23");
        expect(html, state).not.toContain(`tracker/jobs/${OTHER}`);
        expect(html, state).not.toContain("spending cap");
        expect(html, state).not.toContain("Cancelled");
        expect(html, state).not.toContain("busy with another job");
        expect(html, state).toContain("Generate resume and cover letter");
      }
    });

    it("a run for this job still shows everything (the check is not hiding the real thing)", () => {
      const html = render({ run: { ...IDLE, state: "running", kind: "tailor", job: base.jobId } });
      expect(html).toContain("Claude is drafting");
      expect(html).toContain("docs-cancel");
      expect(html).not.toContain("busy with another job");
    });
  });

  it("exports the exact confirm texts", () => {
    expect(GENERATE_CONFIRM).toBe("Runs Claude on this job to draft the resume and cover letter. Uses your Claude usage. Takes a few minutes. Nothing is sent or published.");
    expect(approveConfirm("Acme")).toBe("This creates the public case-study link for Acme and renders the PDF. The link goes live only after you merge this branch and it deploys.");
    expect(MERGE_REMINDER).toBe("Merge your branch (`gh pr merge <N> --squash --repo <owner>/<repo>`, or the Merge button on GitHub), wait for the deploy, then press Check again.");
    expect(MERGE_REMINDER).not.toContain("--admin"); // a bare or admin merge line must never be the default advice
    expect(MERGE_REMINDER).toContain("--repo"); // your own copy also has the public template as `upstream`
  });

  describe("the draft files and how to approve (owner report 2026-10-25: no way to see what is approved)", () => {
    const hrefOf = (html: string, name: string) => html.match(new RegExp(`<a[^>]*href="([^"]*name=${encodeURIComponent(name).replace(/[.]/g, "\\.")}[^"]*)"`))?.[1];

    it("has the stable anchor id=documents, so the panel can deep-link to this section", () => {
      expect(render()).toMatch(/<section[^>]*id="documents"/);
    });

    it("lists every draft file by friendly name with an Open link through the UI file route", () => {
      const html = render({ draftReady: true, draftFiles: [...DRAFT_COMPLETE] });
      for (const [name, label] of DRAFT_FILE_LABELS) {
        expect(html).toContain(label);
        const href = hrefOf(html, name)?.replace(/&amp;/g, "&");
        expect(href, name).toBe(`/api/file?job=${base.jobId}&name=${encodeURIComponent(name)}`);
      }
      expect(html).toMatch(/target="_blank"[^>]*rel="[^"]*noopener/);
    });

    it("lists only the draft files that exist; a bare folder lists none", () => {
      const partial = render({ draftFiles: ["resume.md", "cover.md"] });
      expect(partial).toContain("Resume (draft)");
      expect(partial).toContain("Cover letter (draft)");
      expect(partial).not.toContain("Claims");
      expect(render()).not.toContain("data-testid=\"docs-draft-files\"");
    });

    it("shows the same numbered How to approve steps beside Generate and Approve", () => {
      for (const over of [{}, { draftReady: true, draftFiles: [...DRAFT_COMPLETE] }]) {
        const html = render(over);
        expect(html).toContain("How to approve");
        for (const stepText of HOW_TO_APPROVE) expect(html).toContain(stepText);
        expect(html).toMatch(/<ol[^>]*data-testid="docs-how-to-approve"/);
      }
    });

    it("a run started from the browser panel says so", () => {
      const html = render({ run: { ...IDLE, state: "running", kind: "tailor", job: base.jobId, via: "extension" } });
      expect(html).toContain("Started from the browser panel");
      expect(render({ run: { ...IDLE, state: "running", kind: "tailor", job: base.jobId, via: "manager" } })).not.toContain("browser panel");
    });

    it("a job approved from the browser panel says so, with the day; a manager approval says nothing extra", () => {
      const tailored = { status: "tailored", hasLink: true, linkLive: { live: true, reason: "live" } } as const;
      const html = render({ ...tailored, approvedViaPanel: "2026-10-25T16:42:53.369Z" });
      expect(html).toContain('data-testid="docs-approved-via"');
      expect(html).toContain("Approved from the browser panel on 2026-10-25.");
      expect(render(tailored)).not.toContain("browser panel");
      expect(render({ approvedViaPanel: "2026-10-25T16:42:53.369Z" })).not.toContain("browser panel"); // not shown before it is approved
    });

    it("a tailored job has no How to approve steps (it is approved)", () => {
      expect(render({ status: "tailored", hasLink: true, linkLive: { live: true, reason: "live" } })).not.toContain("How to approve");
    });

    it("only one solid button: with a draft in place Approve documents is solid and Generate is plain; with none Generate is solid", () => {
      const drafted = render({ draftReady: true, draftFiles: [...DRAFT_COMPLETE] });
      expect(drafted).toMatch(/class="lm-primary"[^>]*data-testid="docs-approve"/);
      expect(drafted).not.toMatch(/class="lm-primary"[^>]*data-testid="docs-generate"/);
      expect(render()).toMatch(/class="lm-primary"[^>]*data-testid="docs-generate"/);
    });
  });
});
