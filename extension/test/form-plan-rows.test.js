import { getFormPlan, saveFormPlan } from "../src/bindings.js";
import { describe, expect, it } from "vitest";
import { SKIP_WORDS, copyItems, leftToApplicant, reportRows, restOf, toFillPlan } from "../src/form-plan-rows.js";
import { loadPage } from "./helpers.js";

const field = (id, label, widget, over = {}) => ({ id, label, widget, required: false, options: null, ...over });
const fields = [
  field("jf-1", "First name", "text"),
  field("jf-2", "Why us?", "textarea"),
  field("jf-3", "Work authorization", "select"),
  field("jf-4", "School", "typeahead"),
  field("jf-5", "I agree to the privacy notice", "checkbox"),
  field("jf-6", "Resume", "file"),
  field("jf-7", "Remote?", "radio"),
];
const bankRow = (id, widget, over = {}) => ({ id, widget, action: "bank", source: "bank", key: "k", ...over });
// `current` is the scan now, `planned` the inventory the panel sent when it started the plan.
const fill = (rows, current = fields, planned = fields) => toFillPlan(rows, current, planned);
const report = (planRows, exec, readBack = {}, skipped = [], combo = null, current = fields, planned = fields) =>
  reportRows(planRows, exec, current, readBack, skipped, combo, planned);

