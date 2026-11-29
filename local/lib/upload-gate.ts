import { lstat, open, stat } from "node:fs/promises";
import path from "node:path";
import type { LocalData, LocalJob } from "./types";
import { MERGE_REMINDER } from "./documents-copy";
import { resolveMaterial } from "./files";
import { checkLinkLive } from "./link-live";
import { coverUpload, resumeUpload } from "./upload-names";

/**
 * The only files the extension may take from a job folder to put in an application form (owner ruling 2026-10-25):
 * the resume PDF and the cover letter (PDF or text), under the names `jf tailor-finalize` and `jf cover-pdf` write.
 * Nothing else in the folder (cover.md, resume.html, claims.md, jd.md, fields.yaml, job.md ...) ever matches.
 * The names start with the owner's file stem (profile/owner.yaml `file_stem`, handed over by `jf local-data` as
 * `owner.file_stem`); with no owner file nothing is an upload name.
 */
export { coverUpload, resumeUpload };
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export type UploadRefusal = { status: number; body: { error: string; code: string; missing?: string[] } };

export const isUploadName = (name: string, stem: string | null): boolean =>
  stem !== null && (resumeUpload(stem).test(name) || coverUpload(stem).test(name));

/**
 * A resume or cover name for any valid stem (the shape `jobfinder/owner.py` FILE_STEM accepts): the purpose-required check
 * here, and the extension's own patterns (it never sees the stem; this server is the exact gate). The extension's
 * safety.test.js and attach-hardening.test.js read these two literals, so keep them literal.
 */
export const RESUME_SHAPE = /^(?!(?:Resume|Cover|Letter)-)[A-Z][A-Za-z0-9]*(?:-(?!(?:Resume|Cover|Letter)-)[A-Za-z0-9]+){0,5}?-Resume-[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.pdf$/;
export const COVER_SHAPE = /^(?!(?:Resume|Cover|Letter)-)[A-Z][A-Za-z0-9]*(?:-(?!(?:Resume|Cover|Letter)-)[A-Za-z0-9]+){0,5}?-Cover-Letter-[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(pdf|txt)$/;
export const looksLikeUploadName = (name: string): boolean => RESUME_SHAPE.test(name) || COVER_SHAPE.test(name);

const refuse = (status: number, code: string, error: string, missing?: string[]): UploadRefusal => ({
  status, body: { error, code, ...(missing ? { missing } : {}) },
});

/**
 * Whether this job's file may be handed to the panel to attach, or the refusal to show. This is a protocol guard for the
 * panel's attach flow (`purpose=upload` gets these checks, `purpose=view` does not): it is not a defence against a
 * malicious paired client, which can read the same files with `purpose=view`. Order: the status, the record readiness (the resume PDF and
 * the support files; a missing cover alone does not stop the resume), then AGENTS.md link lifecycle step 4: nothing that
 * carries the case-study URL goes out until both preview URLs answer 200. With the site off (`site_on` false, from `site_url: null`
 * in owner.yaml) there is no link and the third check is skipped; the first two still apply. `site_url` null alone does not
 * mean off: `jf local-data` also sends it when the site is on and no company link is active, and then the check must refuse.
 */
export async function uploadRefusal(
  entry: Pick<LocalJob,"status" | "record_missing_no_cover" | "link_token">,
  site: Pick<LocalData, "site_url" | "site_on">,
): Promise<UploadRefusal | null> {
  if (entry.status !== "tailored") return refuse(409, "not-tailored", `This job is "${entry.status}", not tailored. Approve its documents first.`);
  if (entry.record_missing_no_cover.length > 0) {
    return refuse(409, "not-ready", "The documents are not ready for this job.", entry.record_missing_no_cover.slice(0, 10));
  }
  if (site.site_on === false) return null; // site off (`site_url: null` in owner.yaml): no case-study link exists, so there is none to be live
  const live = await checkLinkLive({ siteUrl: site.site_url ?? null, token: entry.link_token ?? null });
  if (!live.live) return refuse(409, "link-not-live", `The case-study link is not live yet (${live.reason}). ${MERGE_REMINDER}`);
  return null;
}

export type FileProblem = "missing" | "too-large" | "unreadable" | "not-pdf" | "link";

const PDF_MAGIC = "%PDF-";

async function startsWithPdfMagic(file: string): Promise<boolean> {
  const handle = await open(file, "r");
  try {
    const head = Buffer.alloc(PDF_MAGIC.length);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return bytesRead === head.length && head.toString("latin1") === PDF_MAGIC;
  } finally {
    await handle.close();
  }
}

/**
 * What stops this file from being attached, or null when it is clear. It must be a regular file (not a symlink, even one
 * that stays inside the job folder), within the size cap, and a `.pdf` must start with the PDF magic bytes. Anything
 * that cannot be checked is refused (fail closed). "missing" is the caller's own 404 path.
 */
export async function uploadFileProblem(root: string, job: string, name: string, listed: readonly string[]): Promise<FileProblem | null> {
  // The link check comes first: resolveMaterial refuses a symlink too, but it answers "missing", and a link is a distinct reason.
  if (listed.includes(name) && (await lstat(path.join(root, "tracker", "jobs", job, name)).catch(() => null))?.isSymbolicLink()) return "link";
  const file = await resolveMaterial(root, job, name, listed);
  if (file === null) return "missing";
  try {
    if (path.basename(file) !== name) return "link"; // the file asked for is not the file that resolved
    const info = await stat(file);
    if (!info.isFile()) return "unreadable";
    if (info.size > MAX_UPLOAD_BYTES) return "too-large";
    if (name.toLowerCase().endsWith(".pdf") && !(await startsWithPdfMagic(file))) return "not-pdf";
    return null;
  } catch {
    return "unreadable";
  }
}
