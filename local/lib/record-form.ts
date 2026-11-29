/**
 * The manager's Record application form: its state, its checks and its one request. No node imports, so a client component may use
 * it. The body it builds names files by their own names and carries typed answers; the server (record-route.ts) builds the record rows.
 */
import { applicationUrl } from "./apply-url";
import { ATS_VENDORS } from "./field-enums";
import { failureLines, type Post } from "./find-client";
import { coverTextUpload, coverUpload, resumeUpload } from "./upload-names";

/**
 * The upload gate's patterns for the owner's file stem (`owner.file_stem` from `jf local-data`; upload-names.ts holds them, upload-gate.ts
 * re-exports them). With no owner file (`stem` null) no name matches.
 */
const names = (materials: readonly string[], pattern: (stem: string) => RegExp, stem: string | null): string[] => {
  if (stem === null) return [];
  const re = pattern(stem);
  return materials.filter((name) => re.test(name));
};

/** Mirrors MAX_ANSWERS in record-route.ts. */
export const MAX_RECORD_ANSWERS = 20;

export type Answer = { label: string; value: string };
export type RecordForm = {
  resume: string;
  /** A cover letter file name, or `pasted` or `none`. */
  cover: string;
  method: string;
  ats: string;
  formUrl: string;
  answers: Answer[];
  confirmed: boolean;
};

/** The job fields the form reads: no token, no text beyond file names and addresses the job page already carries. */
export type RecordJob = { id: string; status: string; materials: readonly string[]; ats: string | null; apply_url?: unknown; urls?: unknown };

export type CoverChoice = { value: string; label: string; disabled: boolean };

/** The job's cover files (offered only when the folder also holds the cover .txt, as the record's readiness check requires), then pasted, then none. */
export function coverChoices(materials: readonly string[], stem: string | null): CoverChoice[] {
  const hasText = names(materials, coverTextUpload, stem).length > 0;
  return [
    ...names(materials, coverUpload, stem).map((name) => ({ value: name, label: name, disabled: !hasText })),
    { value: "pasted", label: "Pasted into the form", disabled: false },
    { value: "none", label: "No cover letter", disabled: false },
  ];
}

export const resumeFiles = (materials: readonly string[], stem: string | null): string[] => names(materials, resumeUpload, stem);

/** The job's approved resume PDF: the first name the upload gate (and so Show in Finder) accepts, else null. */
export const finalResume = (materials: readonly string[], stem: string | null): string | null => resumeFiles(materials, stem)[0] ?? null;

/** The job's approved cover letter PDF, under the same gate pattern. */
export const finalCoverPdf = (materials: readonly string[], stem: string | null): string | null =>
  names(materials, coverUpload, stem).find((name) => name.endsWith(".pdf")) ?? null;

export function initialForm(job: RecordJob, enums: { apply_methods: readonly string[] }, stem: string | null): RecordForm {
  const files = coverChoices(job.materials, stem).filter((c) => !c.disabled && c.value !== "pasted" && c.value !== "none");
  const address = applicationUrl(job);
  return {
    resume: resumeFiles(job.materials, stem)[0] ?? "",
    cover: (files.find((c) => c.value.endsWith(".pdf")) ?? files[0])?.value ?? "none",
    method: enums.apply_methods.includes("ats") ? "ats" : (enums.apply_methods[0] ?? ""),
    ats: (ATS_VENDORS as readonly string[]).includes(job.ats ?? "") ? (job.ats as string) : "custom",
    formUrl: "url" in address ? address.url : "",
    answers: [],
    confirmed: false,
  };
}

const blank = (a: Answer) => a.label.trim() === "" && a.value.trim() === "";
const half = (a: Answer) => !blank(a) && (a.label.trim() === "" || a.value.trim() === "");

/** The button is on once the box is ticked, a resume and an address are set, and no typed answer is half filled. */
export function canRecord(form: RecordForm): boolean {
  if (!form.confirmed || form.resume === "" || form.formUrl.trim() === "" || form.method === "") return false;
  return form.answers.length <= MAX_RECORD_ANSWERS && !form.answers.some(half);
}

export function recordBody(job: string, form: RecordForm): Record<string, unknown> {
  const mode = form.cover === "pasted" || form.cover === "none" ? form.cover : "file";
  const answers = form.answers.filter((a) => !blank(a));
  return {
    job, method: form.method, ats: form.ats, cover: mode, form_url: form.formUrl.trim(), resume: form.resume,
    ...(mode === "file" ? { cover_file: form.cover } : {}),
    ...(answers.length > 0 ? { answers } : {}),
    confirm: true,
  };
}

export type RecordOutcome = { tone: "ok" | "warn" | "error"; text: string[]; missing?: string[]; done: boolean };

const FAILED = "That did not go through. Nothing was recorded; reload to check.";

/** Send the record and turn the answer into what the page shows. `done` is true only when jf recorded it. */
export async function submitRecord(post: Post, csrf: string, body: Record<string, unknown>): Promise<RecordOutcome> {
  let res;
  try {
    res = await post("/api/record", csrf, body);
  } catch {
    return { tone: "error", text: [FAILED], done: false };
  }
  const lines = Array.isArray(res.body.lines) ? res.body.lines.filter((l): l is string => typeof l === "string") : [];
  if (res.status === 200 && res.body.ok === true) {
    if (res.body.validate === 0) return { tone: "ok", text: ["Recorded.", ...lines], done: true };
    return { tone: "warn", text: ["Recorded, but jf validate reported problems. Run `uv run jf validate` before you commit.", ...lines], done: true };
  }
  if (res.status === 409 && Array.isArray(res.body.missing)) {
    return { tone: "error", text: ["The job folder is not ready to record yet. Still missing:"], missing: res.body.missing.filter((m): m is string => typeof m === "string"), done: false };
  }
  return { tone: "error", text: failureLines(res.body), done: false };
}
