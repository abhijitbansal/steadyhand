// How the pages name and reach the person whose workspace built them. Pure: no file is imported, so the local manager's case preview
// (which shares the case components through `@/`) can use it. The hosted site feeds it from identity.json (lib/identity.ts) and the
// manager from `jf local-data`; both come from profile/owner.yaml.

/** Whose pages these are. Every field the public pages already show; null leaves a link out. */
export interface Who {
  displayName: string;
  fileStem: string | null;
  contactEmail: string | null;
  website: string | null;
  linkedin: string | null;
}

export interface ContactLink { label: string; href: string }

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The six keys `jf export` writes to identity.json, read loosely: a missing or odd value becomes null, never a thrown error. */
export function whoFrom(raw: unknown): Who {
  const data = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    displayName: text(data.display_name) ?? "",
    fileStem: text(data.file_stem),
    contactEmail: text(data.contact_email),
    website: text(data.website),
    linkedin: text(data.linkedin),
  };
}

const HTTPS = /^https:\/\//;
// One plain address: a second `@`, a list (`,` `;`), a query or fragment (`?` `&` `#`), an escape (`%`), a space or an angle bracket would
// make the mailto: link carry more than a recipient (a bcc, a body, a second recipient). The value is owner-edited, so a link is left out, not fixed.
const PLAIN_EMAIL = /^[^\s@?&#%<>,;]+@[^\s@?&#%<>,;]+\.[A-Za-z]{2,}$/;

function websiteLabel(href: string): string {
  try {
    const url = new URL(href);
    return `${url.host.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return href.replace(HTTPS, ""); // jf validate refuses such an address; a page must still render
  }
}

/** Website, LinkedIn and email, in that order, for the contact banner and the footer. A link that is null (or not https, or an email that is not one plain address) is left out. */
export function contactLinks(who: Pick<Who, "contactEmail" | "website" | "linkedin">): ContactLink[] {
  const links: ContactLink[] = [];
  if (who.website && HTTPS.test(who.website)) links.push({ label: websiteLabel(who.website), href: who.website });
  if (who.linkedin && HTTPS.test(who.linkedin)) links.push({ label: "LinkedIn", href: who.linkedin });
  if (who.contactEmail && PLAIN_EMAIL.test(who.contactEmail)) links.push({ label: who.contactEmail, href: `mailto:${who.contactEmail}` });
  return links;
}

/** The browser tab title of every page. */
export function titleFor(name: string): string {
  return `${name} — build`;
}
