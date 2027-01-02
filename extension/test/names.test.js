// names.test.js: no name of a field is lost. A page can call a pay, consent or self-identification question by several names, and only one of them is
// the label; the others must reach the context, because the checks that keep such a question with the applicant read both.
import { describe, expect, it } from "vitest";
import { isFreeText } from "../src/answer-flow.js";
import { isApplicantsOwn, isTheirsByName } from "../src/bank-save-actions.js";
import { buildRecordRows, snapshotRows } from "../src/record.js";
import { loadPage } from "./helpers.js";

const scan = (body) => {
  const { jf, doc } = loadPage(`<!doctype html><body><form>${body}</form></body>`);
  return jf.scanForm(doc);
};
const isTheirs = (field) => isApplicantsOwn(field.label) || isApplicantsOwn(field.context);
const YES_NO = '<button type="button">Yes</button><button type="button">No</button>';

describe("a pay or self-identification question stays the applicant's under any name", () => {
  it.each([
    ["a helper question after a dead label", '<label for="dead">Expected salary</label><span>Why do we ask?</span><input>'],
    ["a helper link", "<div><label>Expected salary</label><a>What is this?</a><input></div>"],
    ["a helper question after a class label", '<div><div class="field-label">Gender</div><div>Not sure?</div><input></div>'],
    ["a helper question above Yes / No", `<div><label>Are you a veteran?</label><p>Why do we ask this?</p><div role="group">${YES_NO}</div></div>`],
    ["plain text under a section title", '<div><div class="section-label">Additional information</div><div>Expected salary</div><input></div>'],
    ["a paragraph under a section title", '<div><div class="section-label">Additional information</div><p>Gender</p><input></div>'],
    ["a remark after the question", '<div><div class="form-label">About you</div><div>What is your gender? (optional)</div><input></div>'],
    ["a question with a bold word", '<div><div class="form-label">About you</div><div>What is your <b>gender</b>?</div><input></div>'],
    ["a second remark", '<div><div class="section-label">About you</div><div>What is your gender?</div><div>Pick one.</div><input></div>'],
    ["a legend that names the section", '<fieldset><legend>Additional information</legend><div class="question">What is your gender?</div><label><input type="radio" name="g">Male</label><label><input type="radio" name="g">Female</label></fieldset>'],
    ["a group named Options", `<div><label>Do you have a disability?</label><div role="group" aria-label="Options">${YES_NO}</div></div>`],
    ["a radiogroup named Choose one", '<div><label>Gender</label><div role="radiogroup" aria-label="Choose one"><label><input type="radio" name="g">Male</label><label><input type="radio" name="g">Female</label></div></div>'],
    ["an aria-label behind the visible label", '<label for="a">Amount</label><input id="a" aria-label="Expected salary">'],
    ["a question behind an aria-label", '<div><label>Expected salary</label><input aria-label="Amount"></div>'],
    ["the third name", '<div><label>Expected salary</label><span id="n">Amount</span><input aria-labelledby="n" aria-label="Yearly figure"></div>'],
    ["an outer group", '<fieldset><legend>Expected salary</legend><div role="group" aria-label="Range"><label>Amount <input></label></div></fieldset>'],
  ])("%s", (_name, body) => {
    const field = scan(body)[0];
    expect(isTheirs(field), JSON.stringify(field)).toBe(true);
  });

  it("the field before or after it does not become the applicant's", () => {
    const fields = scan(`<div><label for="n">Full name</label><input id="n"></div><div><label for="s">Expected salary</label><input id="s"><p>We use the salary for planning.</p></div>
      <div><label for="t">Notice period</label><input id="t"></div><div><p>Gender</p><label><input type="radio" name="g">Male</label><label><input type="radio" name="g">Female</label></div><div><label for="u">Team size</label><input id="u"></div>`);
    expect(fields.map((field) => [field.label, isTheirs(field)])).toEqual([["Full name", false], ["Expected salary", true], ["Notice period", false], ["Gender", true], ["Team size", false]]);
  });

  it("the job ad above the form names no field, and a heading inside the form does", () => {
    const { jf, doc } = loadPage(`<!doctype html><body><div><h2>Compensation</h2><p>$225K to $400K</p><p>Compensation is set by our salary bands.</p></div>
      <div><div><label>Full name</label><input></div><div><label>Email</label><input></div><h3>Compensation</h3><div><label>Amount</label><input></div></div><textarea name="g-recaptcha-response" style="display:none"></textarea></body>`);
    expect(jf.scanForm(doc).map((field) => [field.label, isTheirs(field)])).toEqual([["Full name", false], ["Email", false], ["Amount", true]]);
  });

  it("a long notice at the top of a form names no field", () => {
    const notice = `Recruiters never ask for payments or sensitive information like social security numbers. ${"Report such a message to us. ".repeat(6)}`;
    const [field] = scan(`<p>${notice}</p><div><label for="a">First name</label><input id="a"></div>`);
    expect(isTheirs(field), JSON.stringify(field)).toBe(false);
  });

  it("a figure under a plain label in a pay section never reaches the kept answers", () => {
    const [field] = scan("<fieldset><legend>Expected salary</legend><label>Amount <input></label></fieldset>");
    const rows = snapshotRows(buildRecordRows([], { [field.id]: "123456" }, [field]), []);
    expect(rows).toMatchObject([{ label: "Amount (pay)", value: "[withheld]" }]);
  });
});

