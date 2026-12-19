import { describe, expect, it } from "vitest";
import { ENUMS } from "./stages-fixture";
import { DRAFT_COMPLETE } from "./documents-copy";
import { APPLIED_STAGES, CLOSED_STAGE, PRE_TAILOR_STAGE, PURSUE_STATUS, TAILORED_STATUS, timelineSteps, type TimelineJob } from "./timeline";
import type { LocalHistoryEntry, TimelineSummary } from "./types";

const EMPTY: TimelineSummary = {
  documents: { files: 0, draft_files: 0, resume_pdf: false, cover_text: false, newest_on: null, resume_version: null },
  form: { rows: 0, by_source: { bank: 0, user: 0, generated: 0, assumed: 0 }, read_back: 0, recorded_on: null },
  responses: { received: 0, sent: 0, last_received_on: null, last_sent_on: null },
};

const job = (over: Partial<TimelineJob> = {}, timeline: Partial<TimelineSummary> = {}): TimelineJob => ({
  status: "scored", score: 82, score_band: "pursue", found: "2026-10-01", applied_on: null, apply_method: null, next_action_due: null,
  timeline: { ...EMPTY, ...timeline }, materials: [], history: [], ...over,
});

const TODAY = "2026-10-25";
const states = (j: TimelineJob) => Object.fromEntries(timelineSteps(j, ENUMS, TODAY).map((s) => [s.id, s.state]));
const step = (j: TimelineJob, id: string) => timelineSteps(j, ENUMS, TODAY).find((s) => s.id === id)!;

