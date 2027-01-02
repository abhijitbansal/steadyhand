import type { LocalJob } from "./types";

/**
 * Which URL the Apply button opens for a job, and for which statuses the button shows. The extension re-derives the URL
 * itself (extension/src/apply-url.js) and never trusts one from the page; both run tests/fixtures/apply-url/cases.json.
 *
 *   1. the job's apply_url, when it is an http(s) URL without credentials (the applicant's own choice, even on LinkedIn)
 *   2. else the first posting URL (job.urls) that is http(s), has no credentials and is not on LinkedIn (the shared registrable-label rule: linkedin, licdn, lnkd), opened on its
 *      application form where the vendor has one (formUrl: Ashby /application, Lever /apply; others as is)
 *   3. else { reason }: "linkedin-only" when the only postings are LinkedIn's, otherwise "no-url"
 */
export type ApplicationUrl = { url: string } | { reason: "linkedin-only" | "no-url" };

/** Statuses before an application is submitted: found, scored, pursue, tailored. Everything later or closed hides the button. */
export const APPLYABLE_STATUSES: ReadonlySet<string> = new Set(["found", "scored", "pursue", "tailored"]);

/**
 * The one rule for "this host is LinkedIn" on the server side (ext-find.ts imports it): the registrable label is linkedin, licdn or lnkd under
 * any top-level name, subdomains included, one trailing dot being the same host. The same pattern, word for word, is LINKEDIN_HOST_PATTERN in
 * jobfinder/platforms.py and in extension/src/{match,dom,page}.js; tests/fixtures/linkedin-hosts.json drives every copy and
 * tests/test_linkedin_host.py compares the text.
 */
export const isLinkedIn = (host: string) => /^(?:.*\.)?(?:linkedin|licdn|lnkd)\.(?:[a-z0-9-]{2,63}|(?:co|com|org|net|ac|gov|edu|ne|or|go|gob)\.[a-z]{2})\.?$/i.test(host);

/** The first LinkedIn address among a job's posting links, for the applicant to open; null when there is none. */
export function linkedInPosting(urls: readonly unknown[]): string | null {
  for (const raw of urls) {
    const parsed = clean(raw);
    if (parsed && isLinkedIn(parsed.hostname)) return parsed.href;
  }
  return null;
}

function clean(raw: unknown): URL | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw.trim());
    const web = parsed.protocol === "https:" || parsed.protocol === "http:";
    return web && parsed.hostname !== "" && parsed.username === "" && parsed.password === "" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The address to put in an anchor's href, or null when the text must stay plain text. A suggested link (found by search, not yet
 * confirmed) needs https; the owner's own stored link may be http. Credentials, an empty host and every other scheme
 * (javascript:, data:, ftp:) give null.
 */
export function linkHref(raw: unknown, allowHttp: boolean): string | null {
  const parsed = clean(raw);
  if (parsed === null) return null;
  return parsed.protocol === "https:" || allowHttp ? parsed.href : null;
}

// Same two rules as FORM_URL_RULES in jobfinder/apply_record.py; tests/fixtures/apply-url/cases.json drives all three copies.
const FORM_URL_RULES: readonly { hostSuffix: string; path: RegExp; add: string }[] = [
  { hostSuffix: "ashbyhq.com", path: /^\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/, add: "/application" },
  { hostSuffix: "lever.co", path: /^\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/, add: "/apply" },
];

/** The application-form URL for a posting URL on Ashby or Lever; any other URL comes back unchanged. Query and fragment are kept; idempotent. */
export function formUrl(url: string): string {
  const parsed = clean(url);
  if (!parsed) return url;
  const host = parsed.hostname.toLowerCase();
  const rule = FORM_URL_RULES.find((r) => (host === r.hostSuffix || host.endsWith(`.${r.hostSuffix}`)) && r.path.test(parsed.pathname));
  if (!rule) return url;
  parsed.pathname = parsed.pathname.replace(/\/$/, "") + rule.add;
  return parsed.href;
}

/**
 * The addresses an apply run may open: the application form and, on Workday, the entry page for filling by hand, which is made from it (the posting alone offers three ways in). A reason when
 * there is none: a LinkedIn link, no link, or one that is not https.
 */
export function applyAddresses(job: { apply_url?: unknown; urls?: unknown }): { urls: string[] } | { reason: "linkedin" | "no-url" | "not-https" } {
  const found = applicationUrl(job);
  if ("reason" in found) return { reason: found.reason === "linkedin-only" ? "linkedin" : "no-url" };
  const form = new URL(found.url);
  if (isLinkedIn(form.hostname)) return { reason: "linkedin" };
  if (form.protocol !== "https:") return { reason: "not-https" };
  form.hash = "";
  const urls = [form.href];
  if (/(?:^|\.)myworkdayjobs\.com$/i.test(form.hostname)) urls.push(`${form.origin}${form.pathname.replace(/\/apply(?:\/[A-Za-z]*)?\/?$/, "").replace(/\/$/, "")}/apply/applyManually`);
  return { urls: [...new Set(urls)] };
}

export function applicationUrl(job: { apply_url?: unknown; urls?: unknown }): ApplicationUrl {
  const explicit = clean(job.apply_url);
  if (explicit) return { url: explicit.href };
  const postings = (Array.isArray(job.urls) ? job.urls : []).map(clean).filter((u): u is URL => u !== null);
  const open = postings.find((parsed) => !isLinkedIn(parsed.hostname));
  if (open) return { url: formUrl(open.href) };
  return { reason: postings.length > 0 ? "linkedin-only" : "no-url" };
}

/** Why Apply with Claude is off for this job, or null. The manager checks more when it starts (the case-study link, the files themselves), and the panel shows its sentence. */
export function runBlocked(job: Pick<LocalJob, "status" | "record_missing_no_cover" | "apply_url" | "urls">): string | null {
  if (job.status !== "tailored" || job.record_missing_no_cover.length > 0) return "Claude can apply once this job's documents are approved.";
  const found = applicationUrl(job);
  if ("reason" in found) return "Claude needs the company's own application link. Save it below first.";
  const { protocol, hostname } = new URL(found.url);
  return protocol === "https:" && !isLinkedIn(hostname) ? null : "Claude needs an https link to the company's own application form. Change the link below first.";
}
