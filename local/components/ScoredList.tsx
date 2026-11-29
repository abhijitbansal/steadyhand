"use client";

import { useState, type ReactNode } from "react";
import { ScoreFloorSelect } from "@/components/mc/ScoreFloorSelect";
import { meetsFloor } from "@/lib/rows";

/** A list of ready-made rows with the score filter above it. The rows are rendered on the server; this only chooses which to draw. */
export function ScoredList({ rows, className, initialFloor = 0 }: { rows: readonly { id: string; score: number | null; node: ReactNode }[]; className?: string; initialFloor?: number }) {
  const [floor, setFloor] = useState(initialFloor);
  const shown = rows.filter((row) => meetsFloor(row.score, floor));
  return (
    <>
      <ScoreFloorSelect value={floor} onChange={setFloor} />
      {shown.length === 0 ? <p className="empty">No jobs at this score.</p> : <ul className={className} role="list">{shown.map((row) => row.node)}</ul>}
    </>
  );
}