describe("timeline steps", () => {
  it("always the same six steps in order", () => {
    expect(timelineSteps(job(), ENUMS, TODAY).map((s) => s.id)).toEqual(["reviewed", "documents", "form", "submitted", "responses", "follow-up"]);
  });

  it("a found job with no score: reviewing is the current step", () => {
    expect(states(job({ status: "found", score: null, score_band: null }))).toEqual({
      reviewed: "current", documents: "not-yet", form: "not-yet", submitted: "not-yet", responses: "not-yet", "follow-up": "not-yet",
    });
  });

  it("a scored job: reviewed is done with the score, documents are next", () => {
    expect(states(job())).toMatchObject({ reviewed: "done", documents: "current", form: "not-yet" });
    const reviewed = step(job(), "reviewed");
    expect(reviewed.date).toBe("2026-10-01");
    expect(reviewed.detail).toBe("Score 82 (pursue)");
  });

  it("a pursue job with a complete draft on disk: documents are current and say the draft awaits approval", () => {
    const j = job({ status: "pursue", materials: [...DRAFT_COMPLETE] }, { documents: { ...EMPTY.documents, files: 6, draft_files: 6, newest_on: "2026-10-24" } });
    expect(step(j, "documents")).toMatchObject({ state: "current", date: "2026-10-24", approximate: true });
    expect(step(j, "documents").detail).toContain("Draft written, not approved");
  });

  it("a partial draft (or a run still writing) is not called written: the rule is the Documents panel's", () => {
    const j = job({ status: "pursue", materials: DRAFT_COMPLETE.slice(0, 3) }, { documents: { ...EMPTY.documents, files: 3, draft_files: 3, newest_on: "2026-10-24" } });
    expect(step(j, "documents").state).toBe("current");
    expect(step(j, "documents").detail).toContain("Draft incomplete");
    expect(step(j, "documents").detail).not.toContain("Draft written");
    for (const missing of DRAFT_COMPLETE) {
      const one = job({ status: "pursue", materials: DRAFT_COMPLETE.filter((name) => name !== missing) }, { documents: { ...EMPTY.documents, draft_files: 5 } });
      expect(step(one, "documents").detail, missing).toContain("Draft incomplete");
    }
  });

  it("site off: four files (no case.yaml, no link-intro.txt) are a written draft; with the site on they are still incomplete", () => {
    const four = DRAFT_COMPLETE.filter((name) => name !== "case.yaml" && name !== "link-intro.txt");
    const j = job({ status: "pursue", materials: four }, { documents: { ...EMPTY.documents, files: 4, draft_files: 4, newest_on: "2026-10-24" } });
    const off = timelineSteps(j, ENUMS, TODAY, false).find((s) => s.id === "documents")!;
    expect(off.detail).toContain("Draft written, not approved");
    expect(step(j, "documents").detail).toContain("Draft incomplete");
    expect(timelineSteps(j, ENUMS, TODAY, true).find((s) => s.id === "documents")!.detail).toContain("Draft incomplete");
    const missing = job({ status: "pursue", materials: four.slice(1) }, { documents: { ...EMPTY.documents, draft_files: 3 } });
    expect(timelineSteps(missing, ENUMS, TODAY, false).find((s) => s.id === "documents")!.detail).toContain("Draft incomplete");
  });

  it("a leftover resume PDF does not make a pursue job's documents done", () => {
    const leftover = { documents: { ...EMPTY.documents, resume_pdf: true, cover_text: true, files: 2, newest_on: "2026-09-01" } };
    for (const status of ["found", "scored", "pursue"]) {
      expect(step(job({ status }, leftover), "documents").state, status).not.toBe("done");
    }
    expect(step(job({ status: "pursue" }, leftover), "documents").detail).toContain("earlier run");
    expect(step(job({ status: "pursue", materials: [...DRAFT_COMPLETE] }, leftover), "documents").detail).toContain("Draft written, not approved");
    expect(step(job({ status: "tailored" }, leftover), "documents").state).toBe("done"); // the approved state
    expect(step(job({ status: "applied", applied_on: "2026-10-22" }, leftover), "documents").state).toBe("done");
  });

  it("names the ids it hard-codes, and each exists in the stage map the command emits", () => {
    expect(ENUMS.stages.map((s) => s.id)).toEqual(expect.arrayContaining([CLOSED_STAGE, PRE_TAILOR_STAGE, ...APPLIED_STAGES]));
    expect(ENUMS.stages.find((s) => s.id === "pursuing")?.statuses).toEqual(expect.arrayContaining([TAILORED_STATUS, PURSUE_STATUS]));
    expect(ENUMS.statuses).toEqual(expect.arrayContaining([TAILORED_STATUS, PURSUE_STATUS]));
  });

  it("a tailored job: documents are done with the files, date and version, labelled approximate", () => {
    const j = job({ status: "tailored" }, { documents: { files: 8, draft_files: 6, resume_pdf: true, cover_text: true, newest_on: "2026-10-24", resume_version: "v3@abc1234" } });
    const documents = step(j, "documents");
    expect(documents).toMatchObject({ state: "done", date: "2026-10-24", approximate: true });
    expect(documents.detail).toBe("Resume and cover letter ready · version v3@abc1234");
    expect(states(j)).toMatchObject({ reviewed: "done", documents: "done", form: "current" });
  });

  it("form filled shows counts by source after a record, never a value", () => {
    const j = job({ status: "tailored" }, {
      documents: { ...EMPTY.documents, resume_pdf: true },
      form: { rows: 5, by_source: { bank: 3, user: 1, generated: 0, assumed: 1 }, read_back: 4, recorded_on: "2026-10-25" },
    });
    const form = step(j, "form");
    expect(form).toMatchObject({ state: "done", date: "2026-10-25" });
    expect(form.detail).toBe("5 answers recorded: 3 from the bank, 1 entered on the page, 1 assumed · 4 read back");
  });

  it("submitted shows the applied date and method; the next open step becomes current", () => {
    const j = job({ status: "applied", applied_on: "2026-10-22", apply_method: "ats", next_action_due: "2026-10-29" }, {
      documents: { ...EMPTY.documents, resume_pdf: true },
      form: { ...EMPTY.form, rows: 2, by_source: { ...EMPTY.form.by_source, bank: 2 }, recorded_on: "2026-10-22" },
    });
    expect(step(j, "submitted")).toMatchObject({ state: "done", date: "2026-10-22", detail: "Applied by ats" });
    expect(states(j)).toMatchObject({ documents: "done", form: "done", submitted: "done", responses: "current", "follow-up": "not-yet" });
    expect(step(j, "follow-up")).toMatchObject({ date: "2026-10-29", detail: "Reminder due" });
  });

  it("responses count what came and went, with the last date", () => {
    const j = job({ status: "screen", applied_on: "2026-10-22" }, {
      documents: { ...EMPTY.documents, resume_pdf: true },
      form: { ...EMPTY.form, rows: 1, by_source: { ...EMPTY.form.by_source, bank: 1 } },
      responses: { received: 2, sent: 1, last_received_on: "2026-10-24", last_sent_on: "2026-10-23" },
    });
    expect(step(j, "responses")).toMatchObject({ state: "done", date: "2026-10-24", detail: "2 received, 1 sent" });
  });

  it("an overdue reminder says so", () => {
    const j = job({ status: "applied", applied_on: "2026-10-10", next_action_due: "2026-10-17" });
    expect(step(j, "follow-up").detail).toBe("Reminder overdue");
  });

  it("the Follow-up step names the last reminder change from history", () => {
    const entry = (over: Partial<LocalHistoryEntry>, index: number): LocalHistoryEntry => ({ date: "2026-10-20", kind: "status", via: "manager", index, can_undo: false, ...over });
    const applied = { status: "applied", applied_on: "2026-10-10", next_action_due: "2026-10-28" };
    const followed = entry({ kind: "followed-up", prev_due: "2026-10-21", next_due: "2026-10-28" }, 1);
    // The latest of the three reminder kinds is named; a status move after it is ignored.
    const j = job({ ...applied, history: [entry({ kind: "status", to: "applied" }, 0), followed, entry({ kind: "status", to: "screen" }, 2)] });
    expect(step(j, "follow-up").detail).toBe("Reminder due · last change: Followed up; next 28 Oct, on 20 Oct");
    const snoozed = entry({ kind: "snoozed", date: "2026-10-22", from_due: "2026-10-21", to_due: "2026-10-28", action: "waiting on a reply" }, 2);
    expect(step(job({ ...applied, history: [followed, snoozed] }), "follow-up").detail).toBe("Reminder due · last change: Snoozed to 28 Oct: waiting on a reply, on 22 Oct");
    const dismissed = entry({ kind: "dismissed", due: "2026-10-17" }, 0);
    expect(step(job({ status: "applied", applied_on: "2026-10-10", history: [dismissed] }), "follow-up").detail).toBe("No reminder set · last change: Reminder dismissed (was due 17 Oct), on 20 Oct");
    // An undone entry no longer counts: the step falls back to the one before it, or to the plain wording.
    const undone = entry({ kind: "undone", ref: 2, date: "2026-10-23" }, 3);
    expect(step(job({ ...applied, history: [followed, snoozed, undone] }), "follow-up").detail).toBe("Reminder due · last change: Followed up; next 28 Oct, on 20 Oct");
    expect(step(job({ ...applied, history: [{ ...snoozed, index: 0 }, entry({ kind: "undone", ref: 0 }, 1)] }), "follow-up").detail).toBe("Reminder due");
    expect(step(job({ ...applied }), "follow-up").detail).toBe("Reminder due");
  });

  it("a job that skipped tailoring and was applied to by hand: documents and form are skipped, not pending", () => {
    const j = job({ status: "applied", applied_on: "2026-10-22", apply_method: "referral" });
    expect(states(j)).toMatchObject({ documents: "skipped", form: "skipped", submitted: "done" });
  });

  it("a recruiter reached out first (screen, never applied): submitted is skipped", () => {
    expect(states(job({ status: "screen" }))).toMatchObject({ submitted: "skipped", documents: "skipped" });
  });

  it("a closed job has no current step: what never happened is skipped", () => {
    const rejected = job({ status: "rejected", applied_on: "2026-10-10", apply_method: "ats" }, { documents: { ...EMPTY.documents, resume_pdf: true } });
    const all = timelineSteps(rejected, ENUMS, TODAY);
    expect(all.some((s) => s.state === "current")).toBe(false);
    expect(states(rejected)).toMatchObject({ reviewed: "done", documents: "done", form: "skipped", submitted: "done", responses: "skipped" });
    expect(states(job({ status: "skip" }))).toMatchObject({ reviewed: "done", documents: "skipped", submitted: "skipped" });
  });

  it("an unknown status is treated as open and never throws", () => {
    expect(() => timelineSteps(job({ status: "mystery" }), ENUMS, TODAY)).not.toThrow();
    expect(timelineSteps(job({ status: "mystery" }), ENUMS, TODAY).filter((s) => s.state === "current")).toHaveLength(1);
  });

  it("exactly one step is current on an open job, none on a closed one", () => {
    for (const status of ["found", "scored", "pursue", "tailored", "applied", "ghosted", "screen", "interview", "offer"]) {
      const current = timelineSteps(job({ status }), ENUMS, TODAY).filter((s) => s.state === "current");
      expect(current, status).toHaveLength(1);
    }
    for (const status of ["accepted", "declined", "rejected", "withdrawn", "skip"]) {
      expect(timelineSteps(job({ status }), ENUMS, TODAY).some((s) => s.state === "current"), status).toBe(false);
    }
  });
});
