// match.js: which job does this tab belong to? Pure functions over the jobs list from /api/ext/jobs
// ({ id, company, title, status, apply_url, ats, urls, ... }; source_ids is not provided). An ES module, imported by the panel.
//
// matchTab tries, in this order, and returns the first level that yields exactly one job:
//   1. "apply_url": the tab URL equals the job's apply_url after normalisation
//   2. "listing":   the tab URL equals one of the job's stored posting urls after normalisation
//   3. "ats-id":    same host (on Workday also the same tenant and site) and same ATS job id (Greenhouse /jobs/<n> or gh_jid, Ashby/Lever UUID, Workday _R<n>, _JR<n>, _REQ<n>, Oracle /sites/<site>/job/<n>)
//   4. "company":  exactly one OPEN job whose company slug is a whole host label or path segment of the tab URL (never on an Oracle page
//                  when that job has an Oracle address on file)
// Oracle's own careers site and its own Cloud host count as one site (levels 3 and 4).
// titleHints is apart from matchTab: it only orders the picker and never picks a job.
// A level that matches two or more jobs is ambiguous and stops the search with null (the panel then shows its picker).

const TRACKING_PARAM = /^(utm_.*|gh_src|source|ref|trk)$/i;
const CLOSED_STATUSES = new Set(["skip", "rejected", "withdrawn", "declined", "accepted", "ghosted"]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const WORKDAY_REQ = /_(R\d+)(?:-\d+)?(?=\/|$)/i;
// Tenants number requisitions their own way (JR101558, REQ-20311, R-100234); those forms count on a Workday host only. A trailing -1 or
// -2 marks a second posting of a number of five or more digits. After a shorter one it may be a sequence within a year (JR-2024-07), so
// such an address gives no id at all.
const WORKDAY_HOST = /(^|\.)(?:myworkdayjobs|myworkdaysite|myworkday)\.com$/;
const WORKDAY_HOST_REQ = /_((?:JR|REQ|R)-?\d{5,})(?:-\d{1,2})?(?=\/|$)/i;
const WORKDAY_HOST_SHORT_REQ = /_((?:JR|REQ|R)-?\d{3,4})(?=\/|$)/i;
const LOCALE_SEGMENT = /^[a-z]{2}-[a-z]{2}$/;
const GREENHOUSE_PATH = /\/jobs\/(\d+)(?=\/|$)/;
// Oracle Recruiting Cloud: <tenant>.fa.<region>.oraclecloud.com/hcmUI/CandidateExperience/<lang>/sites/<site>/job/<n>; Oracle's own careers site drops the prefix.
const ORACLE_HOST = /(^|\.)oraclecloud\.com$|^careers\.oracle\.com$/;
const ORACLE_PATH = /\/sites\/[^/]+\/(?:job|requisitions\/preview)\/(\d+)(?=[/?;&]|$)/i;
const ORACLE_CAREERS = "careers.oracle.com";
const ORACLE_OWN_CLOUD = "eeho.fa.us2.oraclecloud.com"; // where careers.oracle.com's application form lives; its name says nothing about the company
const MIN_HINT_WORDS = 2;
const MIN_CUT_WORDS = 3;
const MAX_HINTS = 3;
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

const isOracleHost = (parsed) => parsed !== null && ORACLE_HOST.test(parsed.hostname);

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
  // The older Oracle careers address names the requisition after a plain "#": dropping it would make every job one address.
  const route = HASH_ROUTE.test(parsed.hash) || (isOracleHost(parsed) && ORACLE_PATH.test(parsed.hash)) ? parsed.hash : "";
  return `${parsed.protocol}//${parsed.host}${trimSlashes(parsed.pathname)}${query ? `?${query}` : ""}${route}`;
}

/**
 * The key a manual "this tab is job X" pick is stored under: the normalised URL (no fragment, tracking params dropped,
 * the remaining query params sorted). The identifying query params stay in, so two jobs that share a path and differ
 * only by `?gh_jid=` get different keys. For a URL without a query this equals the old path-only key, so picks stored
 * that way still read; a URL with a query never falls back to a path-only pick.
 */
export const bindingKey = (url) => normalizeUrl(url);

/** The older careers address keeps the path after "#" (/jobs/#en/sites/...), so both are read. */
const oracleIdOf = (parsed) => (isOracleHost(parsed) ? ((parsed.pathname.match(ORACLE_PATH) ?? parsed.hash.match(ORACLE_PATH))?.[1] ?? null) : null);

