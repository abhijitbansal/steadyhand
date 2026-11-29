// site.js: which "site" a page belongs to, for the submission watch. Normally that is the origin. On an application-tracking
// host that serves many companies from one origin (Greenhouse, Lever, Ashby ...) the origin is shared by every employer, so
// the company is part of the site: a tab that moves from one company's posting to another's has left the watched site.
// This is the one list of those hosts. For each, how to read the company out of the address:
//   path index   the company is a path segment (jobs.lever.co/<company>/...)
//   query key    the company is a parameter (successfactors ...?company=<company>)
//   host         the company is in the host name, so the origin already tells companies apart (Workday, iCIMS, BambooHR)
// The company is kept lower-case and short. It is a public name, not an identifier of the applicant.

const MAX_TENANT = 64;

const segments = (url) => url.pathname.split("/").filter(Boolean);
const pathAt = (index) => (url) => segments(url)[index] ?? "";
const queryKey = (name) => (url) => url.searchParams.get(name) ?? "";
const fromHost = () => "";

/** Greenhouse's embedded form has no company in the path: `/embed/job_app?for=<company>`. */
const greenhouse = (url) => (pathAt(0)(url) === "embed" ? queryKey("for")(url) : pathAt(0)(url));
/** SmartRecruiters' one-click form is `/oneclick-ui/company/<Company>/...`; a posting is `/<Company>/<id>`. */
const smartrecruiters = (url) => (pathAt(0)(url) === "oneclick-ui" ? pathAt(2)(url) : pathAt(0)(url));

export const SHARED_HOSTS = [
  { name: "greenhouse", host: /(^|\.)greenhouse\.io$/, tenant: greenhouse },
  { name: "lever", host: /(^|\.)lever\.co$/, tenant: pathAt(0) },
  { name: "ashby", host: /(^|\.)ashbyhq\.com$/, tenant: pathAt(0) },
  { name: "smartrecruiters", host: /(^|\.)smartrecruiters\.com$/, tenant: smartrecruiters },
  { name: "jobvite", host: /(^|\.)jobvite\.com$/, tenant: pathAt(0) },
  { name: "rippling", host: /(^|\.)rippling\.com$/, tenant: pathAt(0) },
  { name: "successfactors", host: /(^|\.)(successfactors|sapsf)\.[a-z]+$/, tenant: queryKey("company") },
  { name: "workday", host: /(^|\.)(myworkdayjobs|myworkdaysite)\.com$/, tenant: fromHost },
  { name: "icims", host: /(^|\.)icims\.com$/, tenant: fromHost },
  { name: "bamboohr", host: /(^|\.)bamboohr\.com$/, tenant: fromHost },
];

/** { origin, tenant } for an http(s) address, or null for anything else. `tenant` is "" off the shared hosts. */
export function siteOf(address) {
  let url;
  try {
    url = new URL(String(address).trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const shared = SHARED_HOSTS.find((entry) => entry.host.test(url.hostname));
  const tenant = shared ? shared.tenant(url).toLowerCase().slice(0, MAX_TENANT) : "";
  return { origin: url.origin, tenant };
}

export const sameSite = (a, b) => a !== null && b !== null && a.origin === b.origin && a.tenant === b.tenant;
