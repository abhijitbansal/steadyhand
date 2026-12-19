/** The Documents section with the case-study site off (`site_on: false` from `jf local-data`): nothing about a case page, a link or a deploy shows. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocumentsView, type DocumentsViewProps } from "@local/components/DocumentsPanel";
import {
  APPROVE_AGAIN_NOTE_SITE_OFF, APPROVE_NOTE_SITE_OFF, DRAFT_COMPLETE, DRAFT_FILE_LABELS, HOW_TO_APPROVE, HOW_TO_APPROVE_SITE_OFF, approveConfirmFor, draftCompleteFor, draftFileLabelsFor, isDraftComplete,
} from "@local/lib/documents-copy";
import type { RunStatus } from "@local/lib/runner";

const noop = () => undefined;
const IDLE: RunStatus = { state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null, steps: [], steps_dropped: 0, last_event_at: null, run_id: null, entry_id: null, target: null };
const FOUR = ["resume.html", "resume.md", "cover.md", "claims.md"];
const JOB = "2026-10-21-acme-vp";

const base: DocumentsViewProps = {
  csrf: "csrf-test", jobId: JOB, company: "Acme", status: "pursue", run: IDLE, availability: { available: true, reason: null, hint: null },
  draftReady: false, draftFiles: [], hasLink: false, linkLive: null, branch: "jobs/2026-10-25-local", actionBusy: false, actionOutcome: null,
  onGenerate: noop, onCancel: noop, onApprove: noop, onCheckAgain: noop, siteOn: false,
};
const render = (over: Partial<DocumentsViewProps> = {}) => renderToStaticMarkup(<DocumentsView {...base} {...over} />);
const labels = (html: string) => [...html.matchAll(/data-testid="docs-review-link"[^>]*>([^<]*)</g)].map((m) => m[1]);
const SITE_WORDS = /case[- ]study|case page|stand-in|deploy|merge your branch|Check again|link intro/i;

describe("the draft rule with the site off", () => {
  it("four files complete a draft with the site off; all six with the site on", () => {
    expect(draftCompleteFor(false)).toEqual(["resume.html", "resume.md", "cover.md", "claims.md"]);
    expect(draftCompleteFor(true)).toEqual([...DRAFT_COMPLETE]);
    expect(isDraftComplete(FOUR, false)).toBe(true);
    expect(isDraftComplete(FOUR, true)).toBe(false);
    expect(isDraftComplete(["resume.html", "resume.md", "cover.md"], false)).toBe(false);
    expect(isDraftComplete([...FOUR, "case.yaml", "link-intro.txt"], true)).toBe(true);
  });

  it("the site-only rows are left out of the labels unless the file is there", () => {
    expect(draftFileLabelsFor(false, FOUR).map(([name]) => name)).not.toContain("case.yaml");
    expect(draftFileLabelsFor(false, FOUR).map(([name]) => name)).not.toContain("link-intro.txt");
    expect(draftFileLabelsFor(false, [...FOUR, "case.yaml"]).map(([name]) => name)).toContain("case.yaml");
    expect(draftFileLabelsFor(true, FOUR)).toEqual(DRAFT_FILE_LABELS);
  });
});

describe("Documents section, site off", () => {
  it("a finished draft opens as a resume PDF and a cover letter PDF, with no case page and no stand-in hint", () => {
    for (const status of ["pursue", "tailored"]) {
      const html = render({ status, draftReady: true, draftFiles: FOUR });
      expect(labels(html).every((label) => !/case/i.test(label)), status).toBe(true);
      expect(labels(html).length, status).toBeGreaterThanOrEqual(2);
      expect(html, status).not.toContain("case-preview");
      expect(html, status).not.toContain("stand-in");
    }
  });

  it("Approve says it renders the PDFs and nothing about a link, a merge or a deploy", () => {
    const html = render({ draftReady: true, draftFiles: FOUR });
    expect(html).toContain(APPROVE_NOTE_SITE_OFF);
    expect(html).toMatch(/data-testid="docs-approve"[^>]*>Approve documents</);
    expect(html).not.toMatch(SITE_WORDS);
    const again = render({ status: "tailored", draftReady: true, draftFiles: FOUR });
    expect(again).toContain(APPROVE_AGAIN_NOTE_SITE_OFF);
    expect(again).not.toMatch(SITE_WORDS);
  });

  it("the confirm boxes have site-off texts that name the company and no link, merge or deploy", () => {
    for (const status of ["pursue", "tailored"]) {
      const text = approveConfirmFor(status, "Acme", false);
      expect(text, status).toContain("Acme");
      expect(text, status).not.toMatch(SITE_WORDS);
      expect(text, status).not.toMatch(/merge|goes live|public/i);
      expect(approveConfirmFor(status, "Acme", true), status).toContain("case-study link");
      expect(approveConfirmFor(status, "Acme"), status).toBe(approveConfirmFor(status, "Acme", true));
    }
  });

  it("the How to approve steps are the site-off steps (no case page, no link), and the site-on steps stay as they were", () => {
    const html = render();
    for (const step of HOW_TO_APPROVE_SITE_OFF) expect(html).toContain(step);
    expect(html).toContain("Press Approve documents. It checks the drafts and renders the resume and cover letter PDFs.");
    expect(html).not.toMatch(SITE_WORDS);
    expect(HOW_TO_APPROVE_SITE_OFF).toHaveLength(HOW_TO_APPROVE.length);
    expect(render({ siteOn: true })).toContain(HOW_TO_APPROVE[2]);
  });

  it("an approved job is just approved: no 'no case-study link on file', no link state, no merge reminder, no Check again, even with a leftover link", () => {
    for (const over of [{ hasLink: false, linkLive: null }, { hasLink: true, linkLive: { live: false, reason: "site address unknown" } }, { hasLink: true, linkLive: { live: true, reason: "live" } }]) {
      const html = render({ status: "tailored", draftReady: true, draftFiles: FOUR, ...over });
      expect(html).toContain("Documents are approved.");
      expect(html).not.toMatch(SITE_WORDS);
      expect(html).not.toContain("docs-link");
      expect(html).not.toContain("docs-check-again");
      expect(html).not.toContain("gh pr merge");
    }
  });

  it("while Claude works only the files this run can write are listed as steps, and a site file that was written still shows", () => {
    const running = { state: "running", kind: "tailor", job: JOB, started_at: "2026-10-25T10:00:00.000Z" } as const;
    const html = render({ run: { ...IDLE, ...running, files: ["resume.md"] } });
    expect(html).toContain("Waiting: Cover letter (draft)");
    expect(html).not.toContain("Case study");
    expect(html).not.toContain("Link intro");
    expect(render({ run: { ...IDLE, ...running, files: ["case.yaml"] } })).toContain("Written: Case study");
    expect(render({ run: { ...IDLE, ...running }, siteOn: true })).toContain("Waiting: Case study");
  });

  it("source files list a case.yaml that exists (an old file is still reachable) and omits the ones that do not", () => {
    const html = render({ draftReady: true, draftFiles: [...FOUR, "case.yaml"] });
    expect(html).toContain('data-testid="docs-draft-files"');
    expect(html).toContain("Case study");
    expect(html).not.toContain("Link intro");
  });

  it("siteOn left out reads as on (an old caller keeps today's page)", () => {
    const html = renderToStaticMarkup(<DocumentsView {...base} siteOn={undefined} draftReady draftFiles={FOUR} />);
    expect(html).toContain("case-study link");
    expect(html).toContain("case-preview");
  });
});
