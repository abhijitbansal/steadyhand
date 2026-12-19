import { describe, expect, it } from "vitest";
import { acceptsFile, assignmentsFromPlan, classifySlot, planAttachments, toBase64, uploadSpec } from "../src/attach-slots.js";

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const slot = (id, label, over = {}) => ({ id, label, accept: "", multiple: false, name: "", domId: "", aria: "", hasFile: false, ...over });

describe("classifySlot", () => {
  it.each([
    ["Resume/CV", "resume"], ["Resume", "resume"], ["Upload your CV", "resume"], ["Attach resume", "resume"], ["Résumé", "resume"],
    ["Resume/CV *", "resume"], ["Resume or CV", "resume"], ["Curriculum Vitae", "resume"], ["Upload Resume (PDF, max 5MB)", "resume"],
    ["Resume (second)", "resume"], ["Attach your resume file", "resume"],
    ["Cover Letter", "cover"], ["Cover letter (optional)", "cover"], ["Cover note", "cover"], ["Cover_letter", "cover"],
    ["Upload cover letter", "cover"], ["Cover Letter *", "cover"],
  ])("label %s is a %s slot", (label, kind) => {
    expect(classifySlot(slot("jf-1", label))).toBe(kind);
  });

  // Every one of these goes to the Review list: "cover" needs letter or note after it, and a label that talks about
  // anything else (documents, parsing, a portfolio) is not a resume slot just because it mentions CV in passing.
  it.each([
    "Resume or cover letter", "Additional documents", "Other attachments", "Photo", "Portfolio", "Transcript", "", "Writing sample",
    "Cover photo", "Cover image", "Book cover", "Cover page design", "Album cover art", "Cover",
    "Other documents (e.g. CV, transcripts)", "Other documents", "Supporting documents: CV, references",
    "Resume parsing: upload to autofill", "Autofill from resume", "Resume writing sample", "Resume of a referee",
    "Recovery key file", "Discovery notes", "Reference letter", "Letter of recommendation", "Cover letter template download",
  ])("label %j is not guessed", (label) => {
    expect(classifySlot(slot("jf-1", label))).toBeNull();
  });

  it("falls back to the input's own name, id or aria-label only when the label says nothing", () => {
    expect(classifySlot(slot("jf-1", "", { name: "_systemfield_resume" }))).toBe("resume");
    expect(classifySlot(slot("jf-1", "Upload", { domId: "cover_letter" }))).toBe("cover");
    expect(classifySlot(slot("jf-1", "", { aria: "Upload CV" }))).toBe("resume");
    expect(classifySlot(slot("jf-1", "", { name: "cover_note" }))).toBe("cover");
  });

  // A label that has words of its own is the field's description; a hint never overrides it, nor rescues it.
  it.each([
    ["Portfolio", { name: "resume_portfolio" }],
    ["Other documents (e.g. CV, transcripts)", { name: "resume" }],
    ["Cover photo", { name: "cover_letter" }],
    ["Photo", { domId: "resume" }],
    ["Writing sample", { aria: "Upload CV" }],
    ["Resume or cover letter", { name: "resume" }],
  ])("label %j with %j is not rescued by a hint", (label, hints) => {
    expect(classifySlot(slot("jf-1", label, hints))).toBeNull();
  });

  // A label in a script the Latin word list cannot read still has words of its own: it is not "empty", so no hint decides.
  it.each([
    ["写真", { name: "resume" }], ["Фото", { name: "cv" }], ["Βιογραφικό", { name: "resume" }], ["履歴書", { domId: "cv" }],
    ["صورة", { aria: "Upload CV" }], ["ใบสมัคร", { name: "resume" }], ["Łączność", { name: "cv" }], ["Ñandú foto", { name: "resume" }],
  ])("a non-Latin or accented label %j with %j is not rescued by a hint", (label, hints) => {
    expect(classifySlot(slot("jf-1", label, hints))).toBeNull();
  });

  it("a label with only filler, or with no letters at all, still falls back to the hint", () => {
    expect(classifySlot(slot("jf-1", "Upload (PDF)", { name: "resume" }))).toBe("resume");
    expect(classifySlot(slot("jf-1", "*", { name: "cover_letter" }))).toBe("cover");
    expect(classifySlot(slot("jf-1", "1.", { name: "resume" }))).toBe("resume");
    expect(classifySlot(slot("jf-1", "  ", { name: "cv" }))).toBe("resume");
  });

  it("a label that decides wins over a contradicting name; an ambiguous hint decides nothing", () => {
    expect(classifySlot(slot("jf-1", "Cover Letter", { name: "resume" }))).toBe("cover");
    expect(classifySlot(slot("jf-1", "Upload", { name: "resume_or_cover_letter" }))).toBeNull();
  });

  it("a bare cover in a hint is not a cover letter either", () => {
    expect(classifySlot(slot("jf-1", "", { name: "cover_photo" }))).toBeNull();
    expect(classifySlot(slot("jf-1", "", { name: "cover" }))).toBeNull();
  });
});

