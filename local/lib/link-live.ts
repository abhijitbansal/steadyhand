import { createHash } from "node:crypto";

/** What the live check needs from a response; the real `fetch` satisfies it. */
export type FetchLike = (
  url: string,
  init: { method: "HEAD"; redirect: "manual"; signal: AbortSignal },
) => Promise<{ status: number; headers: { get(name: string): string | null } }>;

export interface LinkLive {
  live: boolean;
  /** Short plain text for the owner. Never contains the token. */
  reason: string;
}

/** What "Check again" answers when the case-study site is off (`site_on` false): there is no link to check, so nothing is requested. */
export const SITE_OFF_LIVE: LinkLive = { live: false, reason: "the case-study site is off" };

export interface LinkLiveOptions {
  fetchImpl?: FetchLike;
  now?: () => number;
  /** Bypass the cache ("Check again"). */
  force?: boolean;
}

const CACHE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 8_000;
// Mirrors TOKEN_RE in jobfinder/linktokens.py: what the site serves under /c/<token>.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{22,64}$/;
const OK = 200;

const cache = new Map<string, { at: number; result: LinkLive }>();
const inflight = new Map<string, Promise<LinkLive>>();

/** Tests reset the cache between cases. */
export function resetLinkLiveCache(): void {
  cache.clear();
  inflight.clear();
}

function origin(siteUrl: string): string | null {
  try {
    const url = new URL(siteUrl);
    return url.protocol === "https:" ? url.origin : null; // the deployed site is https; a plain-http address is never probed
  } catch {
    return null;
  }
}

async function head(fetchImpl: FetchLike, url: string): Promise<{ status: number; type: string | null } | null> {
  try {
    const res = await fetchImpl(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    return { status: res.status, type: res.headers.get("content-type") };
  } catch {
    return null; // the error text can carry the URL, which carries the token: never forwarded
  }
}

async function probe(site: string, token: string, fetchImpl: FetchLike): Promise<LinkLive> {
  const base = `${site}/c/${token}`;
  const [page, pdf] = await Promise.all([head(fetchImpl, `${base}?preview=1`), head(fetchImpl, `${base}/resume.pdf?preview=1`)]);
  if (page === null || pdf === null) return { live: false, reason: "could not reach the site" };
  if (page.status !== OK) return { live: false, reason: `case-study page not live (HTTP ${page.status})` };
  if (pdf.status !== OK) return { live: false, reason: `resume PDF not live (HTTP ${pdf.status})` };
  if (pdf.type !== null && !pdf.type.toLowerCase().startsWith("application/pdf")) return { live: false, reason: "resume PDF not live (wrong content type)" };
  return { live: true, reason: "live" };
}

/**
 * AGENTS.md link lifecycle step 4: both `…/c/<token>?preview=1` and `…/c/<token>/resume.pdf?preview=1` must answer 200
 * before anything carrying the URL is uploaded. Two HEAD requests, cached 60 s per token; `force` bypasses the cache.
 */
export async function checkLinkLive(input: { siteUrl: string | null; token: string | null }, opts: LinkLiveOptions = {}): Promise<LinkLive> {
  if (!input.token) return { live: false, reason: "no case-study link yet" };
  if (!input.siteUrl) return { live: false, reason: "site address unknown" };
  const site = origin(input.siteUrl);
  if (site === null) return { live: false, reason: "site address unknown" };
  if (!TOKEN_SHAPE.test(input.token)) return { live: false, reason: "case-study link is malformed" };
  const now = (opts.now ?? Date.now)();
  const key = createHash("sha256").update(`${site}\n${input.token}`).digest("hex");
  const hit = cache.get(key);
  if (!opts.force && hit && now - hit.at < CACHE_MS) return hit.result;
  const pending = !opts.force ? inflight.get(key) : undefined;
  if (pending) return pending;
  const work = probe(site, input.token, opts.fetchImpl ?? (fetch as FetchLike)).then((result) => {
    cache.set(key, { at: now, result });
    return result;
  });
  inflight.set(key, work);
  try {
    return await work;
  } finally {
    if (inflight.get(key) === work) inflight.delete(key);
  }
}
