import { needsActionNow, shortDay, type AppliedCard } from "@/lib/applied";

// The chip is the follow-up state when there is one, else the status alone (as `statusLabel` words it): a date next to a status reads as that event's date.
export function chipLabel(c: AppliedCard, statusLabel?: (status: string) => string): string {
  if (c.followUp === "overdue") return `overdue ${c.daysOverdue}d`;
  if (c.followUp === "due") return c.dueToday ? "due today" : "due soon";
  return statusLabel ? statusLabel(c.status) : c.status;
}

function metaParts(c: AppliedCard): string[] {
  const action = c.nextAction ?? (c.due ? "follow up" : null);
  return [
    c.appliedOn ? `applied ${shortDay(c.appliedOn)}` : null,
    action,
    c.due ? shortDay(c.due) : null,
  ].filter((part): part is string => part !== null);
}

export interface JobCardProps {
  card: AppliedCard;
  /** The job's own page (the local manager). The company name becomes a link stretched over the whole card. */
  jobHref?: string | null;
  /** The company case-study page, already checked by caseLinkHref. A separate link on top of the stretched one. */
  caseHref?: string | null;
  statusLabel?: (status: string) => string;
  /** How the job was found, already worded (owner tier only; the shared tier passes nothing). */
  via?: string | null;
}

export function JobCard({ card, jobHref = null, caseHref = null, statusLabel, via = null }: JobCardProps) {
  const parts = metaParts(card);
  return (
    <li className="job-card" data-follow-up={card.followUp} data-stretch={jobHref ? "" : undefined}>
      <h3 className="job-card-company">
        {jobHref ? <a className="stretch" href={jobHref}>{card.company}</a> : card.company}
      </h3>
      <p className="job-card-role">{card.title}</p>
      <p className="job-card-meta">
        <span className="chip" data-tone={card.followUp}>{chipLabel(card, statusLabel)}</span>
        {parts.length > 0 && <span>{parts.join(" · ")}</span>}
        {via && <span className="chip">{via}</span>}
      </p>
      {needsActionNow(card) && <p className="job-card-also" data-testid="also-needs-action">Also listed in Needs action now</p>}
      {caseHref && (
        <p className="job-card-links">
          <a className="case-link" href={caseHref} target="_blank" rel="noopener noreferrer" aria-label={`Case-study page for ${card.company}`}>Case-study page</a>
        </p>
      )}
    </li>
  );
}

export interface CardListProps {
  cards: AppliedCard[];
  jobHref?: (id: string) => string | undefined;
  caseHref?: (id: string) => string | null;
  statusLabel?: (status: string) => string;
  via?: (id: string) => string | null;
}

export function CardList({ cards, jobHref, caseHref, statusLabel, via }: CardListProps) {
  return (
    <ul className="cards" role="list">
      {cards.map((c) => <JobCard key={c.id} card={c} jobHref={jobHref?.(c.id) ?? null} caseHref={caseHref?.(c.id) ?? null} statusLabel={statusLabel} via={via?.(c.id) ?? null} />)}
    </ul>
  );
}
