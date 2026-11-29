"use client";

import { SCORE_FLOORS } from "@/lib/rows";

/** The score filter of a job list. It shows nothing a row does not already show. */
export function ScoreFloorSelect({ value, onChange }: { value: number; onChange: (floor: number) => void }) {
  return (
    <label className="rows-floor">
      Score{" "}
      <select data-testid="score-floor" value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {SCORE_FLOORS.map((floor) => <option key={floor} value={floor}>{floor === 0 ? "Any" : `${floor} and up`}</option>)}
      </select>
    </label>
  );
}
