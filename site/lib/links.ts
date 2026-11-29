import { TOKEN_RE } from "./scanners";
import type { Tier } from "./types";

// Owner-side links from /mc to the deployed pages. ?preview=1 keeps an owner visit out of the open and download counts.
// A value that is not a well-formed token yields null, so a bad row can never become an href.
export function pageHref(token: string): string | null {
  return TOKEN_RE.test(token) ? `/c/${token}?preview=1` : null;
}

export function pdfHref(token: string): string | null {
  return TOKEN_RE.test(token) ? `/c/${token}/resume.pdf?preview=1` : null;
}

const PREVIEW_QUERY = "?preview=1";
const CASE_PREFIX = "/c/";

type TokenRow = { id: string; link_token?: string | null };

/** job id -> relative page link, for every row whose link_token is a well-formed token. Owner rows only: tokens are secret capabilities. */
export function ownerCardLinks(rows: readonly TokenRow[]): Record<string, string> {
  const links: Record<string, string> = {};
  for (const row of rows) {
    const href = typeof row.link_token === "string" ? pageHref(row.link_token) : null;
    if (href !== null) links[row.id] = href;
  }
  return links;
}

/** An https origin with no userinfo, or null. Only the origin survives: a path or query in the setting is dropped. */
export function siteOrigin(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hostname === "") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The same links as ownerCardLinks, absolute under the site origin (the local manager has no site of its own). */
export function absoluteCardLinks(rows: readonly TokenRow[], siteUrl: string | null | undefined): Record<string, string> {
  const origin = siteOrigin(siteUrl);
  if (origin === null) return {};
  const links: Record<string, string> = {};
  for (const [id, href] of Object.entries(ownerCardLinks(rows))) links[id] = `${origin}${href}`;
  return links;
}

/**
 * The last check before an href is rendered: `/c/<token>?preview=1`, relative, or absolute on exactly the configured
 * site origin (`siteUrl`, reduced by `siteOrigin`). With no configured origin only the relative form passes, so a link
 * that carries a secret token can never point at a foreign host.
 */
export function caseLinkHref(href: string, siteUrl?: string | null): string | null {
  const absolute = href.startsWith("https://");
  if (!absolute && !href.startsWith(CASE_PREFIX)) return null;
  const origin = siteOrigin(siteUrl);
  if (absolute && origin === null) return null;
  try {
    const url = new URL(href, "https://relative.invalid");
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
    if (absolute && url.origin !== origin) return null;
    if (url.search !== PREVIEW_QUERY || url.hash !== "" || !url.pathname.startsWith(CASE_PREFIX)) return null;
    const token = url.pathname.slice(CASE_PREFIX.length);
    return TOKEN_RE.test(token) && href.endsWith(`${CASE_PREFIX}${token}${PREVIEW_QUERY}`) ? href : null;
  } catch {
    return null;
  }
}

/** Card links for a tier. `loadRows` is only called for the owner tier, so the shared tier never even reads the tokens. */
export function cardLinksFor(tier: Tier, loadRows: () => readonly TokenRow[]): Record<string, string> | undefined {
  return tier === "owner" ? ownerCardLinks(loadRows()) : undefined;
}

/** One row's absolute case-study link (the local job page), or null when there is nothing safe to link to. */
export function caseLinkFor(row: TokenRow, siteUrl: string | null | undefined): string | null {
  return absoluteCardLinks([row], siteUrl)[row.id] ?? null;
}
