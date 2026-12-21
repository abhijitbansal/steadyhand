import type { ReactNode } from "react";
import { longDay, overdueCount, weekdayDate, type AppliedCard } from "@/lib/applied";
import type { Bar } from "@/lib/dashboard";
import { explain as sharedExplain, type Explainer } from "@/lib/explainers";
import type { DismissedRow } from "@/lib/history";
import { groupJobs, type DocumentStates } from "@/lib/mc-groups";
import type { SharedBundle, SharedJob, Tier } from "@/lib/types";
import { AppliedCards } from "./AppliedCards";
import { BarList } from "./BarList";
import { Block, Fold } from "./Block";
import { DismissedList } from "./DismissedList";
import { InProgress } from "./InProgress";
import { sourcesChip } from "@/lib/sources";
import { rowItems } from "./JobRow";
import { JobRows } from "./JobRows";
import { NeedsAction } from "./NeedsAction";
import { Pipeline } from "./Pipeline";
import { Pursuing } from "./Pursuing";
import { StatRow } from "./StatRow";

export interface MissionControlViewProps {
  tier: Tier;
  shared: SharedBundle;
  funnel: Bar[];
  bands: Bar[];
  byStatus: Bar[];
  bySource: Bar[];
  asOfWeek: string;
  today: string;
  linksSlot?: ReactNode;
  ownerSlot?: ReactNode;
  /** The System, Light, Dark switch, shown top right of the page header for both tiers. The hosted /mc passes it; the local manager has its own in the nav. */
  themeSwitch?: ReactNode;
  /** job id -> case-study page href. Honoured for the owner tier only: the links carry secret tokens. */
  cardLinks?: Record<string, string>;
  /** The configured site origin. Absolute `cardLinks` are rendered only on exactly this origin; relative ones need none. */
  cardLinkOrigin?: string | null;
  /** Overrides the footnote under the charts; the hosted page keeps the default. */
  chartNote?: string;
  /** job id -> the job's own page. The local manager passes it; the hosted page has no job pages. Owner tier only. */
  jobHref?: (id: string) => string | undefined;
  /** The local manager's row for All jobs and Past: an expandable row with quick actions. Owner tier only. */
  renderRow?: (job: SharedJob) => ReactNode;
  /** Owner tier only: a control under the page summary. The local manager's Validate button. */
  headerControl?: ReactNode;
  /** The word for a status in a row or card chip. The local manager passes its stage labels ("Pursuing · tailored"); the hosted page shows the raw status. Owner tier only. */
  statusLabel?: (status: string) => string;
  /** Dismissed and snoozed reminders for the fold after Pipeline. Owner tier only: history is owner data. `undefined` hides the fold. */
  dismissed?: DismissedRow[];
  /** The local manager's Dismiss and Snooze under each Needs action row. Owner tier only. */
  needsActionControl?: (card: AppliedCard) => ReactNode;
  /** Extra content on each fold row (the local manager's Undo). Owner tier only. */
  dismissedControl?: (row: DismissedRow) => ReactNode;
  /** job id -> source words (`sourcesFor`): shown as "how it was found" on cards and rows. Owner tier only: dropped for the shared tier. */
  sources?: Record<string, string[]>;
  /** Which jobs have a complete draft to review and which are being drafted: the Pursuing cards say so and are ordered by it. The local manager passes it; the hosted page cannot know. Owner tier only. */
  documents?: DocumentStates;
  /** The text for each section's info drawer. The hosted page uses the shared texts; the local manager passes its own, which describe its extra buttons. */
  explain?: (id: string) => Explainer;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One line under the title: what needs doing, what is moving, what is waiting. */
export function summaryLine(needs: number, active: number, pursuing: number, pipeline: number): string {
  const first = needs === 0 ? "Nothing needs action now" : `${plural(needs, "follow-up needs", "follow-ups need")} action now`;
  return `${first}, ${plural(active, "active application", "active applications")}, ${pursuing} pursuing, ${pipeline} in the pipeline.`;
}

// Presentational and server-import free: the hosted page and the local manager both render it.
// Owner-only sections arrive as slots and are dropped for the shared tier.
export function MissionControlView(p: MissionControlViewProps) {
  const { jobs } = p.shared;
  const isOwner = p.tier === "owner";
  const documents = isOwner ? p.documents : undefined;
  const g = groupJobs(jobs, p.today, documents);
  const info = p.explain ?? sharedExplain;
  const jobHref = isOwner ? p.jobHref : undefined;
  const renderRow = isOwner ? p.renderRow : undefined;
  const statusLabel = isOwner ? p.statusLabel : undefined;
  const sources = isOwner ? p.sources : undefined;
  const via = sources ? (id: string) => sourcesChip(Object.hasOwn(sources, id) ? sources[id] : undefined) : undefined;
  const active = g.applied.length + g.inProgress.length;
  const count = (status: string) => jobs.filter((j) => j.status === status).length;
  return (
    <main className="mc" id="main">
      <header className="page-head">
        {p.themeSwitch && <div className="theme-slot">{p.themeSwitch}</div>}
        <p className="eyebrow">{weekdayDate(p.today)}</p>
        <h1>Mission control</h1>
        <p className="lede">{summaryLine(g.needsAction.length, active, g.pursuing.length, g.pipeline.length)}</p>
        <p className="byline">Data updated {longDay(p.shared.generated_at)} · {isOwner ? "owner view" : "shared view"}</p>
        {isOwner && p.headerControl}
      </header>
      <StatRow
        stats={[
          { label: "active", value: active },
          { label: "overdue", value: overdueCount(jobs, p.today), tone: "alert" },
          { label: "pursuing", value: count("pursue") },
          { label: "tailored", value: count("tailored") },
        ]}
      />
      <NeedsAction cards={g.needsAction} jobHref={jobHref} control={isOwner ? p.needsActionControl : undefined} info={info("needs-action")} />
      <InProgress cards={g.inProgress} jobHref={jobHref} links={isOwner ? p.cardLinks : undefined} linkOrigin={p.cardLinkOrigin} statusLabel={statusLabel} via={via} info={info("in-progress")} />
      <AppliedCards cards={g.applied} jobHref={jobHref} links={isOwner ? p.cardLinks : undefined} linkOrigin={p.cardLinkOrigin} statusLabel={statusLabel} via={via} info={info("applied")} />
      <Pursuing cards={g.pursuing} documents={documents} jobHref={jobHref} links={isOwner ? p.cardLinks : undefined} linkOrigin={p.cardLinkOrigin} via={via} info={info("pursuing")} />
      {isOwner && p.linksSlot}
      <Pipeline jobs={g.pipeline} skipped={g.skipped} jobHref={jobHref} statusLabel={statusLabel} via={via} info={info("pipeline")} />
      {isOwner && p.dismissed !== undefined && <DismissedList rows={p.dismissed} jobHref={jobHref} control={p.dismissedControl} info={info("dismissed")} />}
      {g.all.length === 0 ? (
        <Block id="all-jobs" title="All jobs" count={0} testId="all-jobs" info={info("all-jobs")}>
          <p className="empty">No jobs in the tracker yet.</p>
        </Block>
      ) : (
        <Fold id="all-jobs" title="All jobs" count={g.all.length} hint="Every job that is not skipped. Filter by company or title." testId="all-jobs" info={info("all-jobs")}>
          <JobRows rows={rowItems(g.all, renderRow, jobHref, statusLabel, via)} label="all jobs" alwaysFilter />
        </Fold>
      )}
      {g.past.length > 0 && (
        <Fold id="past" title="Past" count={g.past.length} hint="Closed, rejected, withdrawn or gone quiet." testId="past-jobs" info={info("past")}>
          <JobRows rows={rowItems(g.past, renderRow, jobHref, statusLabel, via)} label="past jobs" />
        </Fold>
      )}
      <Block id="data" title="Status and data" info={info("data")}>
        <div className="charts" data-testid="charts">
          <BarList title="Search funnel" bars={p.funnel} />
          <BarList title="Score band" bars={p.bands} />
          <BarList title="By status" bars={p.byStatus} />
          <BarList title="By source" bars={p.bySource} />
        </div>
        <p className="chart-note">{p.chartNote ?? `Charts are built from the export at deploy time (week ${p.asOfWeek}).`}</p>
      </Block>
      {isOwner && p.ownerSlot}
    </main>
  );
}
