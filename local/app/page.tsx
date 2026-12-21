import { MissionControlView } from "@/components/mc/MissionControlView";
import { dismissedRows } from "@/lib/history";
import { absoluteCardLinks } from "@/lib/links";
import { groupJobs } from "@/lib/mc-groups";
import { DismissedUndo } from "@local/components/DismissControl";
import { OwnerRow } from "@local/components/JobList";
import { ValidateButton } from "@local/components/ValidateButton";
import { NeedsActionRowControls } from "@local/components/NeedsActionRowControls";
import { TailorBatchPicker } from "@local/components/TailorBatchPicker";
import { tailorBatchJobs } from "@local/lib/batch-jobs";
import { chartsFor } from "@local/lib/charts";
import { localConfig } from "@local/lib/config";
import { explain } from "@local/lib/explainers";
import { isoWeek } from "@local/lib/dates";
import { toShared } from "@local/lib/data";
import { stageSummary } from "@local/lib/stages";
import { draftedJobIds, draftingJobIds } from "@local/lib/drafting-jobs";
import { availability, getRunStatus, listRuns } from "@local/lib/runner";
import { budgetFor } from "@local/lib/runner-config";
import { emailAvailabilityByJob } from "@local/lib/row-availability";
import { ownerSources } from "@local/lib/sources-for-page";
import { loadView } from "@local/lib/view";

export const dynamic = "force-dynamic";

export default async function Page() {
  const view = await loadView();
  const owned = new Map(view.data.jobs.map((job) => [job.id, job]));
  // Each Needs action row carries the job page's Check email button, which needs the runner's state and whether a run could start for that job.
  const due = groupJobs(toShared(view.data).jobs, view.today).needsAction;
  const emailAvailability = await emailAvailabilityByJob(due.map((card) => card.id), (job) => availability("check-email", localConfig(), job));
  const initialRun = getRunStatus();
  // "Generate documents for several jobs": the jobs a tailor run accepts, and whether one could start. Without such a job there is no block.
  const batchJobs = tailorBatchJobs(view.data.jobs);
  const tailorAvailability = batchJobs.length > 0 ? await availability("tailor", localConfig()) : null;
  return (
    <MissionControlView
      headerControl={<ValidateButton csrf={view.csrf} />}
      linksSlot={
        batchJobs.length > 0 && tailorAvailability !== null
          ? <TailorBatchPicker csrf={view.csrf} jobs={batchJobs} budgetUsd={budgetFor("tailor")} availability={tailorAvailability} info={explain("tailor-batch")} />
          : undefined
      }
      tier="owner"
      documents={{ drafted: draftedJobIds(view.data), drafting: draftingJobIds(listRuns()) }}
      explain={explain}
      sources={ownerSources(view.data)}
      shared={toShared(view.data)}
      {...chartsFor(view.data)}
      asOfWeek={isoWeek(view.today)}
      today={view.today}
      cardLinks={absoluteCardLinks(view.data.jobs, view.data.site_url ?? null)}
      cardLinkOrigin={view.data.site_url ?? null}
      chartNote="Charts are computed from your tracker on this machine."
      dismissed={dismissedRows(view.data.jobs)}
      dismissedControl={(row) => <DismissedUndo row={row} csrf={view.csrf} />}
      needsActionControl={(card) => (
        <NeedsActionRowControls
          job={card.id} company={card.company} action={card.nextAction} due={card.due} csrf={view.csrf} today={view.today}
          status={card.status} transitions={view.data.enums.transitions} statusLabels={view.data.enums.status_labels}
          initialRun={initialRun} availability={emailAvailability.get(card.id) ?? null}
        />
      )}
      statusLabel={(status) => stageSummary(status, view.data.enums)}
      jobHref={(id) => (owned.has(id) ? `/jobs/${encodeURIComponent(id)}` : undefined)}
      renderRow={(shared) => {
        const job = owned.get(shared.id);
        return job ? <OwnerRow job={job} view={view} /> : null;
      }}
    />
  );
}