describe("toFillPlan", () => {
  it("turns bank, ask and draft rows into applyPlan items", () => {
    const rows = [
      bankRow("jf-1", "text", { value: "Jordan" }),
      { id: "jf-2", widget: "textarea", action: "ask", source: "user", text: "Because of the mission." },
      { id: "jf-2", widget: "textarea", action: "draft", source: "generated", text: "Second text for the same field" },
      bankRow("jf-3", "select", { value: "Yes", chosen_option: "Yes, I am authorized" }),
      bankRow("jf-7", "radio", { value: "Yes", chosen_option: "Yes" }),
    ];
    expect(fill(rows)).toEqual([
      { id: "jf-1", label: "First name", widget: "text", action: "fill", value: "Jordan" },
      { id: "jf-2", label: "Why us?", widget: "textarea", action: "fill", value: "Because of the mission." },
      { id: "jf-3", label: "Work authorization", widget: "select", action: "fill", value: "Yes", chosen_option: "Yes, I am authorized" },
      { id: "jf-7", label: "Remote?", widget: "radio", action: "fill", value: "Yes", chosen_option: "Yes" },
    ]);
  });

  it("toFillPlan drops checkbox even if planned", () => {
    const rows = [bankRow("jf-5", "checkbox", { value: "true" }), bankRow("jf-6", "file", { value: "x" })];
    expect(fill(rows)).toEqual([]);
  });

  it("toFillPlan drops a draft or ask with no text", () => {
    const rows = [
      { id: "jf-2", widget: "textarea", action: "draft", source: "generated" },
      { id: "jf-1", widget: "text", action: "ask", source: "user", text: "" },
    ];
    expect(fill(rows)).toEqual([]);
  });

  it("drops a row whose field is not in the current scan, and one whose widget changed", () => {
    const rows = [bankRow("jf-99", "text", { value: "x" }), bankRow("jf-1", "select", { value: "x", chosen_option: "x" })];
    expect(fill(rows)).toEqual([]);
  });

  it("typeahead carries option_texts", () => {
    const rows = [bankRow("jf-4", "typeahead", { value: "MIT", option_texts: ["Massachusetts Institute of Technology", "MIT"] })];
    expect(fill(rows)).toEqual([
      { id: "jf-4", label: "School", widget: "typeahead", action: "fill", value: "MIT", option_texts: ["Massachusetts Institute of Technology", "MIT"] },
    ]);
  });

  it("a dropdown row with no option texts is dropped, and attach rows never become items", () => {
    const rows = [bankRow("jf-4", "typeahead", { value: "MIT" }), { id: "jf-6", widget: "file", action: "attach", source: "file", file: "resume" }];
    expect(fill(rows)).toEqual([]);
  });

  describe("the page changed since the plan", () => {
    const planned = [field("jf-1", "First name", "text"), field("jf-2", "Phone", "text"), field("jf-3", "Email", "text")];
    const phone = bankRow("jf-2", "text", { value: "555-0100" });

    it("a field inserted above shifts the ids: the row follows its own field by label and widget, never another field's id", () => {
      const shifted = [field("jf-1", "Preferred name", "text"), field("jf-2", "First name", "text"), field("jf-3", "Phone", "text")];
      expect(fill([phone], shifted, planned)).toEqual([{ id: "jf-3", label: "Phone", widget: "text", action: "fill", value: "555-0100" }]);
      const rows = report([{ id: "jf-2", action: "bank" }], [phone], { "jf-3": "555-0100", "jf-2": "Jordan" }, [], null, shifted, planned);
      expect(rows[0]).toMatchObject({ id: "jf-2", outcome: "filled", why: "", label: "Phone" }); // read back at the field's new id
    });

    it("a field whose label no longer exists on the page is stale, however the ids moved", () => {
      const shifted = [field("jf-1", "Preferred name", "text"), field("jf-2", "First name", "text"), field("jf-3", "Mobile", "text")];
      expect(fill([phone], shifted, planned)).toEqual([]);
      const rows = report([{ id: "jf-2", action: "bank" }], [phone], { "jf-2": "555-0100", "jf-3": "555-0100" }, [], null, shifted, planned);
      expect(rows[0]).toMatchObject({ outcome: "not-filled", why: SKIP_WORDS.stale, label: "Phone" });
    });

    it("two fields with the same label and widget are both stale: nothing is typed in either, and both rows say so", () => {
      const twice = [field("jf-1", "Company", "text"), field("jf-2", "Company", "text")];
      const rowsFor = [bankRow("jf-1", "text", { value: "Initech" }), bankRow("jf-2", "text", { value: "Globex" })];
      expect(fill(rowsFor, twice, twice)).toEqual([]);
      const shifted = [field("jf-1", "Intro", "text"), field("jf-2", "Company", "text"), field("jf-3", "Company", "text")];
      expect(fill(rowsFor, shifted, twice)).toEqual([]);
      const rows = report([{ id: "jf-1", action: "bank" }, { id: "jf-2", action: "bank" }], rowsFor, { "jf-2": "Initech", "jf-3": "Globex" }, [], null, shifted, twice);
      expect(rows.map((r) => [r.outcome, r.why])).toEqual([["not-filled", SKIP_WORDS.stale], ["not-filled", SKIP_WORDS.stale]]);
    });

    it("a pair repeated only in the plan, with one such field left, is stale too", () => {
      const twice = [field("jf-1", "Company", "text"), field("jf-2", "Company", "text")];
      expect(fill([bankRow("jf-1", "text", { value: "Initech" })], [field("jf-1", "Company", "text")], twice)).toEqual([]);
    });

    it("the same id with a different label is stale", () => {
      const relabelled = [planned[0], field("jf-2", "Preferred name", "text"), planned[2]];
      expect(fill([phone], relabelled, planned)).toEqual([]);
    });

    it("an unchanged field (label folded for case and spaces) is filled, with the planned label", () => {
      const current = [planned[0], field("jf-2", "phone", "text"), planned[2]];
      expect(fill([phone], current, planned)).toEqual([{ id: "jf-2", label: "Phone", widget: "text", action: "fill", value: "555-0100" }]);
      const rows = report([{ id: "jf-2", action: "bank" }], [phone], { "jf-2": "555-0100" }, [], null, current, planned);
      expect(rows[0]).toMatchObject({ outcome: "filled", why: "" });
    });

    it("a field the plan inventory never had is stale; no inventory at all is stale too", () => {
      expect(fill([phone], planned, [planned[0]])).toEqual([]);
      expect(toFillPlan([phone], planned, undefined)).toEqual([]);
    });
  });
});

