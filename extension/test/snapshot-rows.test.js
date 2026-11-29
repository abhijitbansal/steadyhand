import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AMBIGUOUS_PAY_WORDS, COMP_LABEL, MAX_LIST_ITEMS, NOT_PAY_PHRASE, isPayLabel, MAX_VALUE_CHARS, WITHHELD, rowsFromSnapshot, snapshotRows } from "../src/record.js";

// The record snapshot is kept in session storage between Fill and attach and the record step. It is the first place the
// extension keeps answer values, so a compensation answer never goes in: a value is replaced by a placeholder when its
// label (or bank key) names a pay word, or when the plan marked the question copy-only.

const row = (label, value = "100000", over = {}) => ({ label, type: "text", value, source: "user", read_back: true, ...over });

describe("COMP_LABEL mirrors jobfinder/apply_record.py", () => {
  const python = readFileSync(new URL("../../jobfinder/apply_record.py", import.meta.url), "utf8");

  const pythonPattern = (name) => {
    const body = python.match(new RegExp(`${name} = re\\.compile\\(([\\s\\S]*?)\\)\\n`))[1];
    return [...body.matchAll(/r"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("");
  };

  it("has the same pattern sources", () => {
    expect(COMP_LABEL.source).toBe(pythonPattern("_PAY_WORDS"));
    expect(AMBIGUOUS_PAY_WORDS.source).toBe(pythonPattern("_AMBIGUOUS_PAY_WORDS"));
    expect(NOT_PAY_PHRASE.source).toBe(pythonPattern("_NOT_PAY_PHRASE"));
  });

  it.each(["Expected start date", "Preferred base location", "Do you meet the minimum requirements?", "Visa requirements", "Base location"])(
    "%s is not pay (a non-pay phrase)", (label) => {
      expect(isPayLabel(label.toLowerCase())).toBe(false);
    });

  it.each(["Expected base (remote)", "Expected base for this location", "Expected starting base", "Base range", "What are your expectations?",
    "Does this range meet your salary requirements?", "Will the posted range meet your compensation requirements", "Base in country (local currency)",
    "Would this meet your base requirements?", "Does this meet your expected requirements", "Meet your expectations and requirements"])(
    "%s is pay", (label) => {
      expect(isPayLabel(label.toLowerCase())).toBe(true);
    });

  // The cases the Python tests use, both ways; a pattern that drifted would flip one of these.
  it.each([
    "Desired salary", "Desired pay", "Pay", "OTE", "Base", "Target cash", "Requirements", "Expected", "Total compensation (USD)", "Desired annual income",
    "Current CTC", "Hourly rate", "Wage expectation", "Compensation package", "Expected earnings", "Daily rate", "Day rate", "Billing rate", "Bill rate",
    "Pay rate", "Salary package", "Total package", "Benefits package", "Relocation package", "Hourly rates",
  ])("%s is a comp label", (label) => {
    expect(isPayLabel(label.toLowerCase())).toBe(true);
  });

  it.each(["Rate your Python skill", "Package manager", "What is your frame rate", "Unrated", "First name", "Email", "Years of experience"])("%s is not", (label) => {
    expect(isPayLabel(label.toLowerCase())).toBe(false);
  });
});

describe("snapshotRows", () => {
  it("replaces the value of a row whose label names a pay word, keeping the rest of the row", () => {
    const rows = snapshotRows([row("Desired salary"), row("Email", "a@b.test")], []);
    expect(rows).toEqual([row("Desired salary", WITHHELD), row("Email", "a@b.test")]);
  });

  it("looks at the bank key too, with underscores read as spaces (as jf does)", () => {
    const rows = snapshotRows([row("What is your anything", "100000", { canonical_key: "salary_number" }), row("Why us", "words", { canonical_key: "why-us" })], []);
    expect(rows.map((r) => r.value)).toEqual([WITHHELD, "words"]);
  });

  it("replaces the value of every row the plan marked copy-only, by key or by label", () => {
    const plan = [
      { id: "jf-1", label: "Annual target", action: "copy", key: "target-number" },
      { id: "jf-2", label: "Something odd", action: "copy", key: null },
      { id: "jf-3", label: "Email", action: "fill", key: "email" },
    ];
    const rows = snapshotRows([
      row("Annual target", "1", { canonical_key: "target-number" }), row("Something odd", "2"), row("Email", "a@b.test", { canonical_key: "email" }),
      row("Other label", "3", { canonical_key: "target-number" }),
    ], plan);
    expect(rows.map((r) => r.value)).toEqual([WITHHELD, WITHHELD, "a@b.test", WITHHELD]);
  });

  it("masks a list value as one placeholder, and leaves an empty or missing value alone", () => {
    const rows = snapshotRows([row("Expected pay", ["a", "b"]), row("Desired salary", "")], []);
    expect(rows[0].value).toBe(WITHHELD);
    expect(rows[1].value).toBe("");
  });

  it("caps any other value at the live record's limit and marks the row shortened", () => {
    const rows = snapshotRows([row("Why us", "x".repeat(50_000)), row("Pick", ["y".repeat(50_000), "z"])], []);
    expect(rows[0].value).toHaveLength(MAX_VALUE_CHARS);
    expect(rows[0].shortened).toBe(true);
    expect(rows[1].value[0]).toHaveLength(MAX_VALUE_CHARS);
    expect(rows[1].value[1]).toBe("z");
    expect(rows[1].shortened).toBe(true);
  });

  it("keeps a 2500 character answer whole: it is not shortened, and it still says it was read back", () => {
    const answer = "word ".repeat(500);
    const [kept] = snapshotRows([row("Why us", answer)], []);
    expect(kept.value).toBe(answer);
    expect(kept).not.toHaveProperty("shortened");
    expect(rowsFromSnapshot([kept]).rows[0]).toMatchObject({ value: answer, read_back: true });
  });

  it("a value as long as the live read-back's own limit may be only its start: it counts as cut", () => {
    expect(snapshotRows([row("Why us", "x".repeat(MAX_VALUE_CHARS))], [])[0].shortened).toBe(true);
    expect(snapshotRows([row("Why us", "x".repeat(MAX_VALUE_CHARS - 1))], [])[0]).not.toHaveProperty("shortened");
  });

  it("caps a list at the server's limit of items", () => {
    const [kept] = snapshotRows([row("Skills", Array.from({ length: MAX_LIST_ITEMS + 5 }, (_, i) => `s${i}`))], []);
    expect(kept.value).toHaveLength(MAX_LIST_ITEMS);
    expect(kept.shortened).toBe(true);
  });

  it("keeps the mark through a second pass (the storage layer runs snapshotRows again) and drops it from a withheld row", () => {
    const once = snapshotRows([row("Why us", "x".repeat(30_000)), row("Desired salary", "1")], []);
    const twice = snapshotRows(once, []);
    expect(twice[0].shortened).toBe(true);
    expect(twice[1].value).toBe(WITHHELD);
    expect(twice[1].shortened).toBeUndefined();
  });

  it("does not mutate its input", () => {
    const input = [row("Desired salary")];
    const copy = JSON.stringify(input);
    snapshotRows(input, []);
    expect(JSON.stringify(input)).toBe(copy);
  });
});
