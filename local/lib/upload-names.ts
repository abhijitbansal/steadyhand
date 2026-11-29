/**
 * The names of the files a job folder may hand to an application form, for one owner file stem (profile/owner.yaml `file_stem`,
 * handed over by `jf local-data` as `owner.file_stem`). No node imports, so a client component may use it; upload-gate.ts re-exports
 * both patterns and holds the gate itself.
 */
const TAIL = "[A-Za-z0-9][A-Za-z0-9._-]{0,80}";
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const resumeUpload = (stem: string): RegExp => new RegExp(`^${escapeRegExp(stem)}-Resume-${TAIL}\\.pdf$`);
export const coverUpload = (stem: string): RegExp => new RegExp(`^${escapeRegExp(stem)}-Cover-Letter-${TAIL}\\.(pdf|txt)$`);
/** The cover letter text file a "file" record needs beside the PDF. */
export const coverTextUpload = (stem: string): RegExp => new RegExp(`^${escapeRegExp(stem)}-Cover-Letter-${TAIL}\\.txt$`);
