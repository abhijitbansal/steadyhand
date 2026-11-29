import { looksLikeToken } from "./jf";

const JOB_ID_VALUE = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
// Parameter names that carry a job or requisition id, compared lower-case without "-" or "_". Their value is kept however long it is.
const JOB_ID_NAMES: ReadonlySet<string> = new Set(["ghjid", "jid", "jobid", "jobreqid", "reqid", "requisitionid", "requisition", "jr", "jobnumber", "reqnumber"]);

function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw; // a malformed escape: judge the raw text
  }
}

function keepsItem(item: string): boolean {
  const at = item.indexOf("=");
  if (at < 0) return !looksLikeToken(decoded(item));
  const name = decoded(item.slice(0, at)).toLowerCase().replace(/[-_]/g, "");
  const value = decoded(item.slice(at + 1));
  return JOB_ID_NAMES.has(name) || JOB_ID_VALUE.test(value) || !looksLikeToken(value);
}

const withoutTokenItems = (query: string): string => query.split("&").filter(keepsItem).join("&");

/**
 * A page address read off a tab may carry a session or signature token in its query, or in the query of a hash route
 * (`#/apply?token=...`). Drop every item that looks like one (a value, or a bare item with no `=`) before the address is
 * committed in a job.md or a record. Job ids stay: digits, a UUID, and the known job-id parameter names.
 */
export function withoutTokenParams(href: string): string {
  const parsed = new URL(href);
  if (parsed.search !== "") parsed.search = withoutTokenItems(parsed.search.slice(1));
  const route = /^#!?\//.test(parsed.hash) ? parsed.hash.indexOf("?") : -1;
  if (route >= 0) {
    const kept = withoutTokenItems(parsed.hash.slice(route + 1));
    parsed.hash = kept === "" ? parsed.hash.slice(1, route) : `${parsed.hash.slice(1, route)}?${kept}`;
  }
  return parsed.href;
}
