import { describe, expect, it } from "vitest";
import { REDACTED, WITHHELD, rowsFromSnapshot, snapshotRows } from "../src/record.js";

const row = (label, value, extra = {}) => ({ label, type: "text", value, source: "user", read_back: true, ...extra });

describe("rowsFromSnapshot: the rows a one-tap record may send", () => {
  it("drops every [withheld] row, lists its label as not captured, and keeps the rest unchanged", () => {
    const { rows, withheld } = rowsFromSnapshot([
      row("First name", "Jordan", { source: "bank", canonical_key: "first-name" }),
      row("Expected salary", WITHHELD),
      row("Why this role?", WITHHELD, { type: "textarea" }),
      row("Email", "a@example.test", { source: "bank", canonical_key: "email" }),
    ]);
    expect(rows.map((r) => r.label)).toEqual(["First name", "Email"]);
    expect(withheld).toEqual(["Expected salary", "Why this role?"]);
    expect(JSON.stringify(rows)).not.toContain(WITHHELD);
    expect(rows[0]).toEqual({ label: "First name", type: "text", value: "Jordan", source: "bank", read_back: true, canonical_key: "first-name" });
  });

  it("is what snapshotRows leaves behind: a copy-only or pay answer never comes out as a value", () => {
    const stored = snapshotRows(
      [row("Notice period", "3 months", { canonical_key: "notice" }), row("Desired pay", "999999"), row("Hobbies", "chess")],
      [{ action: "copy", key: "notice", label: "Notice period" }],
    );
    const { rows, withheld } = rowsFromSnapshot(stored);
    expect(rows.map((r) => r.label)).toEqual(["Hobbies"]);
    expect(withheld.sort()).toEqual(["Desired pay", "Notice period"]);
    expect(JSON.stringify(rows)).not.toMatch(/3 months|999999/);
  });

  it("drops a row with a pay label even if a snapshot (older, or damaged) still holds a real value there", () => {
    const { rows, withheld } = rowsFromSnapshot([row("Salary expectations", "250000"), row("Base pay", "120000", { canonical_key: "base-pay" }), row("City", "Austin")]);
    expect(rows.map((r) => r.label)).toEqual(["City"]);
    expect(withheld).toEqual(["Salary expectations", "Base pay"]);
  });

  it("drops a row whose bank key names pay even under an innocent label", () => {
    const { rows, withheld } = rowsFromSnapshot([row("Anything else?", "250000", { canonical_key: "salary-expectation" })]);
    expect(rows).toEqual([]);
    expect(withheld).toEqual(["Anything else?"]);
  });

  it("drops a list value that contains the placeholder", () => {
    const { rows, withheld } = rowsFromSnapshot([row("Languages", ["English", WITHHELD])]);
    expect(rows).toEqual([]);
    expect(withheld).toEqual(["Languages"]);
  });

  it("redacts a sensitive identifier again, as the live record does, whatever the snapshot holds", () => {
    const { rows } = rowsFromSnapshot([row("Social Security number", "123-45-6789"), row("Date of birth", "1990-01-01", { source: "bank" })]);
    expect(rows).toEqual([
      { label: "Social Security number", type: "text", value: REDACTED, source: "user", read_back: true },
      { label: "Date of birth", type: "text", value: REDACTED, source: "user", read_back: true },
    ]);
  });

  it("never lets an assumed row claim a read-back, and keeps only the keys the server accepts", () => {
    const { rows } = rowsFromSnapshot([row("Email", "a@example.test", { source: "assumed", read_back: true, guarded: true, token: "x", extra: 1 })]);
    expect(rows).toEqual([{ label: "Email", type: "text", value: "a@example.test", source: "assumed", read_back: false }]);
  });

  it("falls back to text for an unknown type, a user source for an unknown source, and skips rows with no label", () => {
    const { rows } = rowsFromSnapshot([row("Hobby", "chess", { type: "weird", source: "robot" }), row("", "x"), row("   ", "y"), null, "oops", { value: "z" }]);
    expect(rows).toEqual([{ label: "Hobby", type: "text", value: "chess", source: "user", read_back: true }]);
  });

  it("is a no-op for anything that is not a list", () => {
    for (const bad of [undefined, null, "x", 3, {}]) expect(rowsFromSnapshot(bad)).toEqual({ rows: [], withheld: [], shortened: [] });
  });

  it("sends a shortened row with read_back false (never as read back), without the mark, and lists it", () => {
    const { rows, shortened } = rowsFromSnapshot([
      row("Why this role?", "x".repeat(20_000), { type: "textarea", shortened: true }),
      row("Cover note", "y".repeat(20_000), { source: "bank", canonical_key: "cover-note", shortened: true }),
      row("City", "Austin"),
    ]);
    expect(rows.map((r) => [r.label, r.read_back])).toEqual([["Why this role?", false], ["Cover note", false], ["City", true]]);
    expect(rows.every((r) => !("shortened" in r))).toBe(true);
    expect(shortened).toEqual(["Why this role?", "Cover note"]);
  });

  it("lists a label once however many rows carry it", () => {
    expect(rowsFromSnapshot([row("Salary", WITHHELD), row("Salary", WITHHELD)]).withheld).toEqual(["Salary"]);
  });
});