describe("the record of what was sent", () => {
  const rowsOf = (fields, values) => buildRecordRows([], values, fields);
  const loose = (body) => { const { jf, doc } = loadPage(`<!doctype html><body>${body}</body>`); return jf.scanForm(doc); };

  it("keeps an ordinary answer when a line or a heading near it names pay", () => {
    const fields = scan(`<p>We never ask candidates to pay a fee.</p><div><label for="a">First name</label><input id="a"></div>
      <h3>Compensation and start</h3><div><label for="b">When can you start?</label><input id="b"></div><div><label for="c">LinkedIn profile</label><input id="c"></div>`);
    const values = Object.fromEntries(fields.map((field, i) => [field.id, ["Sam", "2027-02-01", "https://example.com/sam"][i]]));
    expect(isTheirs(fields[0]), JSON.stringify(fields[0])).toBe(false);
    expect(rowsOf(fields, values).map((row) => [row.label, row.value])).toEqual([["First name", "Sam"], ["When can you start?", "2027-02-01"], ["LinkedIn profile", "https://example.com/sam"]]);
  });

  it("never shows a pay figure, whatever the box is called and however deep the heading stands", () => {
    for (const fields of [
      loose('<section><h3>Expected salary</h3><div><div><label for="a">Min</label><input id="a"><label for="b">Max</label><input id="b"></div></div></section>'),
      scan('<div><div>Expected salary</div><div><select aria-label="Currency"><option>USD</option></select><input aria-label="Amount"></div></div>'),
      scan(`<div><label for="a">Thinking about this role, its scope, the team you would lead and the place where you live now, and everything you know of the market today, what are your salary expectations?</label><input id="a" aria-label="Your answer"></div>`),
    ]) {
      const values = Object.fromEntries(fields.map((field) => [field.id, field.widget === "select" ? "USD" : "123456"]));
      expect(JSON.stringify(snapshotRows(rowsOf(fields, values), [])), JSON.stringify(fields)).not.toContain("123456");
      expect(fields.every(isTheirs), JSON.stringify(fields)).toBe(true);
    }
  });

  const FIGURES = ["$150,000/year", "150000-180000", "120k/yr", "45/hour", "123456", "two hundred"];
  it.each([
    ["under a pay heading", '<h3>Compensation</h3><div><label for="a">Amount</label><input id="a"></div>', 0],
    ["after a request that ends in a period", '<p>Please state your salary expectations.</p><div><input aria-label="Amount"></div>', 0],
    ["above a dash", '<div><p>Expected salary</p><div><input aria-label="Min"><span>-</span><input aria-label="Max"></div></div>', 1],
    ["above labelled boxes", '<div><p>Expected salary</p><div><label for="a">Min</label><input id="a"><label for="b">Max</label><input id="b"></div></div>', 1],
    ["behind a currency and a period", '<div><p>Expected salary</p><div><select aria-label="Currency"><option>USD</option></select><span>per year</span><input aria-label="Amount"></div></div>', 1],
  ])("withholds any figure of a pay question %s", (_name, body, at) => {
    const fields = scan(body);
    for (const figure of FIGURES) expect(JSON.stringify(snapshotRows(rowsOf(fields, { [fields[at].id]: figure }), [])), JSON.stringify(fields)).not.toContain(figure);
    expect(isTheirs(fields[at])).toBe(true);
  });

  it("a pay heading far above a page without a form still names a bare label, and never a field with a name", () => {
    const pay = loose('<section><h3>Expected salary</h3><p>Give a <b>yearly</b> figure.</p><p>Before tax.</p><div><div><label for="a">Min</label><input id="a"><label for="b">Max</label><input id="b"></div></div></section>');
    expect(pay.map(isTheirs)).toEqual([true, true]);
    const ad = loose('<div><h2>Compensation</h2><p>The range is $200k to $250k.</p></div><div><div><label for="a">Name</label><input id="a"><label for="b">Start year</label><input id="b"></div></div>');
    expect(ad.map(isTheirs)).toEqual([false, false]);
  });

  it.each([["Current", "Desired"], ["Lowest", "Highest"], ["Fixed", "Variable"], ["Min (p.a.)", "Max (p.a.)"], ["CHF", "Amount in CHF"], ["Guaranteed", "On target"]])("withholds both figures of %s / %s", (one, two) => {
    const fields = scan(`<div><p>What are your salary expectations?</p><div><input aria-label="${one}"><input aria-label="${two}"></div></div>`);
    const values = { [fields[0].id]: "150000", [fields[1].id]: "180000" };
    expect(JSON.stringify(snapshotRows(rowsOf(fields, values), []))).not.toMatch(/150000|180000/);
  });

  it("keeps dates and remarks after a pay field, and named fields in a group whose title names pay", () => {
    const work = scan('<div><div><label for="a">Ending salary</label><input id="a"></div><div><label for="b">From</label><input id="b"></div><div><label for="c">To</label><input id="c"></div><div><label for="d">Comments</label><textarea id="d"></textarea></div></div>');
    expect(rowsOf(work, { [work[1].id]: "03/2019", [work[2].id]: "04/2022", [work[3].id]: "I can start in May" }).map((row) => row.value)).toEqual(["03/2019", "04/2022", "I can start in May"]);
    const group = scan('<fieldset><legend>Salary and availability</legend><label for="a">Notice period</label><input id="a"><label for="b">Willing to travel</label><input id="b"></fieldset>');
    expect(rowsOf(group, { [group[0].id]: "4 weeks", [group[1].id]: "Yes" }).map((row) => row.value)).toEqual(["4 weeks", "Yes"]);
  });

  it("a pay question never spreads to the named fields after it", () => {
    const fields = scan('<div><input aria-label="Desired salary"><input aria-label="Start date"><input aria-label="LinkedIn profile"><input aria-label="City"></div>');
    expect(fields.map(isTheirs)).toEqual([true, false, false, false]);
    const values = Object.fromEntries(fields.map((field, i) => [field.id, ["1", "2027-02-01", "https://example.com/sam", "Oslo"][i]]));
    expect(rowsOf(fields, values).slice(-3).map((row) => row.value)).toEqual(["2027-02-01", "https://example.com/sam", "Oslo"]);
  });

  it("keeps phones, years and dates under a heading that names pay", () => {
    const fields = scan('<h3>Compensation and start</h3><div><label for="a">Best contact</label><input id="a"></div>');
    for (const value of ["(415) 555-2671", "415-555-2671", "February 1, 2027", "Summer 2027", "2027", "Class of 2019, 12 reports"]) expect(rowsOf(fields, { [fields[0].id]: value })[0]).toMatchObject({ label: "Best contact", value });
  });

  it("a question followed by a remark that ends in a period still names a labelled box", () => {
    const [field] = scan('<div><div>What is your sexual orientation? Please select all that apply.</div><label><input type="checkbox">Bisexual</label></div>');
    expect(isTheirs(field), JSON.stringify(field)).toBe(true);
  });

  it("masks an identifier that only the question above the box names", () => {
    const fields = scan('<div><label>Social security number</label><input aria-label="Digits"></div>');
    expect(JSON.stringify(rowsOf(fields, { [fields[0].id]: "123-45-6789" }))).not.toContain("6789");
  });
});

