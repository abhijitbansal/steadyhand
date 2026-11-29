import Link from "next/link";
import { notFound } from "next/navigation";
import { caseLinkFor } from "@/lib/links";
import { ActionOutcome, ActionScope, MoreActions } from "@local/components/ActionForms";
import { AnswerBox } from "@local/components/AnswerBox";
import { ApplicationLink } from "@local/components/ApplicationLink";
import { ApplyButton } from "@local/components/ApplyButton";
import { CheckEmailPanel } from "@local/components/CheckEmailPanel";
import { DocumentsPanel } from "@local/components/DocumentsPanel";
import { JobComments } from "@local/components/JobComments";
import { JobHistory } from "@local/components/JobHistory";
import { RecordApplication } from "@local/components/RecordApplication";
import { localConfig, sessionBranch } from "@local/lib/config";
import { DRAFT_COMPLETE } from "@local/lib/documents-copy";
import { lastPanelApprove } from "@local/lib/ext-ledger";
import { finalCoverPdf, finalResume } from "@local/lib/record-form";
import { checkLinkLive } from "@local/lib/link-live";
import { availability, getRunStatus } from "@local/lib/runner";
import { FIND_LINK_STATUSES } from "@local/lib/runner-config";
import { ApplicationRecord, Facts, Materials, Messages, Reasons, Urls } from "@local/components/JobSections";
import { Section } from "@local/components/Section";
import { StageControl } from "@local/components/StageControl";
import { ValidateButton } from "@local/components/ValidateButton";
import { JobPageLink } from "@local/components/JobPageLink";
import { Timeline } from "@local/components/Timeline";
import { explain } from "@local/lib/explainers";
import { stageSummary } from "@local/lib/stages";
import { APPLYABLE_STATUSES, applicationUrl } from "@local/lib/apply-url";
import { loadView, panelJob } from "@local/lib/view";
import { isUploadName } from "@local/lib/upload-gate";

