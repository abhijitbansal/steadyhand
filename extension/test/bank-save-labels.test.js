// Save to bank: the panel refuses every question in the shared table (tests/fixtures/bank-add-labels.json) that the manager refuses,
// and allows the ordinary ones. local/lib/ext-bank-add.test.ts checks the manager against the same lists, so the two cannot drift.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canSaveToBank } from "../src/bank-save-actions.js";

const LABELS = JSON.parse(readFileSync(new URL("../../tests/fixtures/bank-add-labels.json", import.meta.url), "utf8"));
const row = (label, over = {}) => ({ id: "jf-1", label, widget: "text", action: "manual", key: null, value: null, chosen_option: null, reason: "", ...over });

describe("canSaveToBank against the shared label table", () => {
  it.each(LABELS.refuse)("refuses %s", (label) => {
    expect(canSaveToBank(row(label))).toBe(false);
  });
  it.each(LABELS.allow)("allows %s", (label) => {
    expect(canSaveToBank(row(label))).toBe(true);
  });
  it("refuses a filled, copy, suggested or ambiguous row, a checkbox and a file, whatever the label", () => {
    const label = "What time zone are you in?";
    for (const over of [{ action: "fill" }, { action: "copy" }, { action: "suggest" }, { reason: "ambiguous: matches a, b" }, { widget: "checkbox" }, { widget: "file" }, { widget: "unknown" }]) {
      expect(canSaveToBank(row(label, over)), JSON.stringify(over)).toBe(false);
    }
  });
});
