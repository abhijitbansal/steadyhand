/** The sentences a refused answer or plan start may carry: each repeats text of the Python source (read here), and only the sentence comes back, never the stderr around it. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ANSWER_REFUSALS, FORM_PLAN_REFUSALS, knownRefusal } from "./lane-refusals";

const read = (name: string): string => readFileSync(path.join(import.meta.dirname, "..", "..", "jobfinder", name), "utf8");

describe("knownRefusal", () => {
  it("returns the one sentence it knows and nothing around it, and null for anything else", () => {
    expect(knownRefusal("error: [Errno 28] No space left: '/Users/x/y' the form has more than 150 fields.\n", FORM_PLAN_REFUSALS)).toBe("the form has more than 150 fields");
    expect(knownRefusal("error: [Errno 28] No space left on device: '/Users/x/y'", FORM_PLAN_REFUSALS)).toBeNull();
    expect(knownRefusal("anything with the word SPECIAL in it", ["SPECIAL"])).toBe("SPECIAL");
    expect(knownRefusal("", ANSWER_REFUSALS)).toBeNull();
  });
});

describe("the form-plan table follows jobfinder/formplan_request.py", () => {
  it("every sentence of its SENTENCES table except the withheld one (the runner keeps the slot for that) is known", () => {
    const table = /SENTENCES = \{([\s\S]*?)\n\}/.exec(read("formplan_request.py"))?.[1] ?? "";
    const sentences = [...table.matchAll(/^\s+"(\w+)": f?"([^"]+)",?$/gm)].map((m) => ({ kind: m[1], text: m[2].replace(/\{[^}]*\}/g, "7") }));
    expect(sentences.length).toBeGreaterThanOrEqual(14);
    for (const { kind, text } of sentences) {
      if (kind === "withheld") continue;
      expect(knownRefusal(`error: ${text}`, FORM_PLAN_REFUSALS), kind).toBe(text);
    }
  });

  it("the number-space sentence matches the source", () => {
    expect(read("formplan_request.py")).toContain('f"all {MAX_NUMBER} plan numbers of this job are used"');
    expect(knownRefusal("all 99 plan numbers of this job are used", FORM_PLAN_REFUSALS)).toBe("all 99 plan numbers of this job are used");
  });
});

describe("the answer table follows jobfinder/answers.py", () => {
  it.each([
    ["the question is empty", "the question is empty"],
    ["a job in status {status} takes no answer draft (allowed: {', '.join(ANSWER_JOB_STATUSES)})", "a job in status found takes no answer draft (allowed: pursue, tailored)"],
    ["the job has no posting text (jd.md)", "the job has no posting text (jd.md)"],
    ["all {MAX_NUMBER} answer numbers of this job are used", "all 99 answer numbers of this job are used"],
    ["--max-chars must be a whole number from {MIN_MAX_CHARS} to {MAX_MAX_CHARS}", "--max-chars must be a whole number from 100 to 2000"],
    ["no such job", "no such job"],
  ])("%s", (template, sample) => {
    expect(read("answers.py")).toContain(template);
    expect(knownRefusal(`error: ${sample}`, ANSWER_REFUSALS)).toBe(sample);
  });
});
