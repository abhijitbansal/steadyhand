import type { AppliedCard } from "@/lib/applied";
import { explain, type Explainer } from "@/lib/explainers";
import { caseLinkHref } from "@/lib/links";
import { Block } from "./Block";
import { CardList } from "./JobCard";

const VISIBLE_CARDS = 6;

export interface AppliedCardsProps {
  cards: AppliedCard[];
  /** job id -> case-study href. Each is re-checked here (absolute ones against `linkOrigin`), so a bad value renders no link. */
  links?: Record<string, string>;
  linkOrigin?: string | null;
  jobHref?: (id: string) => string | undefined;
  /** The word for a status in a chip (the local manager's stage labels); the hosted page shows the raw status. */
  statusLabel?: (status: string) => string;
  /** job id -> how the job was found, already worded (owner tier only). */
  via?: (id: string) => string | null;
  /** The info drawer text; the shared one unless the local manager passes its own. */
  info?: Explainer;
}

// Newest concern first (the caller sorts); the first six are always visible, the rest sit in a native <details>.
export function AppliedCards({ cards, links = {}, linkOrigin, jobHref, statusLabel, via, info = explain("applied") }: AppliedCardsProps) {
  const caseHref = (id: string) => (links[id] ? caseLinkHref(links[id], linkOrigin) : null);
  const head = cards.slice(0, VISIBLE_CARDS);
  const rest = cards.slice(VISIBLE_CARDS);
  return (
    <Block id="applied" title="Applied" count={cards.length} hint="Waiting to hear back." testId="applied-cards" info={info}>
      {cards.length === 0 ? (
        <p className="empty">Nothing applied yet.</p>
      ) : (
        <>
          <CardList cards={head} jobHref={jobHref} caseHref={caseHref} statusLabel={statusLabel} via={via} />
          {rest.length > 0 && (
            <details className="show-all">
              <summary>Show all {cards.length}</summary>
              <CardList cards={rest} jobHref={jobHref} caseHref={caseHref} statusLabel={statusLabel} via={via} />
            </details>
          )}
        </>
      )}
    </Block>
  );
}
