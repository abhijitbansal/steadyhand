import { describe, expect, it } from "vitest";
import { PAGE_SIZE, countText, matchesQuery, pageOf, showMore, type RowItem, meetsFloor } from "./rows";

const rows = (n: number): RowItem<string>[] =>
  Array.from({ length: n }, (_, i) => ({ id: `j${i}`, haystack: `company ${i} director${i % 2 === 0 ? " platform" : ""}`, node: `row ${i}` }));

describe("matchesQuery", () => {
  it("matches every row for an empty or blank query", () => {
    expect(matchesQuery("acme director", "")).toBe(true);
    expect(matchesQuery("acme director", "   ")).toBe(true);
  });
  it("needs every word, in any order, ignoring case", () => {
    expect(matchesQuery("acme director platform", "PLATFORM acme")).toBe(true);
    expect(matchesQuery("acme director", "acme platform")).toBe(false);
  });
});

describe("pageOf", () => {
  it("shows the first page and counts what is left", () => {
    const page = pageOf(rows(25), "", PAGE_SIZE);
    expect(page.shown).toHaveLength(10);
    expect(page.total).toBe(25);
    expect(page.remaining).toBe(15);
  });
  it("Show more adds one page, and a limit past the end shows everything", () => {
    expect(pageOf(rows(25), "", showMore(10)).shown).toHaveLength(20);
    expect(pageOf(rows(25), "", 1000)).toMatchObject({ total: 25, remaining: 0 });
  });
  it("filters before it pages, so the count is of matches", () => {
    const page = pageOf(rows(25), "platform", PAGE_SIZE);
    expect(page.total).toBe(13);
    expect(page.shown).toHaveLength(10);
    expect(page.shown.every((row) => row.haystack.includes("platform"))).toBe(true);
  });
  it("a query nothing matches shows nothing", () => {
    expect(pageOf(rows(5), "zzz", PAGE_SIZE)).toMatchObject({ shown: [], total: 0, remaining: 0 });
  });
});

describe("countText", () => {
  it("says what is shown, all of it, or that nothing matches", () => {
    expect(countText(pageOf(rows(25), "", 10), "jobs")).toBe("Showing 10 of 25.");
    expect(countText(pageOf(rows(4), "", 10), "jobs")).toBe("Showing all 4.");
    expect(countText(pageOf(rows(4), "zzz", 10), "jobs")).toBe("No jobs match.");
  });
});

describe("the score filter", () => {
  const rows = [{ id: "a", haystack: "a", score: 90, node: 1 }, { id: "b", haystack: "b", score: 60, node: 2 }, { id: "c", haystack: "c", score: null, node: 3 }];
  it("keeps every row at any score, a row with no score included", () => expect(pageOf(rows, "", 10, 0).total).toBe(3));
  it("drops rows under the floor and rows with no score", () => expect(pageOf(rows, "", 10, 70).shown.map((row) => row.id)).toEqual(["a"]));
  it("keeps a row exactly at the floor", () => expect(meetsFloor(60, 60)).toBe(true));
});
