import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnswerBox, AnswerBoxView, ANSWER_BOX_JOB_STATUSES, ANSWER_ERROR_TEXT, ANSWER_RULE_TEXT, type AnswerBoxViewProps } from "@local/components/AnswerBox";
import { ANSWER_JOB_STATUSES, ANSWER_RULES, type AnswerStatus } from "@local/lib/answers";

const JOB = "2026-10-21-acme-vp";
const answer = (over: Partial<AnswerStatus> = {}): AnswerStatus => ({ job: JOB, n: 3, state: "ready", text: "I built a team to 31 people.", findings: [], error: null, max_chars: 600, own: false, ...over });

const props = (over: Partial<AnswerBoxViewProps> = {}): AnswerBoxViewProps => ({
  jobId: JOB, question: "", length: "600", answer: null, text: "", dirty: false, busy: false, error: null, copied: false,
  onQuestion: () => undefined, onLength: () => undefined, onDraft: () => undefined, onText: () => undefined, onCheck: () => undefined, onCopy: () => undefined, ...over,
});
const render = (over: Partial<AnswerBoxViewProps> = {}) => renderToStaticMarkup(<AnswerBoxView {...props(over)} />);
const disabled = (html: string, label: string) => new RegExp(`<button[^>]*disabled=""[^>]*>${label}</button>`).test(html);

describe("AnswerBox", () => {
  it("renders nothing for a job in a status that takes no answer", () => {
    for (const status of ["found", "scored", "skip", "dismissed", "rejected", "withdrawn", "declined", "accepted", "ghosted", "offer"]) {
      expect(renderToStaticMarkup(<AnswerBox csrf="t" jobId={JOB} status={status} />), status).toBe("");
    }
  });

  it("is there for pursue, tailored, applied, screen and interview", () => {
    for (const status of ["pursue", "tailored", "applied", "screen", "interview"]) {
      expect(renderToStaticMarkup(<AnswerBox csrf="t" jobId={JOB} status={status} />), status).toContain("Draft answer");
    }
  });

  it("names the same job statuses and rules as the service, and a sentence for every rule and every error word", () => {
    expect([...ANSWER_BOX_JOB_STATUSES]).toEqual([...ANSWER_JOB_STATUSES]);
    for (const rule of ANSWER_RULES) expect(ANSWER_RULE_TEXT[rule], rule).toMatch(/^[A-Z].*\.$/);
    expect(Object.keys(ANSWER_RULE_TEXT).sort()).toEqual([...ANSWER_RULES].sort());
    for (const word of ["timeout", "budget", "claude-error", "reported-failure", "no-result", "could-not-start"]) expect(ANSWER_ERROR_TEXT[word], word).toMatch(/\.$/);
  });

  it("uses only classes that local.css already has", () => {
    const css = readFileSync(path.join(import.meta.dirname, "..", "app", "local.css"), "utf8");
    const html = [render(), render({ answer: answer({ state: "needs-edits", findings: [{ rule: "too-long", claims: [] }] }), text: "x", error: "boom" }), render({ answer: answer({ state: "running", text: null }) })].join("");
    const classes = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
    for (const name of classes) expect(css, name).toContain(name);
    for (const name of ["lm-change", "lm-list", "lm-hint", "lm-primary"]) expect(html).toContain(name);
  });
});

describe("AnswerBoxView, before a draft", () => {
  it("has a Question box of at most 1000 characters, a Length of 600 and a Draft answer button disabled while the question is empty", () => {
    const html = render();
    expect(html).toContain("Question");
    expect(html).toMatch(/<textarea[^>]*maxLength="1000"/);
    expect(html).toMatch(/<input[^>]*value="600"/);
    expect(html).toContain("Length");
    expect(disabled(html, "Draft answer")).toBe(true);
  });

  it("enables Draft answer once there is a question and a length from 100 to 2000, and not while a request is going", () => {
    expect(disabled(render({ question: "Why us?" }), "Draft answer")).toBe(false);
    expect(disabled(render({ question: "Why us?", busy: true }), "Draft answer")).toBe(true);
    for (const length of ["99", "2001", "", "abc", "6.5"]) expect(disabled(render({ question: "Why us?", length }), "Draft answer"), length).toBe(true);
    for (const length of ["100", "2000"]) expect(disabled(render({ question: "Why us?", length }), "Draft answer"), length).toBe(false);
  });

  it("shows an error as it is, as an alert", () => {
    expect(render({ error: "Daily limit reached: 20." })).toMatch(/role="alert"[^>]*>Daily limit reached: 20\./);
    expect(render()).not.toContain('role="alert"');
  });
});

