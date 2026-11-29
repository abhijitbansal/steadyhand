import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANSWER_JOB_STATUSES, ANSWER_RULES, ANSWER_STATES, DEFAULT_ANSWER_CHARS, MAX_QUESTION_CHARS, RULE_TEXT, answerChars, canDraft, isFreeText, ruleText } from "../src/answer-flow.js";
import { recordReport } from "../src/record-flow.js";

const ROOT = new URL("../../", import.meta.url);
const ANSWERS_TS = new URL("local/lib/answers.ts", ROOT);

describe("the answer constants", () => {
  it("states, job statuses and rules are the plan's, in order", () => {
    expect([...ANSWER_STATES]).toEqual(["queued", "running", "ready", "needs-edits", "held", "failed", "cancelled"]);
    expect([...ANSWER_JOB_STATUSES]).toEqual(["pursue", "tailored", "applied", "screen", "interview"]);
    expect([...ANSWER_RULES]).toEqual([
      "claims-missing", "claims-invalid", "source-not-verbatim", "source-too-short", "number-not-in-source", "too-long", "empty", "money", "comp-term", "grievance-term", "confidential-term", "pronoun",
    ]);
    expect(DEFAULT_ANSWER_CHARS).toBe(600);
    expect(MAX_QUESTION_CHARS).toBe(1000);
  });

  it("every rule has one sentence, and none names the comp scan or quotes a value", () => {
    for (const rule of ANSWER_RULES) {
      expect(RULE_TEXT[rule], rule).toMatch(/\S/);
      expect(RULE_TEXT[rule], rule).not.toMatch(/comp scan|salary figure/i);
    }
    expect(Object.keys(RULE_TEXT).sort()).toEqual([...ANSWER_RULES].sort());
  });

  it("an unknown rule shows its own name", () => {
    expect(ruleText("brand-new-rule")).toBe("brand-new-rule");
    expect(ruleText("too-long")).toBe(RULE_TEXT["too-long"]);
  });

  it("only a job at a status that may start an answer can draft one", () => {
    for (const status of ANSWER_JOB_STATUSES) expect(canDraft({ status }), status).toBe(true);
    for (const status of ["found", "scored", "dismissed", "rejected", "withdrawn", "offer"]) expect(canDraft({ status }), status).toBe(false);
    expect(canDraft(null)).toBe(false);
  });

  it.skipIf(!existsSync(ANSWERS_TS))("match the manager's list in local/lib/answers.ts (runs after the merge)", () => {
    const ts = readFileSync(ANSWERS_TS, "utf8");
    const list = (name) => [...ts.match(new RegExp(`${name}[^=]*=\\s*[\\[(]([^\\])]*)[\\])]`))[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect([...ANSWER_STATES]).toEqual(list("ANSWER_STATES"));
    expect([...ANSWER_RULES]).toEqual(list("ANSWER_RULES"));
    expect([...ANSWER_JOB_STATUSES]).toEqual(list("ANSWER_JOB_STATUSES"));
  });
});

describe("isFreeText", () => {
  const long = "Tell us about a time you led a team through a difficult change";
  it.each([
    ["a manual textarea", { action: "manual" }, { widget: "textarea", label: "Why this role?" }, true],
    ["a fill textarea (the bank answers it)", { action: "fill" }, { widget: "textarea", label: "First name" }, false],
    ["a manual short text input", { action: "manual" }, { widget: "text", label: "Why this role?" }, false],
    ["a manual text input with a label of 40 characters or more", { action: "manual" }, { widget: "text", label: long }, true],
    ["a manual text input with a 39 character label", { action: "manual" }, { widget: "text", label: "x".repeat(39) }, false],
    ["a manual text input with a 40 character label", { action: "manual" }, { widget: "text", label: "x".repeat(40) }, true],
    ["a manual select", { action: "manual" }, { widget: "select", label: long }, false],
    ["a manual checkbox", { action: "manual" }, { widget: "checkbox", label: long }, false],
    ["a copy-only textarea", { action: "copy" }, { widget: "textarea", label: "Expected salary" }, false],
    ["a suggested textarea", { action: "suggest" }, { widget: "textarea", label: "Hobbies" }, false],
  ])("%s -> %s", (_name, item, field, expected) => {
    expect(isFreeText(item, field)).toBe(expected);
  });

  it("missing pieces are not free text", () => {
    expect(isFreeText(undefined, { widget: "textarea" })).toBe(false);
    expect(isFreeText({ action: "manual" }, undefined)).toBe(false);
  });

  it.each([
    "What are your salary expectations for this role?",
    "Desired compensation",
    "Expected base pay",
    "Social security number",
    "Date of birth",
    "Please give your passport number for the background check",
  ])("a pay or sensitive question (%s) is never offered a draft, whatever the widget", (label) => {
    expect(isFreeText({ action: "manual", label }, { widget: "textarea", label })).toBe(false);
    expect(isFreeText({ action: "manual", label }, { widget: "text", label: `${label} and more words to make it long` })).toBe(false);
  });

  it("a question that only contains an innocent word is still offered", () => {
    expect(isFreeText({ action: "manual" }, { widget: "textarea", label: "Why do you want to work at Acme?" })).toBe(true);
  });

  it("a field whose own maxlength is under the shortest draft (100) is not offered", () => {
    expect(isFreeText({ action: "manual" }, { widget: "textarea", label: "Why this role?", maxLength: 99 })).toBe(false);
    expect(isFreeText({ action: "manual" }, { widget: "textarea", label: "Why this role?", maxLength: 100 })).toBe(true);
  });
});

describe("answerChars", () => {
  it.each([
    [{ maxLength: 250 }, 250], [{ maxLength: 99 }, null], [{ maxLength: 1 }, null], [{ maxLength: 100 }, 100], [{ maxLength: 2000 }, 2000], [{ maxLength: 50_000 }, 2000],
    [{}, 600], [{ maxLength: 0 }, 600], [{ maxLength: -1 }, 600], [{ maxLength: "300" }, 600], [{ maxLength: 123.5 }, 600], [undefined, 600],
  ])("%j -> %j", (field, expected) => {
    expect(answerChars(field)).toBe(expected);
  });
});

describe("a drafted answer put in a field is recorded as generated", () => {
  const fields = [{ id: "jf-1", label: "Why this role?", widget: "textarea", required: false, options: null }, { id: "jf-2", label: "First name", widget: "text", required: false, options: null }];
  const plan = [
    { id: "jf-1", label: "Why this role?", widget: "textarea", action: "manual", key: null, value: null, chosen_option: null },
    { id: "jf-2", label: "First name", widget: "text", action: "fill", key: "first-name", value: "Jordan", chosen_option: null },
  ];
  const keyOf = (id) => ({ "jf-1": "textarea|Why this role?|0/1" })[id];
  const report = (seen, generated) => recordReport(plan, seen, fields, new Set(["text|First name|0/1"]), generated).rows;

  it("a row whose key is in the generated map and whose read-back equals the put text is source generated, guarded", () => {
    const rows = report({ "jf-1": "I would bring scale.", "jf-2": "Jordan" }, new Map([[keyOf("jf-1"), "I would bring scale."]]));
    expect(rows.find((r) => r.label === "Why this role?")).toMatchObject({ value: "I would bring scale.", source: "generated", guarded: true, read_back: true });
    expect(rows.find((r) => r.label === "First name")).toMatchObject({ source: "bank" });
  });

  it("is user again once the applicant changed the text", () => {
    const rows = report({ "jf-1": "I would bring scale and a bit more.", "jf-2": "Jordan" }, new Map([[keyOf("jf-1"), "I would bring scale."]]));
    const row = rows.find((r) => r.label === "Why this role?");
    expect(row).toMatchObject({ source: "user", read_back: true });
    expect(row.guarded).toBeUndefined();
  });

  it("is user when nothing was put in (no generated entry)", () => {
    const rows = report({ "jf-1": "typed by hand", "jf-2": "Jordan" }, new Map());
    expect(rows.find((r) => r.label === "Why this role?").source).toBe("user");
  });

  it("an empty field is no row, even with a generated entry", () => {
    const rows = report({ "jf-1": "", "jf-2": "Jordan" }, new Map([[keyOf("jf-1"), "I would bring scale."]]));
    expect(rows.find((r) => r.label === "Why this role?")).toBeUndefined();
  });

  it("the spacing and case of the read-back are folded before the comparison", () => {
    const rows = report({ "jf-1": "I would  bring SCALE.", "jf-2": "Jordan" }, new Map([[keyOf("jf-1"), "I would bring scale."]]));
    expect(rows.find((r) => r.label === "Why this role?").source).toBe("generated");
  });
});
