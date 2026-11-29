import type { ReactNode } from "react";
import { shortDay, type AppliedCard } from "@/lib/applied";
import { explain, type Explainer } from "@/lib/explainers";
import { Block } from "./Block";
import { chipLabel } from "./JobCard";

/** One follow-up as a compact row: who, how late, what to do. With `href` the whole row is one link. */
function NeedRow({ card, href, control }: { card: AppliedCard; href?: string; control?: (card: AppliedCard) => ReactNode }) {
  const next = [card.nextAction ?? "follow up", card.due ? shortDay(card.due) : null].filter(Boolean).join(" · ");
  return (
    <li>
      <div className="row" data-stretch={href ? "" : undefined}>
        <div className="row-main">
          {href ? <a className="row-company stretch" href={href}>{card.company}</a> : <span className="row-company">{card.company}</span>}
          <span className="row-role">{card.title}</span>
        </div>
        <div className="row-meta">
          <span className="chip" data-tone={card.followUp}>{chipLabel(card)}</span>
          <span className="row-next">{next}</span>
        </div>
      </div>
      {control && <div className="row-control">{control(card)}</div>}
    </li>
  );
}

/** Follow-ups that are overdue or due today. Anything later waits on its own card. `control` adds the local manager's Dismiss under a row. */
export function NeedsAction({ cards, jobHref, control, info = explain("needs-action") }: { cards: AppliedCard[]; jobHref?: (id: string) => string | undefined; control?: (card: AppliedCard) => ReactNode; info?: Explainer }) {
  return (
    <Block id="needs-action" title="Needs action now" count={cards.length} hint="Overdue or due today." testId="needs-action" info={info}>
      {cards.length === 0 ? (
        <p className="empty">Nothing is due. You are caught up.</p>
      ) : (
        <ul className="rows" role="list">{cards.map((c) => <NeedRow key={c.id} card={c} href={jobHref?.(c.id)} control={control} />)}</ul>
      )}
    </Block>
  );
}
