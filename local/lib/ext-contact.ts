import { sharedState } from "./shared-state";

/**
 * When the extension last reached an `ext` route with the right pair token, kept in memory for the Doctor's `extension` check. It is one
 * value for the whole server process (see shared-state.ts) and starts empty: a restart forgets it.
 */
const lastContact = () => sharedState<{ at: string | null }>("ext-last-contact", () => ({ at: null }));

/** Called by `serve` after the pair-token check passed. `null` forgets the contact (tests). */
export function recordExtContact(at: Date | null = new Date()): void {
  lastContact().at = at === null ? null : at.toISOString();
}

/** The ISO time of the last contact since this server started, or null. */
export const lastExtContact = (): string | null => lastContact().at;
