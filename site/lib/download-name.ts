export type DocKind = "resume" | "cover";

const KIND: Record<DocKind, string> = { resume: "Resume", cover: "Cover-Letter" };
const PART_MAX = 50; // keeps the whole name under 140 characters

/** Plain ASCII letters and digits joined by single hyphens: safe inside a quoted Content-Disposition filename. */
function slug(value: string | null): string {
  if (!value) return "";
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, PART_MAX)
    .replace(/-+$/, "");
}

/**
 * The name a download is saved under: "<stem>-Resume-<Company>-<Role>.pdf", or "<stem>-Resume.pdf" for a general link.
 * `stem` is the owner's file_stem from identity.json (`jf export`); it is slugged like the rest, and dropped when absent.
 */
export function downloadName(doc: DocKind, company: string | null, role: string | null, stem: string | null): string {
  const parts = [slug(stem), KIND[doc], slug(company), slug(role)].filter((p) => p !== "");
  return `${parts.join("-")}.pdf`;
}
