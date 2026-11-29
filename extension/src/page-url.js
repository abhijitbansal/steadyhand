// page-url.js: the address the panel sends for "Add this page as a job", and compares with the listed results. It is the tab's own
// address from Chrome (never one the page supplies), normalised (match.js), with every token-like query item dropped, in the query
// and in the query of a hash route. This repeats `withoutTokenParams` in local/lib/link-tokens.ts (the server strips again, whatever
// it is sent); safety.test.js runs both on one table of addresses.

import { normalizeUrl } from "./match.js";

const TOKEN_RUN = /[A-Za-z0-9_-]{20,}/;
const JOB_ID_VALUE = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
// Parameter names that carry a job or requisition id, compared lower-case without "-" or "_". Their value is kept however long it is.
const JOB_ID_NAMES = new Set(["ghjid", "jid", "jobid", "jobreqid", "reqid", "requisitionid", "requisition", "jr", "jobnumber", "reqnumber"]);
const HASH_ROUTE = /^#!?\//;

function decoded(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw; // a malformed escape: judge the raw text
  }
}

function keepsItem(item) {
  const at = item.indexOf("=");
  if (at < 0) return !TOKEN_RUN.test(decoded(item));
  const name = decoded(item.slice(0, at)).toLowerCase().replace(/[-_]/g, "");
  const value = decoded(item.slice(at + 1));
  return JOB_ID_NAMES.has(name) || JOB_ID_VALUE.test(value) || !TOKEN_RUN.test(value);
}

const withoutTokenItems = (query) => query.split("&").filter(keepsItem).join("&");

/** The tab address with token-like query items dropped (a job id stays). */
export function withoutTokenParams(href) {
  const parsed = new URL(href);
  if (parsed.search !== "") parsed.search = withoutTokenItems(parsed.search.slice(1));
  const route = HASH_ROUTE.test(parsed.hash) ? parsed.hash.indexOf("?") : -1;
  if (route >= 0) {
    const kept = withoutTokenItems(parsed.hash.slice(route + 1));
    parsed.hash = kept === "" ? parsed.hash.slice(1, route) : `${parsed.hash.slice(1, route)}?${kept}`;
  }
  return parsed.href;
}

/** The address of a tab as the panel sends it and compares it: "" for anything that is not http(s). */
export function pageAddress(url) {
  const normal = normalizeUrl(url);
  return normal === "" ? "" : withoutTokenParams(normal);
}