it("consent and gender words that stand only in the answers are seen", () => {
  const [talent, choose] = scan(`<div><label>Talent pool</label><div role="group"><button type="button">I consent to being contacted</button><button type="button">Later</button></div></div>
    <div><label for="s">Please choose</label><select id="s"><option>Male</option><option>Female</option></select></div>`);
  expect([isTheirs(talent), isTheirs(choose)]).toEqual([true, true]);
});

it.each([
  ["How did you hear about us?", ["LinkedIn", "Veteran job board", "Disability:IN"]],
  ["Do you need visa sponsorship?", ["No", "Yes", "I understand sponsorship is not offered"]],
  ["Preferred contact method", ["Email me", "Call me"]],
  ["May we contact your current employer?", ["Yes, you may contact me", "No"]],
])("one answer never turns the named question %s into the applicant's own", (label, options) => {
  expect(isTheirs(scan(`<div><label for="s">${label}</label><select id="s">${options.map((one) => `<option>${one}</option>`).join("")}</select></div>`)[0])).toBe(false);
});

it.each([["Woman (she/her)", "Man (he/him)"], ["I am a veteran", "I am not a veteran"], ["I have a disability", "No"], ["Hispanic or Latino", "Other"]])("an answer such as %s says what a bare question asks", (one, two) => {
  expect(isTheirs(scan(`<div><label for="s">Please choose</label><select id="s"><option>${one}</option><option>${two}</option></select></div>`)[0])).toBe(true);
});

it("Save to bank and Draft answer are not offered for a pay question under another label", () => {
  const [field] = scan('<div><label>Expected salary</label><textarea aria-label="Amount"></textarea></div>');
  expect(isTheirsByName(field)).toBe(true);
  expect(isFreeText({ action: "manual", label: field.label }, { ...field, label: "Amount" })).toBe(false);
});
