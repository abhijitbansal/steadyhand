import { describe, expect, it } from "vitest";
import { bandBars, fillDays, funnelBars, linkOrder, toBars } from "./dashboard";
import type { LinkStat } from "./db";
import type { PublicBundle, SharedJob } from "./types";

const pub = (over: Partial<PublicBundle> = {}): PublicBundle => ({
  as_of_week: "2026-W42",
  jobs_found: 30,
  scored: 20,
  skipped: 12,
  pursued: 5,
  applied: 2,
  by_status: {},
  by_source: {},
  ...over,
});

const job = (score_band: string | null): SharedJob => ({
  id: "j", company: "c", title: "t", status: "found", score: null, score_band,
  found: null, applied_on: null, next_action: null, next_action_due: null,
});

const stat = (alias: string, kind: string | null, revoked: string | null = null): LinkStat => ({
  token: alias, alias, revoked, kind, human: 0, scanner: 0, unfurl: 0, pdf: 0, first_open: null, last_human: null,
});

describe("funnelBars", () => {
  it("lists found, scored, pursued, applied in that order", () => {
    expect(funnelBars(pub())).toEqual([
      { label: "Found", value: 30 },
      { label: "Scored", value: 20 },
      { label: "Pursued", value: 5 },
      { label: "Applied", value: 2 },
    ]);
  });
});

describe("toBars", () => {
  it("sorts by value desc then label and drops zero counts", () => {
    expect(toBars({ b: 2, a: 2, c: 9, z: 0 })).toEqual([
      { label: "c", value: 9 },
      { label: "a", value: 2 },
      { label: "b", value: 2 },
    ]);
  });
  it("returns an empty list for no counts", () => {
    expect(toBars({})).toEqual([]);
  });
});

describe("bandBars", () => {
  it("counts bands in pursue, review, skip order and labels a missing band as unscored", () => {
    const jobs = [job("skip"), job("pursue"), job(null), job("skip"), job("review"), job("pursue"), job("skip")];
    expect(bandBars(jobs)).toEqual([
      { label: "pursue", value: 2 },
      { label: "review", value: 1 },
      { label: "skip", value: 3 },
      { label: "unscored", value: 1 },
    ]);
  });
  it("omits bands with no jobs and appends an unknown band", () => {
    expect(bandBars([job("maybe")])).toEqual([{ label: "maybe", value: 1 }]);
  });
});

describe("fillDays", () => {
  it("returns one bar per day ending on endDay, zero where there were no opens", () => {
    const out = fillDays([{ day: "2026-10-18", n: 3 }], "2026-10-19", 3);
    expect(out).toEqual([
      { label: "2026-10-17", value: 0 },
      { label: "2026-10-18", value: 3 },
      { label: "2026-10-19", value: 0 },
    ]);
  });
  it("crosses a month boundary", () => {
    expect(fillDays([], "2026-11-01", 2).map((b) => b.label)).toEqual(["2026-10-31", "2026-11-01"]);
  });
});

describe("linkOrder", () => {
  it("puts active before revoked, general before company, then alias", () => {
    const sorted = linkOrder([
      stat("zeta", "company"),
      stat("old", "company", "2026-10-01"),
      stat("alpha", "company"),
      stat("linkedin", "general"),
    ]).map((s) => s.alias);
    expect(sorted).toEqual(["linkedin", "alpha", "zeta", "old"]);
  });
  it("does not mutate its input", () => {
    const input = [stat("b", "company"), stat("a", "general")];
    linkOrder(input);
    expect(input.map((s) => s.alias)).toEqual(["b", "a"]);
  });
});