describe("reportRows", () => {
  const plan = (id, action, over = {}) => ({ id, action, ...over });

  it("report stale field reads plan again", () => {
    const rows = report([plan("jf-99", "bank", { key: "k" })], [bankRow("jf-99", "text", { value: "Jordan" })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "jf-99", outcome: "not-filled", why: SKIP_WORDS.stale });
    expect(SKIP_WORDS.stale).toBe("the page changed since the plan: plan again");
  });

  it("every row on a vanished field reads stale, whatever its action", () => {
    const current = [field("jf-1", "First name", "text")];
    const plans = [
      plan("jf-2", "ask", { question: "Why us?" }), plan("jf-3", "draft", { draft: 1 }), plan("jf-4", "bank", { key: "k" }),
      plan("jf-5", "yours", { reason: "consent" }), plan("jf-7", "copy", { key: "k" }), plan("jf-6", "attach", { file: "resume" }),
    ];
    const rows = report(plans, [], {}, [], null, current, fields);
    expect(rows.map((r) => [r.outcome, r.why])).toEqual(plans.map(() => ["not-filled", SKIP_WORDS.stale]));
    expect(rows[0].label).toBe("Why us?");
  });

  it("report yours row has reason", () => {
    const rows = report(
      [plan("jf-5", "yours", { reason: "a consent is yours to tick" }), plan("jf-1", "copy", { key: "email", reason: "stays copy-only" })],
      [],
    );
    expect(rows.map((r) => [r.id, r.outcome, r.reason, r.plan])).toEqual([
      ["jf-5", "yours", "a consent is yours to tick", "yours"],
      ["jf-1", "yours", "stays copy-only", "copy"],
    ]);
    expect(rows[0].label).toBe("I agree to the privacy notice");
  });

  it("report filled when readBack equals planned", () => {
    const exec = [
      bankRow("jf-1", "text", { value: "Jordan" }),
      bankRow("jf-3", "select", { value: "Yes", chosen_option: "Yes, I am authorized" }),
      bankRow("jf-4", "typeahead", { value: "MIT", option_texts: ["Massachusetts Institute of Technology", "MIT"] }),
      { id: "jf-2", widget: "textarea", action: "ask", source: "user", text: "Because  of\nthe mission." },
    ];
    const plans = [plan("jf-1", "bank"), plan("jf-3", "bank"), plan("jf-4", "bank"), plan("jf-2", "ask")];
    const readBack = { "jf-1": "Jordan", "jf-3": "Yes, I am authorized", "jf-4": "MIT", "jf-2": "Because of the mission." };
    const rows = report(plans, exec, readBack, [], { filled: ["jf-4"], skipped: [] });
    expect(rows.map((r) => r.outcome)).toEqual(["filled", "filled", "filled", "filled"]);
    expect(rows[0]).toMatchObject({ source: "bank", plan: "bank", why: "" });
  });

  it("a different option read back is not filled", () => {
    const exec = [bankRow("jf-3", "select", { value: "Yes", chosen_option: "Yes, I am authorized" })];
    const rows = report([plan("jf-3", "bank")], exec, { "jf-3": "No" });
    expect(rows[0]).toMatchObject({ outcome: "not-filled", why: SKIP_WORDS.notKept });
  });

  // The executors (fill.js, combo.js) match with dom.fold: case, spacing and compatibility forms do not matter, so the read-back compares the same way.
  it("a select or radio is filled when the page holds the option whatever its case or spacing", () => {
    const exec = [bankRow("jf-3", "select", { value: "Yes", chosen_option: "Yes, I am authorized" })];
    expect(report([plan("jf-3", "bank")], exec, { "jf-3": "yes,  I am authorized" })[0].outcome).toBe("filled");
    const radio = [bankRow("jf-7", "radio", { value: "Yes" })];
    expect(report([plan("jf-7", "bank")], radio, { "jf-7": "yes" })[0].outcome).toBe("filled");
    expect(report([plan("jf-7", "bank")], radio, { "jf-7": "Yes" })[0].outcome).toBe("filled");
    expect(report([plan("jf-7", "bank")], radio, { "jf-7": "Maybe" })[0]).toMatchObject({ outcome: "not-filled", why: SKIP_WORDS.notKept });
  });

  it("a select or radio filled by the bank value (the chosen option was not offered) is not reported as kept-out", () => {
    const exec = [bankRow("jf-3", "select", { value: "Yes", chosen_option: "[amount]-[amount] employees" })];
    expect(report([plan("jf-3", "bank")], exec, { "jf-3": "Yes" })[0].outcome).toBe("filled");
    expect(report([plan("jf-3", "bank")], exec, { "jf-3": "[amount]-[amount] employees" })[0].outcome).toBe("filled");
    expect(report([plan("jf-3", "bank")], exec, { "jf-3": "No" })[0].outcome).toBe("not-filled");
  });

  it("a type-ahead is filled when the page committed the live option the proposal folds to", () => {
    const exec = [bankRow("jf-4", "typeahead", { value: "united states", option_texts: ["united states", "USA"] })];
    expect(report([plan("jf-4", "bank")], exec, { "jf-4": "United States" }, [], { filled: ["jf-4"], skipped: [] })[0].outcome).toBe("filled");
    expect(report([plan("jf-4", "bank")], exec, { "jf-4": "United States of America" }, [], { filled: ["jf-4"], skipped: [] })[0].outcome).toBe("not-filled");
  });

  it("the panel's fold gives the answer dom.fold gives for the same texts (a drift pin: the report must judge as the page scripts match)", () => {
    const { jf } = loadPage("<p></p>");
    const texts = ["United States", "  united  states ", "Ｙｅｓ", "Café\u0085x", "A\n\tB"];
    for (const text of texts) {
      const exec = [bankRow("jf-3", "select", { value: text })];
      expect(report([plan("jf-3", "bank")], exec, { "jf-3": jf.dom.fold(text) })[0].outcome, text).toBe("filled");
      expect(report([plan("jf-3", "bank")], exec, { "jf-3": jf.dom.fold(text).toUpperCase() })[0].outcome, text).toBe("filled");
    }
  });

  it("text is compared with the same fold", () => {
    const exec = [{ id: "jf-2", widget: "textarea", action: "ask", source: "user", text: "Because of the Mission." }];
    expect(report([plan("jf-2", "ask")], exec, { "jf-2": "because of the mission." })[0].outcome).toBe("filled");
    expect(report([plan("jf-2", "ask")], exec, { "jf-2": "something else" })[0].outcome).toBe("not-filled");
  });

  it("a skipped item reports the page reason in fixed words, never a value", () => {
    const exec = [
      bankRow("jf-1", "text", { value: "SECRET-VALUE" }),
      bankRow("jf-3", "select", { value: "Yes", chosen_option: "Yes" }),
      bankRow("jf-4", "typeahead", { value: "MIT", option_texts: ["MIT"] }),
    ];
    const skipped = [
      { id: "jf-1", reason: "already-filled" },
      { id: "jf-3", reason: "no option matches the planned answer" },
    ];
    const combo = { filled: [], skipped: [{ id: "jf-4", reason: "linkedin" }] };
    const rows = report([plan("jf-1", "bank"), plan("jf-3", "bank"), plan("jf-4", "bank")], exec, {}, skipped, combo);
    expect(rows.map((r) => r.why)).toEqual([SKIP_WORDS.alreadyFilled, SKIP_WORDS.noOption, SKIP_WORDS.linkedin]);
    expect(JSON.stringify(rows)).not.toContain("SECRET-VALUE");
  });

  it("ask without an answer and an unapproved draft are pending", () => {
    const rows = report([plan("jf-1", "ask", { question: "Pronouns?" }), plan("jf-2", "draft", { draft: 1 })], []);
    expect(rows.map((r) => r.outcome)).toEqual(["pending", "pending"]);
  });

  it("an attach row is filled when the file input holds the planned name, else not filled with its real reason", () => {
    const name = "Jordan-Example-Resume-Acme.pdf";
    const exec = [{ id: "jf-6", widget: "file", action: "attach", source: "file", file: name }];
    expect(report([plan("jf-6", "attach", { file: "resume" })], exec, { "jf-6": name })[0].outcome).toBe("filled");
    expect(report([plan("jf-6", "attach", { file: "resume" })], [])[0]).toMatchObject({ outcome: "not-filled", why: SKIP_WORDS.noFile });
    expect(report([plan("jf-6", "attach", { file: "none" })], [])[0].outcome).toBe("yours");
  });

  describe("a file that was not attached says why, in fixed words", () => {
    const resume = "Jordan-Example-Resume-Acme.pdf";
    const attachPlan = [plan("jf-6", "attach", { file: "resume" })];
    const exec = [{ id: "jf-6", widget: "file", action: "attach", source: "file", file: resume }];
    const why = (attachInfo, execRows = exec) => reportRows(attachPlan, execRows, fields, {}, [], null, fields, attachInfo)[0].why;

    it.each([
      ["already has a file", SKIP_WORDS.hasFile],
      ["this field does not accept a PDF", SKIP_WORDS.fileType],
      ["this field does not accept the cover letter file types (PDF or text); the cover letter is not converted", SKIP_WORDS.fileType],
      ["skipped: you chose to skip the cover letter", SKIP_WORDS.coverSkipped],
      ["more than one resume field: attach it yourself", SKIP_WORDS.manyFields],
      ["a hidden upload field with nothing visible to go with it: attach it yourself", SKIP_WORDS.hiddenUpload],
      ["no resume PDF in the job folder", SKIP_WORDS.noFile],
      ["more than one cover letter file in the job folder", SKIP_WORDS.noFile],
      ["the planned file is not in the job folder", SKIP_WORDS.noFile],
      ["dropped on the upload area; check that the page shows the file", SKIP_WORDS.dropUnverified],
      ["the page changed since the scan: rescan and try again", SKIP_WORDS.stale],
      ["the manager did not hand over that file: attach it yourself", SKIP_WORDS.notAttached],
      ["something nobody has seen", SKIP_WORDS.notAttached],
    ])("the attach review line %j reads %j", (reason, words) => {
      expect(why({ review: [{ id: "jf-6", reason }], refusal: false })).toBe(words);
    });

    it("the documents-not-ready sentence is for the gate refusal only", () => {
      expect(why({ review: [], refusal: true })).toBe(SKIP_WORDS.gate);
      expect(why({ review: [], refusal: false })).toBe(SKIP_WORDS.notAttached);
      expect(why(null)).toBe(SKIP_WORDS.notAttached);
    });

    it("an attach row with no executable row (the manager left it out: no single file of that kind) says so, not the gate", () => {
      expect(why({ review: [], refusal: false }, [])).toBe(SKIP_WORDS.noFile);
      expect(SKIP_WORDS.gate).not.toBe(SKIP_WORDS.noFile);
    });

    it("a review line of another row does not give this row its reason", () => {
      expect(why({ review: [{ id: "jf-7", reason: "already has a file" }], refusal: false })).toBe(SKIP_WORDS.notAttached);
    });

    it("an attached file is still filled whatever the review says", () => {
      const rows = reportRows(attachPlan, exec, fields, { "jf-6": resume }, [], null, fields, { review: [{ id: "jf-6", reason: "already has a file" }], refusal: false });
      expect(rows[0].outcome).toBe("filled");
    });
  });

  it("a checkbox the exec rows still carry is refused, not filled", () => {
    const exec = [bankRow("jf-5", "checkbox", { value: "true" })];
    const rows = report([plan("jf-5", "bank")], exec, { "jf-5": "true" });
    expect(rows[0]).toMatchObject({ outcome: "not-filled", why: SKIP_WORDS.refusedWidget });
  });
});

