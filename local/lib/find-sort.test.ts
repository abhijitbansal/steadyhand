import { describe, expect, it } from "vitest";
import { foundDay, sortedRows } from "./find-sort";
import type { CandidateItem, CandidateRun } from "./types";

const item = (over: Partial<CandidateItem>): CandidateItem => ({
  id: "c1", company: "Acme", title: "VP", location: "", url: null, source: "ats", pay_text: null, reason: null, score: null, band: null, filtered: null, ...over,
});
const run = (id: string, items: CandidateItem[]): CandidateRun => ({ run: id, mode: "boards", via: "manager", started: null, received: items.length, items });
const OLD = "2026-10-01-find-aaaaaaaa";
const NEW = "2026-11-05-find-bbbbbbbb";
const RUNS = [
  run(NEW, [item({ id: "a", company: "beta", title: "Director", score: 70, source: "linkedin-alert" }), item({ id: "b", company: "Zeta", title: "VP", score: null, source: "ats" })]),
  run(OLD, [item({ id: "c", company: "Alpha", title: "Head", score: 90, source: "manual" }), item({ id: "d", company: "Gone", title: "Clerk", score: 99, filtered: "title filter" })]),
];
const ids = (sort: Parameters<typeof sortedRows>[1]) => sortedRows(RUNS, sort).map((row) => row.item.id);

describe("sortedRows", () => {
  it("sorts by score, highest first, with unscored rows last", () => expect(ids("score")).toEqual(["c", "a", "b"]));
  it("sorts by company ignoring case", () => expect(ids("company")).toEqual(["c", "a", "b"]));
  it("sorts by title", () => expect(ids("title")).toEqual(["a", "c", "b"]));
  it("sorts by found day, newest first", () => expect(ids("found")).toEqual(["a", "b", "c"]));
  it("sorts by the source's label", () => expect(ids("source")).toEqual(["c", "b", "a"]));
  it("leaves out rows the title filter dropped", () => expect(ids("score")).not.toContain("d"));
  it("keeps each row's run, for its decision", () => expect(sortedRows(RUNS, "score")[0].run).toBe(OLD));
  it("does not change the runs it was given", () => {
    const before = JSON.stringify(RUNS);
    sortedRows(RUNS, "company");
    expect(JSON.stringify(RUNS)).toBe(before);
  });
});

describe("foundDay", () => {
  it("is the day in the run's id", () => expect(foundDay(NEW)).toBe("2026-11-05"));
});
