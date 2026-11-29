import identity from "@/data/identity.json";
import { contactLinks, whoFrom } from "./contact";

/**
 * Whose pages these are: profile/owner.yaml through `jf export` (identity.json). Only what the public pages show (name,
 * file stem, contact lines), so no server-only guard (the PDF route's tests import it). Hosted site only: the local manager's
 * shared components take these as props, because site/data is not generated for its build.
 */
export const who = whoFrom(identity);
export const displayName = who.displayName;
export const fileStem = who.fileStem;
/** The website, LinkedIn and email links of the contact banner and footer; a link the owner left unset is not in it. */
export const CONTACT_LINKS = contactLinks(who);
