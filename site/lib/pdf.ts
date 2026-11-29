import { activePdf, findActiveLink, recordOpen } from "./db";
import { downloadName, type DocKind } from "./download-name";
import { fileStem } from "./identity";
import { TOKEN_RE, classifyOpen } from "./scanners";

const PRIVACY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

/** `filename` comes from downloadName: ASCII letters, digits and hyphens only, so it needs no escaping. */
export function pdfHeaders(filename: string) {
  return { ...PRIVACY_HEADERS, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"` } as const;
}

export const NOT_FOUND_HEADERS = { ...PRIVACY_HEADERS, "Content-Type": "text/plain; charset=utf-8" } as const;

export interface PdfDeps {
  db: D1Database;
  docs: R2Bucket;
  waitUntil: (promise: Promise<unknown>) => void;
}

export interface PdfRequest {
  token: string;
  preview: boolean;
  ua: string | null;
  asn: number | null;
  country: string | null;
  ip?: string | null;
  /** Which document: the resume (default) or the cover letter. */
  doc?: DocKind;
}

// One 404 for every failure, so a caller cannot tell "revoked" from "unknown" from "object missing".
function notFound(): Response {
  return new Response("Not found", { status: 404, headers: NOT_FOUND_HEADERS });
}

export async function servePdf(deps: PdfDeps, req: PdfRequest): Promise<Response> {
  if (!TOKEN_RE.test(req.token)) return notFound();
  const link = await findActiveLink(deps.db, req.token); // a D1 failure throws: never serve without revocation state
  if (!link) return notFound();
  const doc = req.doc ?? "resume";
  const pdf = await activePdf(deps.db, req.token, doc);
  if (!pdf && doc === "cover") return notFound(); // a link without a cover PDF: no error to log
  const object = pdf ? await deps.docs.get(pdf.key) : null;
  if (!object) {
    console.error("pdf object missing for an active link"); // never the token or the key
    return notFound();
  }
  if (!req.preview) {
    const cls = classifyOpen({ ua: req.ua, asn: req.asn });
    deps.waitUntil(
      recordOpen(deps.db, { token: req.token, ua: req.ua, asn: req.asn, country: req.country, cls, event: "pdf", ip: req.ip ?? null }).catch((error) =>
        console.error(`pdf log failed: ${(error as Error).message}`),
      ),
    );
  }
  return new Response(object.body, { status: 200, headers: pdfHeaders(downloadName(doc, pdf!.company, pdf!.role, fileStem)) });
}