describe("acceptsFile", () => {
  it("empty accepts anything; extensions, mime types and wildcards are honoured", () => {
    expect(acceptsFile("", RESUME)).toBe(true);
    expect(acceptsFile(".pdf,.docx", RESUME)).toBe(true);
    expect(acceptsFile(".docx", RESUME)).toBe(false);
    expect(acceptsFile("application/pdf", RESUME)).toBe(true);
    expect(acceptsFile("image/*", RESUME)).toBe(false);
    expect(acceptsFile("text/plain", COVER_TXT)).toBe(true);
    expect(acceptsFile(".pdf", COVER_TXT)).toBe(false);
  });

  it.each([["*/*"], ["*/* "], [".docx, */*"], ["image/*,*/*"]])("accept=%j allows any file", (accept) => {
    expect(acceptsFile(accept, RESUME)).toBe(true);
    expect(acceptsFile(accept, COVER_TXT)).toBe(true);
  });
});

describe("planAttachments", () => {
  const materials = [RESUME, COVER_TXT, COVER_PDF, "cover.md", "resume.html", "fields.yaml"];

  it("assigns the resume PDF and a cover letter to their slots", () => {
    const plan = planAttachments({ slots: [slot("jf-1", "Resume/CV"), slot("jf-2", "Cover Letter")], materials, wantCover: true });
    expect(plan.assignments).toEqual([
      { id: "jf-1", label: "Resume/CV", kind: "resume", name: RESUME },
      { id: "jf-2", label: "Cover Letter", kind: "cover", name: COVER_PDF },
    ]);
    expect(plan.review).toEqual([]);
  });

  it("prefers the cover PDF, falls back to the text when the slot excludes PDF, and never converts", () => {
    const textOnly = planAttachments({ slots: [slot("jf-2", "Cover Letter", { accept: "text/plain,.txt" })], materials, wantCover: true });
    expect(textOnly.assignments[0].name).toBe(COVER_TXT);
    const pdfOnly = planAttachments({ slots: [slot("jf-2", "Cover Letter", { accept: ".pdf" })], materials: [RESUME, COVER_TXT], wantCover: true });
    expect(pdfOnly.assignments).toEqual([]);
    expect(pdfOnly.review[0]).toMatchObject({ label: "Cover Letter" });
    expect(pdfOnly.review[0].reason).toMatch(/does not accept/);
    const neither = planAttachments({ slots: [slot("jf-2", "Cover Letter", { accept: ".docx" })], materials, wantCover: true });
    expect(neither.assignments).toEqual([]);
  });

  it("a cover slot is left alone when the applicant chose no cover letter, and says so", () => {
    const plan = planAttachments({ slots: [slot("jf-1", "Resume/CV"), slot("jf-2", "Cover Letter")], materials, wantCover: false });
    expect(plan.assignments.map((a) => a.kind)).toEqual(["resume"]);
    expect(plan.review).toEqual([{ label: "Cover Letter", reason: "skipped: you chose to skip the cover letter" }]);
  });

  it("lists, and does not touch, unknown slots and slots that already hold a file", () => {
    const plan = planAttachments({ slots: [slot("jf-1", "Resume/CV", { hasFile: true }), slot("jf-2", "Portfolio"), slot("jf-3", "Photo", { accept: "image/*" })], materials, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review.map((r) => r.label)).toEqual(["Resume/CV", "Portfolio", "Photo"]);
    expect(plan.review[0].reason).toMatch(/already has a file/);
    expect(plan.review[1].reason).toMatch(/not a resume or cover letter/);
  });

  it("missing material attaches nothing for that kind and says what is missing", () => {
    const plan = planAttachments({ slots: [slot("jf-1", "Resume/CV"), slot("jf-2", "Cover Letter")], materials: ["cover.md", "resume.html"], wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review.map((r) => r.reason)).toEqual(["no resume PDF in the job folder", "no cover letter file in the job folder"]);
  });

  it("two resume fields are ambiguous: neither is filled", () => {
    const plan = planAttachments({ slots: [slot("jf-1", "Resume"), slot("jf-2", "Resume (second)")], materials, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review).toHaveLength(2);
    expect(plan.review[0].reason).toMatch(/more than one/);
  });

  it("only the allowlisted names are ever chosen, however many look similar", () => {
    const odd = ["Jordan-Example-Resume-Acme.pdf.bak", "resume.pdf", "Jordan-Example-Resume-A.docx", "notes.txt", "Jordan-Example-Cover-Letter-Acme.md"];
    const plan = planAttachments({ slots: [slot("jf-1", "Resume"), slot("jf-2", "Cover Letter")], materials: odd, wantCover: true });
    expect(plan.assignments).toEqual([]);
  });

  it("two resume PDFs in the folder attach nothing (the server would not call it ready either)", () => {
    const plan = planAttachments({ slots: [slot("jf-1", "Resume")], materials: [RESUME, "Jordan-Example-Resume-Other.pdf"], wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review[0].reason).toMatch(/more than one resume/);
  });
});

describe("planAttachments: a hidden field with nothing visible to go with it", () => {
  const materials = [RESUME, COVER_TXT];

  it("goes to Review and is never assigned, whatever it is called", () => {
    const plan = planAttachments({ slots: [slot("jf-1", "Resume", { hiddenNoTwin: true }), slot("jf-2", "Cover Letter")], materials, wantCover: true });
    expect(plan.assignments.map((a) => a.id)).toEqual(["jf-2"]);
    expect(plan.review).toEqual([{ label: "Resume", reason: "a hidden upload field with nothing visible to go with it: attach it yourself" }]);
  });

  it("does not count towards the two-of-a-kind rule: the visible one is still filled", () => {
    const plan = planAttachments({ slots: [slot("jf-1", "Resume", { hiddenNoTwin: true }), slot("jf-2", "Resume/CV")], materials, wantCover: true });
    expect(plan.assignments.map((a) => a.id)).toEqual(["jf-2"]);
  });
});

describe("assignmentsFromPlan: the plan names the file, the page refusals stay", () => {
  const materials = [RESUME, COVER_PDF, COVER_TXT];
  const row = (id, file) => ({ id, widget: "file", action: "attach", source: "file", file });

  it("assignmentsFromPlan CV slot gets resume", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "Upload your thing")], rows: [row("jf-1", "resume")], materials, wantCover: true });
    expect(plan.assignments).toEqual([{ id: "jf-1", label: "Upload your thing", kind: "resume", name: RESUME }]);
    expect(plan.review).toEqual([]);
  });

  it("takes the row's real file name too, and the cover PDF", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "A"), slot("jf-2", "B")], rows: [row("jf-1", RESUME), row("jf-2", COVER_PDF)], materials, wantCover: true });
    expect(plan.assignments.map((a) => [a.id, a.kind, a.name])).toEqual([["jf-1", "resume", RESUME], ["jf-2", "cover", COVER_PDF]]);
  });

  it("none leaves slot untouched", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "Resume/CV")], rows: [], materials, wantCover: true });
    expect(plan).toEqual({ assignments: [], review: [] });
  });

  it("cover refused when wantCover false", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-2", "Cover Letter")], rows: [row("jf-2", "cover")], materials, wantCover: false });
    expect(plan.assignments).toEqual([]);
    expect(plan.review).toEqual([{ label: "Cover Letter", reason: "skipped: you chose to skip the cover letter", id: "jf-2" }]);
  });

  it("hidden twin refused", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "Resume", { hiddenNoTwin: true })], rows: [row("jf-1", "resume")], materials, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review[0].reason).toMatch(/hidden upload field/);
  });

  it("a slot that already holds a file is refused", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "Resume", { hasFile: true })], rows: [row("jf-1", "resume")], materials, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review[0].reason).toMatch(/already has a file/);
  });

  it("accept mismatch goes to review", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "Resume", { accept: ".docx" })], rows: [row("jf-1", "resume")], materials, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review[0].reason).toMatch(/does not accept/);
  });

  it("a cover row naming the PDF still gets the txt in a slot that accepts only text, as planAttachments does", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-2", "Cover Letter", { accept: ".txt" })], rows: [row("jf-2", COVER_PDF)], materials, wantCover: true });
    expect(plan.assignments).toEqual([{ id: "jf-2", label: "Cover Letter", kind: "cover", name: COVER_TXT }]);
    expect(plan.review).toEqual([]);
  });

  it("two resume PDFs in the folder are refused on the real-name path too", () => {
    const two = [RESUME, "Jordan-Example-Resume-Other.pdf", COVER_PDF];
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "Resume")], rows: [row("jf-1", RESUME)], materials: two, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review[0].reason).toMatch(/more than one resume/);
  });

  it("a row naming a file that is not among the job's files is refused", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "Resume")], rows: [row("jf-1", "Jordan-Example-Resume-Elsewhere.pdf")], materials, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review[0].reason).toBe("the planned file is not in the job folder");
  });

  it("two slots same file refused", () => {
    const plan = assignmentsFromPlan({ slots: [slot("jf-1", "A"), slot("jf-2", "B")], rows: [row("jf-1", "resume"), row("jf-2", "resume")], materials, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review).toHaveLength(2);
    expect(plan.review[0].reason).toMatch(/more than one/);
  });

  it("a file that is not an allowlisted name in the job folder is refused", () => {
    const odd = assignmentsFromPlan({ slots: [slot("jf-1", "A")], rows: [row("jf-1", "../../etc/passwd")], materials, wantCover: true });
    expect(odd.assignments).toEqual([]);
    expect(odd.review).toHaveLength(1);
    const missing = assignmentsFromPlan({ slots: [slot("jf-1", "A")], rows: [row("jf-1", "resume")], materials: ["cover.md"], wantCover: true });
    expect(missing.review[0].reason).toBe("no resume PDF in the job folder");
  });

  it("a row for a slot that is no longer on the page goes to review", () => {
    const plan = assignmentsFromPlan({ slots: [], rows: [row("jf-9", "resume")], materials, wantCover: true });
    expect(plan.assignments).toEqual([]);
    expect(plan.review).toEqual([{ label: "(file upload)", reason: "the page changed since the plan: plan again" }]);
  });
});

describe("helpers", () => {
  it("toBase64 handles bytes larger than the argument limit", () => {
    const bytes = new Uint8Array(300_000).map((_, i) => i % 251);
    const text = toBase64(bytes.buffer);
    expect(Buffer.from(text, "base64").equals(Buffer.from(bytes))).toBe(true);
  });

  it("uploadSpec gives the page the name, type, label and bytes", () => {
    const spec = uploadSpec({ name: COVER_TXT, label: "Cover Letter", buffer: new TextEncoder().encode("hi").buffer });
    expect(spec).toEqual({ name: COVER_TXT, label: "Cover Letter", type: "text/plain", base64: "aGk=" });
    expect(uploadSpec({ name: RESUME, label: "R", buffer: new ArrayBuffer(0) }).type).toBe("application/pdf");
  });
});
