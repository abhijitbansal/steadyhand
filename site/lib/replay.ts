import type { ReplayData, ReplayStep } from "./types";

// Mirrors jobfinder.dossier: the generic How reads like the company timeline (spec §3.3), with no dates,
// no score, no requirement counts and no gap rows.
// jobfinder.dossier.FOUND_BY_SOURCE: first match wins when a job came through several sources.
const FOUND_BY_SOURCE: ReadonlyArray<readonly [string, string]> = [
  ["referral", "Came through a referral"],
  ["recruiter-email", "Came through a recruiter"],
  ["ats", "Found on a public job board"],
  ["linkedin-alert", "Found via an alert email"],
];
const FOUND_AGENT = "Found by the search agent"; // any other source, or none recorded
const SCORED = "Scored against the rubric";
const SCORED_PURSUE = `${SCORED}: pursue`; // any other band stays private
const GUARDED = "Guard and second reviewer passed";
const SUBMITTED = "Reviewed and submitted by a human";

function foundLine(sources: string[]): string {
  return FOUND_BY_SOURCE.find(([source]) => sources.includes(source))?.[1] ?? FOUND_AGENT;
}

function linesFor(step: ReplayStep): string[] {
  switch (step.key) {
    case "discovery":
      return [foundLine(step.sources)];
    case "score":
      return [step.band === "pursue" ? SCORED_PURSUE : SCORED];
    case "tailoring": {
      const n = step.claims.length;
      return [`Drafted from the fact sheet, ${n} traced ${n === 1 ? "claim" : "claims"}`, GUARDED];
    }
    case "human_gate":
      return step.applied_day === null ? [] : [SUBMITTED];
    default:
      return []; // requirements: a count would hint at the gap rows the owner keeps private
  }
}

export function replayLines(data: ReplayData): string[] {
  return data.steps.flatMap(linesFor);
}

// Which replay step feeds which diagram stage, by diagram.json node id. Same sanitised lines as the generic How,
// so a stage panel can never show more than the timeline already does (no score, no requirements, no gap rows).
const STAGE_STEP = {
  sources: ["discovery", 0],
  score: ["score", 0],
  tailor: ["tailoring", 0],
  guard: ["tailoring", 1],
  review: ["tailoring", 1],
  human: ["human_gate", 0],
} as const satisfies Record<string, readonly [ReplayStep["key"], number]>;

export function stageReplay(data: ReplayData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [stage, [key, index]] of Object.entries(STAGE_STEP)) {
    const step = data.steps.find((s) => s.key === key);
    const line = step ? linesFor(step)[index] : undefined;
    if (line) out[stage] = line;
  }
  return out;
}
