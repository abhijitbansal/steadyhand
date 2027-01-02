// The pure part of an Apply run in the panel (apply-run-flow.js).
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api.js";
import { answerMark, endText, holdList, isAnswered, isSamePage, isTurned, leftOver, refusalText } from "../src/apply-run-flow.js";
import { payAnswers, shownSums, typedSums } from "../src/apply-run-pay.js";

const field = (id, label, widget = "text") => ({ id, label, widget });
const row = (id, label, kind, more = {}) => ({ id, label, widget: "text", required: true, options: null, kind, why: "", ...more });
const meet = (a, b) => [...typedSums(a)].some((one) => shownSums(b).has(one));

describe("the same sum in other clothes", () => {
  it.each([
    ["412,500", "You asked for 412500 USD"], ["$412,500.00", "412.500,00 EUR"], ["412500", "412 500"], ["250", "$250,000"], ["250k", "250,000"], ["200,000 - 250,000", "up to 250K"],
    ["412,500", "412,500\n300 Main Street"], ["412,500", "Room 120 412,500"], ["412 500", "412,500,7"], ["412,500", "USD.412,500"], ["1.2 million", "$1,200,000"], ["1.235M", "1,235,000"], ["1,2 Mio", "$1.2M"], ["412.5k", "412500.00"], ["250", "Desired salary: 250"], ["250,000", "250 USD"], ["45,00,000", "4,500,000"], ["45 lakh", "4500000"], ["120 000 150 000", "up to $150,000"], ["120 000 150 000", "from 120000"], ["1 200 000", "$1.2M"], ["$2000", "pay: $2,000"], ["４１２,５００", "412,500"],
  ])("%s is found in: %s", (a, b) => expect(meet(a, b)).toBe(true));
  it.each([["412,500", "412,501"], ["412,500", "Job 1412500"], ["250", "Room 25"], ["412,500", "in 2027"], ["500,000", "Use at most 500 characters"], ["250,000", "Salary: say it in 250 words"], ["401,000", "salary and a 401(k), 401k match"], ["412,500", "412\n500"], ["250", "350 250,300"], ["500,000", "Requirements: you led 500 engineers"], ["250,000", "Expected travel: 250 miles"], ["412 500", "500,000 customers"], ["2027", "© 2027"]])("%s is not found in: %s", (a, b) => expect(meet(a, b)).toBe(false));
  it("keeps nothing of the sum itself", () => expect(JSON.stringify([...typedSums("412,500")])).not.toMatch(/412,?500/));
  it("a text without a number has none", () => expect(typedSums("Open to discuss").size).toBe(0));
});

describe("a pay answer on the page", () => {
  it("that is only begun is no figure: the next page may say 2 of 3", () => {
    expect(typedSums("2").size).toBe(0);
    expect(typedSums("85 to 90").size).toBe(0);
    for (const typed of ["270", "95k", "270,000"]) expect(typedSums(typed).size).toBe(1);
  });
  const fields = [field("f1", "Desired salary"), field("f2", "First name"), field("f3", "Years of experience")];
  it("is a pay question that holds a number", () => expect(payAnswers(fields, { f1: "412,500", f2: "Jordan", f3: "12" })).toEqual(["412,500"]));
  it("an empty one, or one in words, is none", () => {
    expect(payAnswers(fields, { f1: "", f2: "", f3: "" })).toEqual([]);
    expect(payAnswers(fields, { f1: "Open" })).toEqual([]);
  });
});

describe("what is held", () => {
  it("every scanned question but those Claude fills or asked about, and uploads without a file", () => {
    const fields = [field("f1", "First name"), field("f2", "Why"), field("f3", "Salary"), field("f4", "Terms"), field("f5", "Hidden"), field("s1", "Resume", "file"), field("s2", "Transcript", "file")];
    const form = { rows: [row("f1", "First name", "fill"), row("f2", "Why", "ask"), row("f3", "Salary", "yours"), row("f4", "Terms", "confirm")], slots: [{ id: "s1", label: "Resume", file: "a.pdf" }, { id: "s2", label: "Transcript", file: null }] };
    expect(holdList(fields, form).map((one) => [one.label, one.held])).toEqual([["First name", false], ["Why", false], ["Salary", true], ["Terms", true], ["Hidden", true], ["Resume", false], ["Transcript", true]]);
  });
});

describe("the page", () => {
  const before = [field("f1", "A"), field("f2", "B"), field("f3", "C")];
  it("is turned when fewer than half of its questions are left", () => {
    expect(isTurned(before, [field("f1", "A"), field("f2", "B"), field("f9", "D")])).toBe(false);
    expect(isTurned(before, [field("f1", "A"), field("f9", "D")])).toBe(true);
    expect(isTurned(before, [])).toBe(true);
    expect(isTurned([], before)).toBe(false);
  });
  it("is the same while each question has its number, and a masked amount is no change", () => {
    const form = { rows: [row("f1", "A", "fill"), row("f2", "Is [amount] fine?", "yours")] };
    expect(isSamePage([field("f1", "A"), field("f2", "Is $1 fine?")], form)).toBe(true);
    expect(isSamePage([field("f1", "B"), field("f2", "Is $1 fine?")], form)).toBe(false);
    expect(isSamePage([field("f1", "A")], form)).toBe(false);
  });
  it.each([["", false], ["x", true], [[], false], [["a"], true], [true, true], [false, false], ["false", false], [null, false], [undefined, false]])("%j is answered: %s", (raw, yes) => expect(isAnswered(raw)).toBe(yes));
});

describe("what is left", () => {
  const form = { rows: [row("f1", "First name", "fill"), row("f2", "Why", "ask", { required: false }), row("f3", "Salary", "yours"), row("f4", "I certify", "confirm")], slots: [{ id: "s1", label: "Resume", file: "a.pdf" }] };
  it("names the applicant's own and the required ones that are empty", () => expect(leftOver(form, new Map([["f4", true]]))).toEqual({ yours: ["Salary"], open: ["First name", "Resume"] }));
  it("nothing when no form was read", () => expect(leftOver(null, new Map())).toEqual({ yours: [], open: [] }));
});

describe("words", () => {
  it("a refusal is the manager's sentence, else what failed", () => {
    expect(refusalText(new ApiError(409, { error: "Not now." }), "No")).toBe("Not now.");
    expect(refusalText(new ApiError(0, null, "network"), "No")).toContain("No: the local manager did not answer");
    expect(refusalText(new TypeError("secret page text"), "No")).not.toContain("secret");
  });
  it("an unknown reason still says that Claude stopped", () => expect(endText("something-new", "x.test")).toContain("Claude stopped"));
});

describe("the same answer", () => {
  it("is known whatever the page does to its spacing, case or phone number", () => {
    expect(answerMark("Zoë Example")).toBe(3814439402); // jobfinder/applyrun_ask.py answer_mark says the same (its test names the same number)
    for (const [saved, shown] of [["Jordan", " jordan "], ["555-010-0199", "+1 (555) 010-0199"], ["Springfield, IL", "springfield,  il"], ["https://jordan.example.com", "https://jordan.example.com/"]]) expect(answerMark(shown)).toBe(answerMark(saved));
    for (const [saved, shown] of [["jordan@example.com", "jordan@example.co"], ["555-010-0199", "555-010-0198"], ["Two weeks", "Two"], ["12", "2"]]) expect(answerMark(shown)).not.toBe(answerMark(saved));
  });
});
