"use client";

import { Fragment, useState, type ReactNode } from "react";
import type { PursuingStage } from "@/lib/mc-groups";

export type PursuingChip = "all" | PursuingStage;

const CHIPS: { id: PursuingChip; label: string }[] = [
  { id: "all", label: "All" },
  { id: "pursue", label: "Needs documents" },
  { id: "draft", label: "Draft ready" },
  { id: "tailored", label: "Docs ready" },
];

/** One card, already drawn on the server (links, reason and chips resolved there): this file never sees a job or a function from the page. */
export interface PursuingItem {
  id: string;
  stage: PursuingStage;
  node: ReactNode;
}

export function chipCounts(items: readonly { stage: PursuingStage }[]): Record<PursuingChip, number> {
  const count = (stage: PursuingStage) => items.filter((i) => i.stage === stage).length;
  return { all: items.length, pursue: count("pursue"), draft: count("draft"), tailored: count("tailored") };
}

export function visibleItems<T extends { stage: PursuingStage }>(items: readonly T[], chip: PursuingChip): T[] {
  return chip === "all" ? [...items] : items.filter((i) => i.stage === chip);
}

export interface PursuingFilterViewProps {
  items: PursuingItem[];
  selected: PursuingChip;
  onSelect: (chip: PursuingChip) => void;
  /** The page knows which drafts are complete (the local manager). Without that there is no Draft ready chip: it could only say zero. */
  showDrafts?: boolean;
}

/** The chips and the cards they filter, with the selected chip passed in so it renders (and is tested) without state. */
export function PursuingFilterView({ items, selected, onSelect, showDrafts = false }: PursuingFilterViewProps) {
  const counts = chipCounts(items);
  const shown = visibleItems(items, selected);
  return (
    <>
      <div className="stage-chips" role="group" aria-label="Pursuing stage">
        {CHIPS.filter(({ id }) => id !== "draft" || showDrafts).map(({ id, label }) => (
          <button key={id} type="button" className="stage-chip" aria-pressed={selected === id} onClick={() => onSelect(id)}>
            {label} <span className="count">{counts[id]}</span>
          </button>
        ))}
      </div>
      {items.length === 0 ? (
        <p className="empty">Nothing is being pursued yet.</p>
      ) : shown.length === 0 ? (
        <p className="empty">Nothing in this stage.</p>
      ) : (
        <ul className="cards" role="list">
          {shown.map((item) => <Fragment key={item.id}>{item.node}</Fragment>)}
        </ul>
      )}
    </>
  );
}

/** Keeps the selected chip. Every card is in the first render (chip All), so nothing is hidden before the page hydrates. */
export function PursuingFilter({ items, showDrafts }: { items: PursuingItem[]; showDrafts?: boolean }) {
  const [selected, setSelected] = useState<PursuingChip>("all");
  return <PursuingFilterView items={items} selected={selected} onSelect={setSelected} showDrafts={showDrafts} />;
}
