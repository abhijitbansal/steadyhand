import { DRAFT_COMPLETE, isDraftComplete, siteIsOn } from "./documents-copy";
import type { LocalData, LocalJob } from "./types";

/** What the job page hands the Documents step, from the job and the site state in `jf local-data`. Pure, so a test can run it with `site_on: false`. */
export interface DocumentsSiteView {
  siteOn: boolean;
  /** Approve is offered: all six draft files, or the four a site-off run writes. */
  draftReady: boolean;
  /** Every draft file that exists in the folder, an old case.yaml included. */
  draftFiles: string[];
  /** The job has a case-study link of this workspace: never with the site off, whatever links.yaml still holds. */
  hasLink: boolean;
  /** The page should ask whether the link is live: a tailored job with a link, site on. */
  checkLive: boolean;
}

export function documentsSiteView(job: Pick<LocalJob, "status" | "materials" | "link_token">, data: Pick<LocalData, "site_on" | "site_url">): DocumentsSiteView {
  const siteOn = siteIsOn(data);
  const hasLink = siteOn && job.link_token !== null;
  return {
    siteOn,
    draftReady: isDraftComplete(job.materials, siteOn),
    draftFiles: DRAFT_COMPLETE.filter((name) => job.materials.includes(name)),
    hasLink,
    checkLive: hasLink && job.status === "tailored" && Boolean(job.link_token),
  };
}
