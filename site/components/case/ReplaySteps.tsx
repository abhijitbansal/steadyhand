import { replayLines } from "@/lib/replay";
import type { ReplayData } from "@/lib/types";

// Generic How: numbered plain lines, no dates, no numeric score, no gap rows.
export function ReplaySteps({ data }: { data: ReplayData }) {
  return (
    <ol className="timeline steps" data-testid="replay">
      {replayLines(data).map((text, i) => (
        <li key={i}>
          <span className="date">{String(i + 1).padStart(2, "0")}</span>
          <span>{text}</span>
        </li>
      ))}
    </ol>
  );
}
