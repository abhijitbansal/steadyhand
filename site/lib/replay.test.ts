import { describe, expect, it } from "vitest";
import replay from "../content/replay.json";
import { replayLines, stageReplay } from "./replay";
import type { ReplayData, ReplayStep } from "./types";

const discovery = (sources: string[]): ReplayStep => ({ key: "discovery", title: "Discovery", day: 0, sources, postings_merged: 1 });
const score = (band: string | null): ReplayStep => ({ key: "score", title: "Score", weights: {}, withheld: [], total: 82, band, gates: [] });
const tailoring = (n: number): ReplayStep => ({
  key: "tailoring",
  title: "Tailoring",
  claims: Array.from({ length: n }, (_, i) => ({ claim: `claim ${i}`, evidence: `evidence ${i}` })),
});
const requirements: ReplayStep = {
  key: "requirements",
  title: "Requirements",
  remote: "hybrid",
  location_gate: "pass",
  requirements: [{ text: "a", status: "match" }, { text: "b", status: "gap" }],
};
const human = (applied_day: number | null): ReplayStep => ({
  key: "human_gate",
  title: "Human gate",
  agent_stopped_at: "Submit",
  applied_day,
  messages: { in: 0, out: 0 },
});
const lines = (...steps: ReplayStep[]) => replayLines({ alias: "x", steps });
// The committed replay is the owner's own (the template ships a fictional one), so what it counts is read from it, not typed here.
const committed = replay as unknown as ReplayData;
const committedClaims = (committed.steps.find((s) => s.key === "tailoring") as Extract<ReplayStep, { key: "tailoring" }>).claims.length;
const DRAFTED = `Drafted from the fact sheet, ${committedClaims} traced ${committedClaims === 1 ? "claim" : "claims"}`;

describe("replayLines", () => {
  it("renders the committed replay as the five plain timeline lines", () => {
    expect(replayLines(replay as unknown as ReplayData)).toEqual([
      "Found on a public job board",
      "Scored against the rubric: pursue",
      DRAFTED,
      "Guard and second reviewer passed",
      "Reviewed and submitted by a human",
    ]);
  });

  it("says a public job board for ATS postings", () => {
    expect(lines(discovery(["ats"]))).toEqual(["Found on a public job board"]);
  });

  it.each([
    ["ats", "Found on a public job board"],
    ["linkedin-alert", "Found via an alert email"],
    ["referral", "Came through a referral"],
    ["recruiter-email", "Came through a recruiter"],
    ["linkedin-browse", "Found by the search agent"],
    ["manual", "Found by the search agent"],
  ])("maps the %s source to its own found line (jobfinder.dossier.FOUND_BY_SOURCE)", (source, line) => {
    expect(lines(discovery([source]))).toEqual([line]);
  });

  it("takes the first match in priority order when a job came through several sources", () => {
    expect(lines(discovery(["linkedin-alert", "ats"]))).toEqual(["Found on a public job board"]);
    expect(lines(discovery(["ats", "referral"]))).toEqual(["Came through a referral"]);
    expect(lines(discovery(["linkedin-alert", "recruiter-email"]))).toEqual(["Came through a recruiter"]);
    expect(lines(discovery([]))).toEqual(["Found by the search agent"]);
  });

  it("shows the band only when it is pursue", () => {
    expect(lines(score("pursue"))).toEqual(["Scored against the rubric: pursue"]);
    expect(lines(score("maybe"))).toEqual(["Scored against the rubric"]);
    expect(lines(score(null))).toEqual(["Scored against the rubric"]);
  });

  it("pluralises traced claims and follows them with the guard line", () => {
    expect(lines(tailoring(1))).toEqual(["Drafted from the fact sheet, 1 traced claim", "Guard and second reviewer passed"]);
    expect(lines(tailoring(2))[0]).toBe("Drafted from the fact sheet, 2 traced claims");
  });

  it("drops the requirements step so no count hints at gap rows", () => {
    expect(lines(requirements)).toEqual([]);
  });

  it("names a human as the submitter, with no relative day, and omits the line when not submitted", () => {
    expect(lines(human(0))).toEqual(["Reviewed and submitted by a human"]);
    expect(lines(human(null))).toEqual([]);
  });

  it("never emits hedged plurals, scores or day counts", () => {
    const text = replayLines(replay as unknown as ReplayData).join("\n");
    expect(text).not.toMatch(/\(s\)|\bday\b|\b82\b|location gate|ats\b/);
  });
});

describe("stageReplay", () => {
  it("maps diagram stages to the same plain lines the generic How shows", () => {
    expect(stageReplay(replay as unknown as ReplayData)).toEqual({
      sources: "Found on a public job board",
      score: "Scored against the rubric: pursue",
      tailor: DRAFTED,
      guard: "Guard and second reviewer passed",
      review: "Guard and second reviewer passed",
      human: "Reviewed and submitted by a human",
    });
  });
  it("leaves out a stage whose step is missing or private", () => {
    expect(stageReplay({ alias: "x", steps: [requirements, human(null)] })).toEqual({});
  });
  it("never carries a score number or a requirement", () => {
    const text = Object.values(stageReplay({ alias: "x", steps: [score("pursue"), requirements] })).join(" ");
    expect(text).not.toMatch(/82|gap|match/);
  });
});
