import type { AppliedCard } from "@/lib/applied";
import { explain, type Explainer } from "@/lib/explainers";
import { caseLinkHref } from "@/lib/links";
import { Block } from "./Block";
import { CardList } from "./JobCard";

/** Screens, interviews and offers: conversations that are moving, each with its next step. */
export function InProgress({ cards, jobHref, links = {}, linkOrigin, statusLabel, via, info = explain("in-progress") }: { cards: AppliedCard[]; jobHref?: (id: string) => string | undefined; links?: Record<string, string>; linkOrigin?: string | null; statusLabel?: (status: string) => string; via?: (id: string) => string | null; info?: Explainer }) {
  const caseHref = (id: string) => (links[id] ? caseLinkHref(links[id], linkOrigin) : null);
  return (
    <Block id="in-progress" title="In progress" count={cards.length} hint="Screens, interviews and offers." testId="in-progress" info={info}>
      {cards.length === 0 ? <p className="empty">No screens or interviews yet.</p> : <CardList cards={cards} jobHref={jobHref} caseHref={caseHref} statusLabel={statusLabel} via={via} />}
    </Block>
  );
}