export const dynamic = "force-dynamic";

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const view = await loadView();
  const job = view.data.jobs.find((j) => j.id === id);
  if (!job) notFound();
  const caseHref = caseLinkFor(job, view.data.site_url ?? null);
  const fileStem = view.data.owner?.file_stem ?? null; // the resume and cover names this workspace sends start with it
  const application = applicationUrl(job);
  const panel = panelJob(job);
  const showApply = APPLYABLE_STATUSES.has(job.status);
  // A job whose posting links are all LinkedIn's can have a link search started from its Application section.
  const findLink = "reason" in application && application.reason === "linkedin-only" && FIND_LINK_STATUSES.includes(job.status)
    ? { csrf: view.csrf, availability: await availability("find-jobs", localConfig(), job.id, { mode: "link" }) }
    : undefined;
  // The Documents step carries the runner state and its buttons, so Generate, Approve and Check again live in one place.
  const documents = (job.status === "pursue" || job.status === "tailored") && (
    <DocumentsPanel
      csrf={view.csrf}
      jobId={job.id}
      company={job.company}
      status={job.status}
      initialRun={getRunStatus()}
      availability={await availability("tailor", localConfig(), job.id)}
      draftReady={DRAFT_COMPLETE.every((name) => job.materials.includes(name))}
      draftFiles={DRAFT_COMPLETE.filter((name) => job.materials.includes(name))}
      finalResume={finalResume(job.materials, fileStem)}
      finalCover={finalCoverPdf(job.materials, fileStem)}
      hasLink={job.link_token !== null}
      initialLinkLive={job.status === "tailored" && job.link_token ? await checkLinkLive({ siteUrl: view.data.site_url ?? null, token: job.link_token }) : null}
      branch={sessionBranch()}
      approvedViaPanel={job.status === "tailored" ? lastPanelApprove(localConfig(), job.id) : null}
    />
  );
  return (
    <main className="mc" id="main">
      <header className="page-head lm-job-head">
        <p className="eyebrow"><Link href="/">← Dashboard</Link></p>
        <h1 className="lm-wrap">{job.company}</h1>
        <p className="lm-role lm-wrap">{job.title}</p>
        <p className="lm-job-meta">
          <span className="chip" data-tone="status">{stageSummary(job.status, view.data.enums)}</span>
          {job.score !== null && <span>score <span className="row-score">{job.score}</span></span>}
          {caseHref && (
            <a className="case-link" href={caseHref} target="_blank" rel="noopener noreferrer" aria-label={`Case-study page for ${job.company}`}>Case-study page</a>
          )}
          <JobPageLink job={job} company={job.company} />
        </p>
      </header>
      <Section id="timeline" title="Timeline" hint="Where this job stands, step by step." info={explain("timeline")}>
        <Timeline
          job={job}
          enums={view.data.enums}
          today={view.today}
          slots={{ documents }}
        />
      </Section>
      <ActionScope csrf={view.csrf}>
        <Section id="stage" title="Stage" info={explain("stage")}>
          <StageControl job={panel} enums={view.data.enums} />
          <ValidateButton csrf={view.csrf} job={job.id} />
        </Section>
        <Section id="comments" title="Comments" hint="Notes on this job, saved on their own." info={explain("comments")}>
          <JobComments job={job.id} entries={job.history} />
        </Section>
        <Section id="history" title="History" hint="Moves, dismissals, snoozes and follow-ups." info={explain("history")}>
          <JobHistory job={job.id} entries={job.history} enums={view.data.enums} />
        </Section>
        <Section id="application" title="Application" info={explain("application")}>
          {showApply && (
            <ApplyButton
              jobId={job.id}
              url={"url" in application ? application.url : null}
              urlHint={"reason" in application ? application.reason : null}
              missing={job.record_missing_no_cover}
            />
          )}
          {/* The key resets the open/closed state of Change link when the stored link or suggestion changes. */}
          <ApplicationLink key={`${job.apply_url ?? ""}|${job.apply_url_suggested ?? ""}`} job={{ ...panel, urls: job.urls, links_withheld: job.links_withheld }} findLink={findLink} />
          <AnswerBox csrf={view.csrf} jobId={job.id} status={job.status} />
        </Section>
        <Section id="overview" title="Overview" info={explain("overview")}>
          <Facts job={job} />
        </Section>
        <Section id="messages" title="Messages" info={explain("messages")}>
          <CheckEmailPanel csrf={view.csrf} jobId={job.id} company={job.company} initialRun={getRunStatus()} availability={await availability("check-email", localConfig(), job.id)} />
          <Messages messages={job.messages} />
        </Section>
        <Section id="other-actions" title="Other actions" info={explain("other-actions")}>
          <MoreActions job={panel} enums={view.data.enums} today={view.today} followUpDue={view.followUpDue} />
        </Section>
        <ActionOutcome />
      </ActionScope>
      <Section id="score" title="Why this score" info={explain("score")}>
        <Reasons reasons={job.score_reasons} />
      </Section>
      <Section id="record" title="Application record" info={explain("record")}>
        {/* The key resets the form (its resume, cover and address defaults) when the sent files or the link change after a page refresh; it leaves out the status, so the "Recorded." answer outlives the move to applied. */}
        <RecordApplication
          key={`${job.materials.filter((name) => isUploadName(name, fileStem)).join("|")}|${job.apply_url ?? ""}`}
          csrf={view.csrf}
          job={{ id: job.id, status: job.status, materials: job.materials, ats: job.ats, apply_url: job.apply_url, urls: job.urls }}
          enums={{ apply_methods: view.data.enums.apply_methods }}
          fileStem={fileStem}
        />
        <ApplicationRecord missing={job.record_missing} fields={job.fields} />
      </Section>
      <Section id="files" title="Files" info={explain("files")}>
        <Materials job={job} />
      </Section>
      <Section id="posting-links" title="Posting links" info={explain("posting-links")}>
        <Urls urls={job.urls} />
      </Section>
    </main>
  );
}
