import { linkHref } from "@local/lib/apply-url";
import { LINKEDIN_APPLY_HINT } from "@local/lib/documents-copy";

/** The way to the company page when a search did not give it: the applicant presses Apply on LinkedIn. No Claude run opens LinkedIn. */
export function LinkedInHint({ posting }: { posting?: string | null }) {
  const href = posting ? linkHref(posting, false) : null;
  return (
    <span className="lm-linkedin-hint" data-testid="linkedin-hint">
      {LINKEDIN_APPLY_HINT}
      {href !== null && <> <a className="lm-wrap" href={href} target="_blank" rel="noopener noreferrer">Open the LinkedIn posting</a></>}
    </span>
  );
}
