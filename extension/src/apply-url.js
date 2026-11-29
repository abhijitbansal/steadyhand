// apply-url.js: which URL the local manager's Apply button opens for a job. The extension derives it itself from the job
// list it fetched with the pair token; it never opens a URL the page supplied. The same rule lives in
// local/lib/apply-url.ts (the page uses it to decide whether the button is enabled); both run tests/fixtures/apply-url/cases.json.
//
//   1. the job's apply_url, when it is an http(s) URL without credentials (the applicant's own choice, even on LinkedIn)
//   2. else the first posting URL (job.urls) that is http(s), has no credentials and is not on LinkedIn (the shared registrable-label rule: linkedin, licdn, lnkd), opened on its
//      application form where the vendor has one (formUrl: Ashby /application, Lever /apply; others as is)
//   3. else { reason }: "linkedin-only" when the only postings are LinkedIn's, otherwise "no-url"

import { isLinkedIn, parseHttp } from "./match.js";

/** The parsed http(s) URL with a host and no credentials, else null. */
function clean(raw) {
  const parsed = parseHttp(raw);
  return parsed && parsed.hostname !== "" && parsed.username === "" && parsed.password === "" ? parsed : null;
}

// Same two rules as FORM_URL_RULES in jobfinder/apply_record.py; tests/fixtures/apply-url/cases.json drives all three copies.
const FORM_URL_RULES = [
  { hostSuffix: "ashbyhq.com", path: /^\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/, add: "/application" },
  { hostSuffix: "lever.co", path: /^\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/, add: "/apply" },
];

/** The application-form URL for a posting URL on Ashby or Lever; any other URL comes back unchanged. Query and fragment are kept; idempotent. */
export function formUrl(url) {
  const parsed = clean(url);
  if (!parsed) return url;
  const host = parsed.hostname.toLowerCase();
  const rule = FORM_URL_RULES.find((r) => (host === r.hostSuffix || host.endsWith(`.${r.hostSuffix}`)) && r.path.test(parsed.pathname));
  if (!rule) return url;
  parsed.pathname = parsed.pathname.replace(/\/$/, "") + rule.add;
  return parsed.href;
}

export function applicationUrl(job) {
  const source = job && typeof job === "object" ? job : {};
  const explicit = clean(source.apply_url);
  if (explicit) return { url: explicit.href };
  const postings = (Array.isArray(source.urls) ? source.urls : []).map(clean).filter(Boolean);
  const open = postings.find((parsed) => !isLinkedIn(parsed.hostname));
  if (open) return { url: formUrl(open.href) };
  return { reason: postings.length > 0 ? "linkedin-only" : "no-url" };
}
