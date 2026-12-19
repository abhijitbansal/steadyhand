"use client";

import { useState, type ReactNode } from "react";
import { LinkForm } from "@local/components/ActionForms";
import { FindLinkButton, type FindLinkProps } from "@local/components/FindLinkButton";
import { useScope } from "@local/components/action-scope";
import { applicationUrl, linkHref, linkedInPosting } from "@local/lib/apply-url";
import type { PanelJob } from "@local/lib/view";

export type ApplicationLinkJob = PanelJob & { urls: string[]; /** `jf local-data` left a posting or suggested link out. */ links_withheld?: boolean };

/** Where the stored link came from; the keys are `APPLY_URL_SOURCES` (jobfinder/model.py). */
export const ORIGIN_TEXT: Record<string, string> = {
  posting: "from the posting",
  submission: "recorded at submission",
  owner: "set by you",
  extension: "saved by the browser panel",
  search: "found by search, confirmed by you",
};
/** A link stored before the origin was recorded: never claimed as the owner's. */
export const UNKNOWN_ORIGIN = "unknown origin";
const FROM_POSTING = ORIGIN_TEXT.posting;

const LINKEDIN_ONLY_PROMPT = "This job was found through LinkedIn only. Paste the company's application link. To get it, open the posting link above, press Apply on LinkedIn, and copy the address of the company page that opens.";
const NO_URL_PROMPT = "No application link is on file. Paste the company's application link.";

/** The link the Apply button will open and its origin, by the same rule the button uses. */
function opened(job: ApplicationLinkJob): { url: string; origin: string } | null {
  const stored = applicationUrl({ apply_url: job.apply_url });
  if ("url" in stored) return { url: stored.url, origin: (job.apply_url_source && ORIGIN_TEXT[job.apply_url_source]) || UNKNOWN_ORIGIN };
  const derived = applicationUrl({ urls: job.urls });
  return "url" in derived ? { url: derived.url, origin: FROM_POSTING } : null;
}

/** An address as a new-tab link when it is a safe web address (https, or http when `allowHttp`); anything else stays plain text. */
function TabLink({ url, allowHttp, testId }: { url: string; allowHttp: boolean; testId: string }) {
  const href = linkHref(url, allowHttp);
  if (href === null) return <span className="lm-wrap">{url}</span>;
  return <a className="lm-wrap" data-testid={testId} href={href} target="_blank" rel="noopener noreferrer">{url}</a>;
}

export interface ApplicationLinkViewProps {
  job: ApplicationLinkJob;
  pending: boolean;
  /** Whether the "Change link" form is open. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  /** The form that saves a link (a `LinkForm`); passed in so the view holds no hook. */
  form: ReactNode;
  /** Present when a link search could be offered (the job page passes it for a LinkedIn-only job). */
  findLink?: FindLinkProps;
}

const WITHHELD_NOTE = "A posting link was withheld because it holds text the exports refuse.";
const LINKEDIN_NOTE = "All the posting links are on LinkedIn. Claude can look for the company's own application page.";

/** Presentation only, so a test can render each state and reach the handlers. */
export function ApplicationLinkView({ job, pending, open, onOpenChange, onConfirm, form, findLink }: ApplicationLinkViewProps) {
  const link = opened(job);
  const suggestion = job.apply_url === null || job.apply_url === "" ? job.apply_url_suggested : null;
  return (
    <div className="lm-apply-link" data-testid="application-link">
      {link && (
        <p data-testid="application-link-open">
          Apply opens: <TabLink url={link.url} allowHttp testId="application-link-open-link" />{" "}
          <span className="muted" data-testid="application-link-origin">{link.origin}</span>
        </p>
      )}
      {suggestion && (
        <div className="lm-apply-missing" role="note" data-testid="application-link-suggestion">
          <p>Found by search, please check</p>
          <p><TabLink url={suggestion} allowHttp={false} testId="application-link-suggested-link" /></p>
          <div className="lm-stage-menu">
            <button type="button" disabled={pending} onClick={onConfirm}>Confirm</button>
            <button type="button" disabled={pending} onClick={() => onOpenChange(true)}>Change</button>
          </div>
        </div>
      )}
      {job.links_withheld === true && <p className="muted lm-hint" data-testid="application-link-withheld">{WITHHELD_NOTE}</p>}
      {findLink && !link && job.urls.length > 0 && (
        <div data-testid="application-find-link">
          <p className="muted lm-hint">{LINKEDIN_NOTE}</p>
          <FindLinkButton {...findLink} job={job.id} suggested={Boolean(suggestion) || job.links_withheld === true} posting={linkedInPosting(job.urls)} />
        </div>
      )}
      <details className="lm-change" open={open} onToggle={(e) => onOpenChange(e.currentTarget.open)}>
        <summary>Change link</summary>
        {form}
      </details>
    </div>
  );
}

/** Why the form has to open: the posting links are all LinkedIn, or there are none. Null when a link already opens. */
function promptFor(job: ApplicationLinkJob): string | undefined {
  if (opened(job)) return undefined;
  return job.urls.length > 0 ? LINKEDIN_ONLY_PROMPT : NO_URL_PROMPT;
}

/**
 * The Application section's link: what Apply opens, where it came from, a search suggestion to confirm, and the form to change it.
 * Sits inside an ActionScope. Confirm sends the job id only; the server reads the stored suggestion.
 */
export function ApplicationLink({ job, findLink }: { job: ApplicationLinkJob; findLink?: FindLinkProps }) {
  const { pending, send } = useScope();
  const prompt = promptFor(job);
  const [open, setOpen] = useState(prompt !== undefined);
  return (
    <ApplicationLinkView
      job={job} pending={pending} open={open} onOpenChange={setOpen} findLink={findLink}
      onConfirm={() => void send({ action: "confirm-suggested-link", job: job.id })}
      form={<LinkForm job={job} prompt={prompt} suggested={job.apply_url_suggested} />}
    />
  );
}
