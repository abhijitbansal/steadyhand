import { findActiveLink, findDossier } from "./db";
import { TOKEN_RE } from "./scanners";

const PRIVACY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

// The built page is self-contained and makes no network requests; this adds that rule at the header level too, and lets only
// our own case page frame it.
const DIAGRAM_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-ancestors 'self'";

// The "How it works" diagram, served only to a link that is still active, so revoking a link takes the diagram with it.
// A link whose dossier hides the system section gets no diagram either.
// One 404 for every failure, like the PDF route; an embed view is not counted as an open.
export async function serveDiagram(db: D1Database, token: string, html: string): Promise<Response> {
  const link = TOKEN_RE.test(token) ? await findActiveLink(db, token) : null;
  const hidden = link ? (await findDossier(db, token))?.show_system === 0 : false;
  if (!link || hidden) {
    return new Response("Not found", { status: 404, headers: { ...PRIVACY_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  }
  return new Response(html, {
    status: 200,
    headers: { ...PRIVACY_HEADERS, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": DIAGRAM_CSP },
  });
}
