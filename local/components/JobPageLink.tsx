import { applicationUrl } from "@local/lib/apply-url";

export interface JobPageLinkProps {
  job: { apply_url?: unknown; urls?: unknown };
  company: string;
}

/**
 * The job's own page, in a new tab, so the applicant can open the extension's panel there. Uses the Apply button's rule, so it never
 * offers a LinkedIn posting the applicant did not choose, and shows nothing when no usable link is on file.
 */
export function JobPageLink({ job, company }: JobPageLinkProps) {
  const target = applicationUrl(job);
  if (!("url" in target)) return null;
  return (
    <a className="case-link" href={target.url} target="_blank" rel="noopener noreferrer" aria-label={`Job page for ${company} (opens in a new tab)`}>Job page</a>
  );
}