/** The ATS job id in a URL, or null. Greenhouse: digits; Ashby and Lever: a lowercase UUID; Workday: the requisition number ("R", "JR" or "REQ" and digits). */
export function jobIdFromUrl(url) {
  const parsed = parseHttp(url);
  if (!parsed) return null;
  const ghJid = parsed.searchParams.get("gh_jid");
  if (ghJid && /^\d+$/.test(ghJid)) return ghJid;
  const uuid = parsed.pathname.match(UUID);
  if (uuid) return uuid[0].toLowerCase();
  const workday = WORKDAY_HOST.test(parsed.hostname)
    ? (parsed.pathname.match(WORKDAY_HOST_REQ) ?? parsed.pathname.match(WORKDAY_HOST_SHORT_REQ))
    : parsed.pathname.match(WORKDAY_REQ);
  if (workday) return workday[1].toUpperCase();
  const oracle = oracleIdOf(parsed);
  if (oracle) return oracle;
  const greenhouse = parsed.pathname.match(GREENHOUSE_PATH);
  return greenhouse ? greenhouse[1] : null;
}

const jobUrls = (job) => [job.apply_url, ...(Array.isArray(job.urls) ? job.urls : [])];
const hostOf = (url) => parseHttp(url)?.host ?? "";
/**
 * The tenant and site of a Workday address: the path before /job/ or /details/, without a language part. Some Workday hosts serve many
 * companies, and each numbers its requisitions on its own, so the host alone does not say whose number it is.
 */
function workdayScope(parsed) {
  const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
  if (LOCALE_SEGMENT.test(segments[0] ?? "")) segments.shift();
  const end = segments.findIndex((segment) => segment === "job" || segment === "details");
  return (end === -1 ? segments : segments.slice(0, end)).join("/");
}

/** The place a requisition number belongs to: two names of one careers site compare equal, and a Workday host is split by tenant and site. */
const siteOf = (url) => {
  const parsed = parseHttp(url);
  if (!parsed) return "";
  if (parsed.host === ORACLE_OWN_CLOUD) return ORACLE_CAREERS;
  return WORKDAY_HOST.test(parsed.hostname) ? `${parsed.host}/${workdayScope(parsed)}` : parsed.host;
};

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
  const own = parsed.hostname === ORACLE_OWN_CLOUD ? ORACLE_CAREERS.split(".") : [];
  return new Set([...parsed.hostname.toLowerCase().split("."), ...own, ...segments].filter(Boolean));
}

const only = (matches) => (matches.length === 1 ? matches[0] : null);

/**
 * An Oracle page and a job with an Oracle address on file, when no address or requisition number matched: it may well be the same
 * company's other opening, and that job's resume was written for the one on file. So the company name does not pick it, whatever
 * the page's own address shows.
 */
const mayBeOtherOpening = (tab, job) => isOracleHost(parseHttp(tab)) && jobUrls(job).some((candidate) => isOracleHost(parseHttp(candidate)));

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
    const site = siteOf(tab);
    const byId = list.filter((job) => jobUrls(job).some((candidate) => siteOf(candidate) === site && jobIdFromUrl(candidate) === id));
    if (byId.length) return only(byId) && { job: byId[0], how: "ats-id" };
  }

  const tokens = urlTokens(new URL(tab));
  const open = list.filter((job) => !CLOSED_STATUSES.has(job.status) && companySlugs(job.company).some((slug) => tokens.has(slug)));
  return only(open) && !mayBeOtherOpening(tab, open[0]) ? { job: open[0], how: "company" } : null;
}

const wordsOf = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The text before each ellipsis, from the last separator on: a title the page cut short. Its last word may be half a word. */
function cutTitles(pageTitle) {
  return pageTitle.split(/…|\.{3}/).slice(0, -1).map((part) => wordsOf(part.split("|").pop())).filter((words) => words.length >= MIN_CUT_WORDS);
}

const startsAs = (full, cut) => cut.length <= full.length && cut.every((word, i) => (i === cut.length - 1 ? full[i].startsWith(word) : full[i] === word));

/**
 * The open jobs whose title the tab's title shows, at most three. A hint for the picker only: a title is not proof of which requisition
 * a page is, so the applicant still picks.
 */
export function titleHints(pageTitle, jobs) {
  if (typeof pageTitle !== "string") return [];
  const page = ` ${wordsOf(pageTitle).join(" ")} `;
  const cuts = cutTitles(pageTitle);
  return (Array.isArray(jobs) ? jobs : []).filter((job) => {
    if (!job || typeof job.title !== "string" || CLOSED_STATUSES.has(job.status)) return false;
    const title = wordsOf(job.title);
    if (title.length < MIN_HINT_WORDS) return false;
    return page.includes(` ${title.join(" ")} `) || cuts.some((cut) => startsAs(title, cut));
  }).slice(0, MAX_HINTS);
}