describe("AnswerBoxView, a draft in progress", () => {
  it("a waiting draft and a running one say so, and Draft answer is off for both", () => {
    const queued = render({ question: "Q", answer: answer({ state: "queued", text: null }) });
    expect(queued).toContain("Waiting for a free place");
    expect(disabled(queued, "Draft answer")).toBe(true);
    const running = render({ question: "Q", answer: answer({ state: "running", text: null }) });
    expect(running).toContain("Claude is drafting the answer.");
    expect(disabled(running, "Draft answer")).toBe(true);
    expect(running).not.toContain("Check again");
  });

  it("a failed draft says why in a sentence of ours and a cancelled one says it was cancelled", () => {
    expect(render({ answer: answer({ state: "failed", text: null, error: "budget" }) })).toContain(ANSWER_ERROR_TEXT.budget);
    expect(render({ answer: answer({ state: "failed", text: null, error: "no-result" }) })).toContain(ANSWER_ERROR_TEXT["no-result"]);
    expect(render({ answer: answer({ state: "cancelled", text: null }) })).toContain("cancelled");
  });

  it("a held draft says it touched a withheld value, and shows no text and no box", () => {
    const html = render({ answer: answer({ state: "held", text: null }), text: "SECRET" });
    expect(html).toContain("The draft was held because it touched a withheld value.");
    expect(html).not.toContain("SECRET");
    expect(html).not.toContain("Check again");
    expect(html).not.toContain("Copy");
  });
});

describe("AnswerBoxView, a draft to read", () => {
  it("a ready draft shows its text in an editable box with an enabled Copy and the place the file lives", () => {
    const html = render({ answer: answer(), text: "I built a team to 31 people." });
    expect(html).toContain("I built a team to 31 people.");
    expect(html).toMatch(/<textarea[^>]*data-testid="answer-text"/);
    expect(disabled(html, "Copy")).toBe(false);
    expect(html).toContain("answers/draft-3.md");
    expect(html).toContain("28/600");
    expect(disabled(html, "Check again")).toBe(true); // nothing to check until it is edited
  });

  it("a draft with findings lists one sentence per finding and turns Copy off", () => {
    const html = render({
      answer: answer({ state: "needs-edits", findings: [{ rule: "number-not-in-source", claims: [1] }, { rule: "pronoun", claims: [] }] }), text: "Grew it to 400.",
    });
    expect(html).toContain(ANSWER_RULE_TEXT["number-not-in-source"]);
    expect(html).toContain(ANSWER_RULE_TEXT.pronoun);
    expect((html.match(/<li/g) ?? []).length).toBe(2);
    expect(html).toContain("claim 2"); // claim numbers count from 1 on the page, 0 in the data
    expect(disabled(html, "Copy")).toBe(true);
    expect(html).not.toContain("number-not-in-source");
  });

  it("an edited draft turns Copy off until Check again says ready, and Check again is on for it", () => {
    const html = render({ answer: answer(), text: "Edited.", dirty: true });
    expect(disabled(html, "Copy")).toBe(true);
    expect(disabled(html, "Check again")).toBe(false);
    expect(disabled(render({ answer: answer(), text: "Edited.", dirty: true, busy: true }), "Check again")).toBe(true);
    expect(disabled(render({ answer: answer(), text: "  ", dirty: true }), "Check again")).toBe(true);
  });

  it("says when the text was copied", () => {
    expect(render({ answer: answer(), text: "x", copied: true })).toContain("Copied.");
    expect(render({ answer: answer(), text: "x" })).not.toContain("Copied.");
  });

  it("shows the draft escaped, never as markup", () => {
    const html = render({ answer: answer({ text: "<b>x</b>" }), text: "<b>x</b>" });
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});
