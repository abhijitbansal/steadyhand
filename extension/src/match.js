// match.js: which job does this tab belong to? Pure functions over the jobs list from /api/ext/jobs
// ({ id, company, title, status, apply_url, ats, urls, ... }; source_ids is not provided). An ES module, imported by the panel.
//
// matchTab tries, in this order, and returns the first level that yields exactly one job:
//   1. "apply_url": the tab URL equals the job's apply_url after normalisation
//   2. "listing":   the tab URL equals one of the job's stored posting urls after normalisation
//   3. "ats-id":    same host and same ATS job id (Greenhouse /jobs/<n> or gh_jid, Ashby/Lever UUID, Workday _R<n>)
//   4. "company":  exactly one OPEN job whose company slug is a whole host label or path segment of the tab URL
// A level that matches two or more jobs is ambiguous and stops the search with null (the panel then shows its picker).

const TRACKING_PARAM = /^(utm_.*|gh_src|source|ref|trk)$/i;
const CLOSED_STATUSES = new Set(["skip", "rejected", "withdrawn", "declined", "accepted", "ghosted"]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const WORKDAY_REQ = /_(R\d+)(?:-\d+)?(?=\/|$)/i;
const GREENHOUSE_PATH = /\/jobs\/(\d+)(?=\/|$)/;
const LEGAL_SUFFIXES = new Set(["inc", "llc", "ltd", "corp", "corporation", "co", "company", "gmbh", "plc", "limited"]);
const GENERIC_LABELS = new Set(["www", "com", "net", "org", "io", "co", "jobs", "job", "careers", "career", "apply", "boards", "board", "en", "us", "ext", "external", "app", "application"]);
const MIN_SLUG = 3;

export function parseHttp(url) {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

const trimSlashes = (path) => path.replace(/\/+$/, "");

/** A hash route (#/jobs/1, #!/jobs/1) names the page in a single-page app; any other fragment is an in-page anchor. */
const HASH_ROUTE = /^#!?\//;

/**
 * Lowercase host (the URL parser does it), no credentials or trailing slash, tracking params dropped, the rest sorted.
 * The fragment is dropped unless it is a hash route (the server keeps those too, local/lib/ext-input.ts formUrl).
 */
export function normalizeUrl(url) {
  const parsed = parseHttp(url);
  if (!parsed) return "";
  const kept = [...parsed.searchParams.entries()].filter(([key]) => !TRACKING_PARAM.test(key));
  kept.sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const query = new URLSearchParams(kept).toString();
  const route = HASH_ROUTE.test(parsed.hash) ? parsed.hash : "";
  return `${parsed.protocol}//${parsed.host}${trimSlashes(parsed.pathname)}${query ? `?${query}` : ""}${route}`;
}

/**
 * The key a manual "this tab is job X" pick is stored under: the normalised URL (no fragment, tracking params dropped,
 * the remaining query params sorted). The identifying query params stay in, so two jobs that share a path and differ
 * only by `?gh_jid=` get different keys. For a URL without a query this equals the old path-only key, so picks stored
 * that way still read; a URL with a query never falls back to a path-only pick.
 */
export const bindingKey = (url) => normalizeUrl(url);

/** The ATS job id in a URL, or null. Greenhouse: digits; Ashby and Lever: a lowercase UUID; Workday: "R" + digits. */
export function jobIdFromUrl(url) {
  const parsed = parseHttp(url);
  if (!parsed) return null;
  const ghJid = parsed.searchParams.get("gh_jid");
  if (ghJid && /^\d+$/.test(ghJid)) return ghJid;
  const uuid = parsed.pathname.match(UUID);
  if (uuid) return uuid[0].toLowerCase();
  const workday = parsed.pathname.match(WORKDAY_REQ);
  if (workday) return workday[1].toUpperCase();
  const greenhouse = parsed.pathname.match(GREENHOUSE_PATH);
  return greenhouse ? greenhouse[1] : null;
}

const jobUrls = (job) => [job.apply_url, ...(Array.isArray(job.urls) ? job.urls : [])];
const hostOf = (url) => parseHttp(url)?.host ?? "";

/**
 * The one rule for "this is LinkedIn" in the panel: the registrable label is linkedin, licdn or lnkd under any top-level name (linkedin.com,
 * linkedin.de, media.licdn.com, lnkd.in), subdomains included, one trailing dot being the same host. Fill and attach, Fill and Overwrite are off
 * there (the owner applies on the company's own page; AGENTS.md). The page scripts repeat the rule in dom.js and page.js (they cannot import this
 * file), the server in local/lib/apply-url.ts and `jf` in jobfinder/platforms.py; tests/fixtures/linkedin-hosts.json drives every copy and
 * tests/test_linkedin_host.py compares the pattern text. A `:port` after the host is ignored.
 */
export const isLinkedIn = (host) => /^(?:.*\.)?(?:linkedin|licdn|lnkd)\.(?:[a-z0-9-]{2,63}|(?:co|com|org|net|ac|gov|edu|ne|or|go|gob)\.[a-z]{2})\.?$/i.test(typeof host === "string" ? host.replace(/:\d+$/, "") : "");
export const isLinkedInUrl = (url) => {
  const parsed = parseHttp(url);
  return parsed !== null && isLinkedIn(parsed.hostname);
};

/** Slugs a company name may take in a URL: hyphenated and joined words, with and without a trailing legal suffix. */
function companySlugs(company) {
  if (typeof company !== "string") return [];
  const words = company.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) words.pop();
  const full = company.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const slugs = new Set([words.join("-"), words.join(""), full.join("-"), full.join("")]);
  return [...slugs].filter((slug) => slug.length >= MIN_SLUG && !GENERIC_LABELS.has(slug));
}

function urlTokens(parsed) {
  const segments = parsed.pathname.split("/").map((segment) => {
    try {
      return decodeURIComponent(segment).toLowerCase();
    } catch {
      return segment.toLowerCase();
    }
  });
  return new Set([...parsed.hostname.toLowerCase().split("."), ...segments].filter(Boolean));
}

const only = (matches) => (matches.length === 1 ? matches[0] : null);

export function matchTab(url, jobs) {
  const tab = normalizeUrl(url);
  if (!tab) return null;
  const list = (Array.isArray(jobs) ? jobs : []).filter((job) => job && typeof job === "object" && typeof job.id === "string");

  const byApply = list.filter((job) => normalizeUrl(job.apply_url) === tab);
  if (byApply.length) return only(byApply) && { job: byApply[0], how: "apply_url" };
  const byListing = list.filter((job) => jobUrls(job).some((candidate) => normalizeUrl(candidate) === tab));
  if (byListing.length) return only(byListing) && { job: byListing[0], how: "listing" };

  const host = hostOf(tab);
  const id = isLinkedIn(host) ? null : jobIdFromUrl(tab);
  if (id) {
    const byId = list.filter((job) => jobUrls(job).some((candidate) => hostOf(candidate) === host && jobIdFromUrl(candidate) === id));
    if (byId.length) return only(byId) && { job: byId[0], how: "ats-id" };
  }

  const tokens = urlTokens(new URL(tab));
  const open = list.filter((job) => !CLOSED_STATUSES.has(job.status) && companySlugs(job.company).some((slug) => tokens.has(slug)));
  return only(open) && { job: open[0], how: "company" };
}
