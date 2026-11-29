"use client";

import { useId, useState, type ReactNode } from "react";
import { PAGE_SIZE, countText, pageOf, showMore, type RowItem } from "@/lib/rows";
import { ScoreFloorSelect } from "./ScoreFloorSelect";

export interface JobRowsProps {
  rows: RowItem<ReactNode>[];
  /** Names the list for the filter box: "all jobs", "past jobs". */
  label: string;
  /** What the count line counts: "jobs". */
  noun?: string;
  pageSize?: number;
  /** Show the filter box even when the list fits on one page. */
  alwaysFilter?: boolean;
  testId?: string;
}

// Every row is in the page payload (the server renders them all and passes them in); only the first page is drawn, and the
// rest appear as the applicant asks for them. So the filter finds any row. This component never sees a job: it filters by
// the haystack text and slices.
export function JobRows({ rows, label, noun = "jobs", pageSize = PAGE_SIZE, alwaysFilter = false, testId }: JobRowsProps) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [floor, setFloor] = useState(0);
  const filterId = useId();
  const page = pageOf(rows, query, limit, floor);
  const filterable = alwaysFilter || rows.length > pageSize;
  return (
    <div className="rows-wrap" data-testid={testId}>
      {rows.some((row) => typeof row.score === "number") && (
        <ScoreFloorSelect value={floor} onChange={(next) => { setFloor(next); setLimit(pageSize); }} />
      )}
      {filterable && (
        <div className="rows-filter">
          <label htmlFor={filterId}>Filter {label}</label>
          <input
            id={filterId}
            type="search"
            value={query}
            placeholder="Company, title or status"
            autoComplete="off"
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(pageSize);
            }}
          />
        </div>
      )}
      {page.shown.length > 0 && (
        <ul className="rows" role="list">
          {page.shown.map((row) => <li key={row.id}>{row.node}</li>)}
        </ul>
      )}
      <p className="rows-count" role="status">{countText(page, noun)}</p>
      {page.remaining > 0 && (
        <div className="rows-more">
          <button type="button" onClick={() => setLimit(showMore(limit, pageSize))}>Show {Math.min(pageSize, page.remaining)} more</button>
          {page.remaining > pageSize && <button type="button" onClick={() => setLimit(rows.length)}>Show all {page.total}</button>}
        </div>
      )}
    </div>
  );
}