describe("what earlier plans left to the applicant", () => {
  const field = (id, label, widget = "text") => ({ id, label, widget });
  const first = leftToApplicant([], [{ id: "a", action: "copy", key: "salary-expectation" }, { id: "b", action: "yours" }, { id: "c", action: "bank", key: "x" }], [field("a", "Expected salary"), field("b", "Signature"), field("c", "Name")]);

  it("keeps labels and bank keys only, and survives the next plan", () => {
    expect(first).toEqual([{ label: "Expected salary", widget: "text", action: "copy", key: "salary-expectation" }, { label: "Signature", widget: "text", action: "yours", key: null }]);
    const second = leftToApplicant(first, [{ id: "z", action: "yours" }], [field("z", "Notice period")]);
    expect(second.map((one) => one.label)).toEqual(["Expected salary", "Signature", "Notice period"]);
  });

  it("is never planned again, whatever id the field has now", () => {
    const now = [field("9", "Expected salary"), field("8", "Signature"), field("7", "Team size")];
    expect(restOf(now, {}, first, []).map((one) => one.label)).toEqual(["Team size"]);
  });

  it("gives the record only the copy-only fields, by the id they have now", () => {
    expect(copyItems(first, [field("9", "Expected salary"), field("8", "Signature")])).toEqual([{ id: "9", label: "Expected salary", widget: "text", action: "copy", key: "salary-expectation" }]);
  });

  it("is still known after the panel is closed and opened, the newest first to stay, and holds no answer", async () => {
    const store = {};
    const session = { get: async (key) => (typeof key === "string" ? { [key]: store[key] } : { ...store }), set: async (items) => { Object.assign(store, structuredClone(items)); }, remove: async (key) => { delete store[key]; } };
    const many = Array.from({ length: 400 }, (_, i) => ({ label: `Question ${i}`, widget: "text", action: "yours", key: null }));
    await saveFormPlan(session, 7, { job: "acme", n: 1, url: "https://jobs.example.com/a", planned: [], left: [...many, { ...first[0], value: "123456" }], report: null });
    const kept = await getFormPlan(session, 7);
    expect(kept.left.at(-1)).toEqual(first[0]);
    expect(JSON.stringify(store)).not.toContain("123456");
  });

  it("a remark added to the label does not make it a new question; a longer question is one", () => {
    const left = [{ label: "Amount", widget: "text", action: "copy", key: null }];
    const now = [field("1", "Amount This field is required"), field("2", "Amount of experience")];
    expect(restOf(now, {}, left, []).map((one) => one.id)).toEqual(["2"]);
    expect(copyItems(left, now).map((one) => one.id)).toEqual(["1"]);
  });
});
