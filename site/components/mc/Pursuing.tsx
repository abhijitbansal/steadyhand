import type { AppliedCard } from "@/lib/applied";
import { explain, type Explainer } from "@/lib/explainers";
import { caseLinkHref } from "@/lib/links";
import { pursuingStage, type DocumentStates, type PursuingStage } from "@/lib/mc-groups";
import { Block } from "./Block";
import { JobCard } from "./JobCard";
import { PursuingFilter, type PursuingItem } from "./PursuingFilter";

const REASONS: Readonly<Record<PursuingStage, string>> = { tailored: "Docs ready, apply next", draft: "Draft ready, review and approve", pursue: "Needs documents" };

/** What the job needs next. A due or overdue reminder still wins the chip (JobCard's chipLabel). Only the local manager knows `documents`. */
export function pursuingReason(card: AppliedCard, documents?: DocumentStates): string {
  return documents?.drafting?.has(card.id) ? "Drafting documents" : REASONS[pursuingStage(card, documents)];
}

export interface PursuingProps {
  cards: AppliedCard[];
  /** Which drafts are complete or being written. Owner tier only; the shared tier passes nothing and shows neither. */
  documents?: DocumentStates;
  jobHref?: (id: string) => string | undefined;
  /** job id -> case-study href, re-checked by caseLinkHref (absolute ones against `linkOrigin`). Owner tier only. */
  links?: Record<string, string>;
  linkOrigin?: string | null;
  /** job id -> how the job was found, already worded (owner tier only). */
  via?: (id: string) => string | null;
  info?: Explainer;
}

/**
 * Pursue and tailored jobs as cards under stage chips. A server component: each card is drawn here, where the page's functions
 * (job links, "how it was found") live, and only the drawn cards cross into the client filter, which keeps the selected chip.
 */
export function Pursuing({ cards, documents, jobHref, links = {}, linkOrigin, via, info = explain("pursuing") }: PursuingProps) {
  const caseHref = (id: string) => (links[id] ? caseLinkHref(links[id], linkOrigin) : null);
  const items: PursuingItem[] = cards.map((card) => ({
    id: card.id,
    stage: pursuingStage(card, documents),
    node: <JobCard card={card} jobHref={jobHref?.(card.id) ?? null} caseHref={caseHref(card.id)} statusLabel={() => pursuingReason(card, documents)} via={via?.(card.id) ?? null} />,
  }));
  return (
    <Block id="pursuing" title="Pursuing" count={cards.length} hint="Documents to write, and documents ready to apply with." testId="pursuing" info={info}>
      <PursuingFilter items={items} showDrafts={documents?.drafted !== undefined} />
    </Block>
  );
}
