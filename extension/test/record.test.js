import { describe, expect, it } from "vitest";
import { SENSITIVE_LABEL_PATTERNS, buildRecordRows, plannedAnswerHeld, textDigest } from "../src/record.js";

// validate.FIELD_TYPES (jobfinder/validate.py); local/lib/field-enums.ts mirrors it and has its own drift test.
const FIELD_TYPES = ["text", "select", "react-select", "typeahead", "checkbox", "radio", "file", "date", "textarea"];
const field = (id, label, widget, over = {}) => ({ id, label, widget, required: false, options: null, ...over });
const item = (id, label, widget, over = {}) => ({ id, label, widget, action: "fill", key: "k-" + id, value: "V", chosen_option: null, reason: "", ...over });

describe("buildRecordRows", () => {
  it("bank rows are source bank with canonical_key and read_back true", () => {
    const rows = buildRecordRows([item("jf-1", "First Name", "text", { key: "first-name", value: "Jordan" })], { "jf-1": "Jordan" }, [field("jf-1", "First Name", "text")]);
    expect(rows).toEqual([{ label: "First Name", type: "text", value: "Jordan", source: "bank", canonical_key: "first-name", read_back: true }]);
  });
  it("select and radio compare the read-back with chosen_option (folded)", () => {
    const plan = [item("jf-1", "Country", "select", { key: "country", value: "US", chosen_option: "United States" }), item("jf-2", "Sponsor", "radio", { key: "sponsor", value: "No", chosen_option: "No" })];
    const rows = buildRecordRows(plan, { "jf-1": " united  states", "jf-2": "No" }, [field("jf-1", "Country", "select"), field("jf-2", "Sponsor", "radio")]);
    expect(rows.map((r) => [r.source, r.read_back, r.value])).toEqual([["bank", true, "United States"], ["bank", true, "No"]]);
  });
  it("a dropdown filled from option_texts records the option text the page committed, as a bank row", () => {
    const plan = [item("jf-1", "Work from", "typeahead", { key: "work-country", value: "United States", option_texts: ["1 - United States", "United States"] })];
    const rows = buildRecordRows(plan, { "jf-1": "1 - united states" }, [field("jf-1", "Work from", "typeahead")]);
    expect(rows).toEqual([{ label: "Work from", type: "typeahead", value: "1 - united states", source: "bank", canonical_key: "work-country", read_back: true }]);
    const other = buildRecordRows(plan, { "jf-1": "2 - Canada" }, [field("jf-1", "Work from", "typeahead")]);
    expect(other.map((r) => [r.source, r.value])).toEqual([["user", "2 - Canada"]]);
  });
  it("filled but the page holds nothing is assumed with read_back false (written, unconfirmed)", () => {
    const rows = buildRecordRows([item("jf-1", "Email", "text", { key: "email", value: "a@b.test" })], { "jf-1": "" }, [field("jf-1", "Email", "text")]);
    expect(rows).toEqual([{ label: "Email", type: "text", value: "a@b.test", source: "assumed", canonical_key: "email", read_back: false }]);
  });
  it("filled but the page now holds something else is the applicant's correction: user, the value the page holds, read back", () => {
    const changed = buildRecordRows([item("jf-1", "Email", "text", { key: "email", value: "a@b.test" })], { "jf-1": "z@z.test" }, [field("jf-1", "Email", "text")]);
    expect(changed).toEqual([{ label: "Email", type: "text", value: "z@z.test", source: "user", canonical_key: "email", read_back: true }]);
  });
  it("a fill item the extension skipped but the applicant typed is source user", () => {
    const rows = buildRecordRows([item("jf-1", "Email", "text", { key: "email", value: "a@b.test" })], { "jf-1": "typed@x.test" }, [field("jf-1", "Email", "text")], { filled: [] });
    expect(rows).toEqual([{ label: "Email", type: "text", value: "typed@x.test", source: "user", canonical_key: "email", read_back: true }]);
  });
  it("user typed rows are source user", () => {
    const plan = [item("jf-1", "Salary", "text", { action: "copy", key: "salary", value: null }), item("jf-2", "Why", "textarea", { action: "manual", key: null, value: null })];
    const rows = buildRecordRows(plan, { "jf-1": "typed", "jf-2": "my words" }, [field("jf-1", "Salary", "text"), field("jf-2", "Why", "textarea")]);
    expect(rows.map((r) => [r.label, r.source, r.read_back, r.value])).toEqual([["Salary", "user", true, "typed"], ["Why", "user", true, "my words"]]);
    // a plan item with a bank key hands it to the row (jf masks a comp answer when the key text names a comp word); one without has none
    expect(rows.map((r) => r.canonical_key)).toEqual(["salary", undefined]);
    expect("canonical_key" in rows[1]).toBe(false);
  });
  it("a copy-only comp answer typed by the applicant under an innocent label still carries the bank key", () => {
    const plan = [item("jf-1", "Annual target", "text", { action: "copy", key: "salary-expectation", value: null })];
    const rows = buildRecordRows(plan, { "jf-1": "100000" }, [field("jf-1", "Annual target", "text")]);
    expect(rows).toEqual([{ label: "Annual target", type: "text", value: "100000", source: "user", canonical_key: "salary-expectation", read_back: true }]);
  });
  it("a suggested row carries its key too, and a sensitive row never does", () => {
    const rows = buildRecordRows([item("jf-1", "Hobbies", "text", { action: "suggest", key: "hobbies" }), item("jf-2", "SSN", "text", { action: "copy", key: "ssn" })], { "jf-1": "chess", "jf-2": "123-45-6789" }, [field("jf-1", "Hobbies", "text"), field("jf-2", "SSN", "text")]);
    expect(rows[0].canonical_key).toBe("hobbies");
    expect(rows[1]).toEqual({ label: "SSN", type: "text", value: "[redacted]", source: "user", read_back: true });
  });
  it("fields with no plan item still record DOM values as user", () => {
    const rows = buildRecordRows([], { "jf-1": "x" }, [field("jf-1", "Mystery", "unknown")]);
    expect(rows).toEqual([{ label: "Mystery", type: "text", value: "x", source: "user", read_back: true }]);
  });
  it("empty fields are omitted", () => {
    const rows = buildRecordRows([item("jf-1", "A", "text", { action: "copy" })], { "jf-1": "", "jf-2": "   ", "jf-3": [] }, [field("jf-1", "A", "text"), field("jf-2", "B", "text"), field("jf-3", "C", "select"), field("jf-4", "D", "text")]);
    expect(rows).toEqual([]);
  });
  it("labels come from the plan's echoed label, not the scanned one", () => {
    const rows = buildRecordRows([item("jf-1", "Cleaned label", "text", { action: "copy" })], { "jf-1": "v" }, [field("jf-1", "Raw  label *", "text")]);
    expect(rows[0].label).toBe("Cleaned label");
  });
  it("rows validate against FIELD_TYPES and use the allowed sources", () => {
    const widgets = ["text", "textarea", "select", "radio", "checkbox", "file", "react-select", "typeahead", "date", "unknown"];
    const fields = widgets.map((w, i) => field(`jf-${i + 1}`, `L${i + 1}`, w));
    const readBack = Object.fromEntries(fields.map((f) => [f.id, f.widget === "checkbox" ? "true" : "v"]));
    const rows = buildRecordRows([], readBack, fields);
    expect(rows).toHaveLength(widgets.length);
    for (const row of rows) {
      expect(FIELD_TYPES).toContain(row.type);
      expect(["bank", "user", "assumed"]).toContain(row.source);
      expect(typeof row.read_back).toBe("boolean");
    }
    expect(rows.find((r) => r.label === "L10").type).toBe("text");
  });
  it("checkbox rows exist only when checked, as user text 'true', and are never bank", () => {
    const plan = [item("jf-1", "Texts", "checkbox", { action: "fill", key: "sms" })];
    expect(buildRecordRows(plan, { "jf-1": "" }, [field("jf-1", "Texts", "checkbox")])).toEqual([]);
    const rows = buildRecordRows(plan, { "jf-1": "true" }, [field("jf-1", "Texts", "checkbox")]);
    expect(rows).toEqual([{ label: "Texts", type: "checkbox", value: "true", source: "user", canonical_key: "sms", read_back: true }]);
  });
  it("file rows carry the file name only", () => {
    const rows = buildRecordRows([], { "jf-1": "Jordan-Example-Resume-Acme.pdf" }, [field("jf-1", "Resume", "file")]);
    expect(rows).toEqual([{ label: "Resume", type: "file", value: "Jordan-Example-Resume-Acme.pdf", source: "user", read_back: true }]);
  });
  it("multi-value read-backs stay a list of strings", () => {
    const rows = buildRecordRows([], { "jf-1": ["A", "B", " "] }, [field("jf-1", "Pick", "select")]);
    expect(rows[0].value).toEqual(["A", "B"]);
  });
  it("rows with an empty label are dropped", () => {
    expect(buildRecordRows([], { "jf-1": "x" }, [field("jf-1", "", "text")])).toEqual([]);
  });
  it("does not mutate its inputs", () => {
    const plan = [item("jf-1", "A", "text")];
    const fields = [field("jf-1", "A", "text")];
    const back = { "jf-1": "V" };
    const copy = JSON.stringify([plan, fields, back]);
    buildRecordRows(plan, back, fields);
    expect(JSON.stringify([plan, fields, back])).toBe(copy);
  });
});

describe("values the page already held when Fill and attach ran", () => {
  it("are the applicant's: user, read back, with the plan key; there is no 'page-filled' state any more", () => {
    const plan = [item("jf-1", "First Name", "text", { key: "first-name", value: "Jordan" })];
    const fields = [field("jf-1", "First Name", "text"), field("jf-2", "Current company", "text")];
    const rows = buildRecordRows(plan, { "jf-1": "Jordan", "jf-2": "Parsed Co" }, fields, { filled: [] });
    expect(rows).toEqual([
      { label: "First Name", type: "text", value: "Jordan", source: "user", canonical_key: "first-name", read_back: true },
      { label: "Current company", type: "text", value: "Parsed Co", source: "user", read_back: true },
    ]);
  });
  it("an empty value is omitted and a sensitive one redacted, as for any field", () => {
    const plan = [item("jf-1", "First Name", "text", { key: "first-name", value: "Jordan" }), item("jf-2", "Date of Birth", "text", { action: "copy" })];
    const rows = buildRecordRows(plan, { "jf-1": "", "jf-2": "1980-01-01" }, [field("jf-1", "First Name", "text"), field("jf-2", "Date of Birth", "text")], { filled: [] });
    expect(rows).toEqual([{ label: "Date of Birth", type: "text", value: "[redacted]", source: "user", read_back: true }]);
  });
});

describe("plannedAnswerHeld", () => {
  it("is true only when the page holds the planned answer (folded), and says nothing for an empty read-back", () => {
    const text = item("jf-1", "Email", "text", { value: "A@B.test" });
    const choice = item("jf-2", "Country", "select", { value: "US", chosen_option: "United States" });
    expect(plannedAnswerHeld(text, " a@b.TEST ")).toBe(true);
    expect(plannedAnswerHeld(text, "z@z.test")).toBe(false);
    expect(plannedAnswerHeld(text, "")).toBe(false);
    expect(plannedAnswerHeld(choice, "united  states")).toBe(true);
    expect(plannedAnswerHeld(choice, ["United States"])).toBe(false);
    expect(plannedAnswerHeld(choice, undefined)).toBe(false);
    const combo = item("jf-3", "Work from", "react-select", { value: "United States", option_texts: ["1 - United States", "United States"] });
    expect(plannedAnswerHeld(combo, "1 - United States")).toBe(true);
    expect(plannedAnswerHeld(combo, "united states")).toBe(true);
    expect(plannedAnswerHeld(combo, "2 - Canada")).toBe(false);
  });
});

describe("record redaction of sensitive identifiers", () => {
  const SENSITIVE = [
    "SSN", "Social Security Number", "social security no.", "Last 4 of your SSN",
    "Date of Birth", "Birthdate", "Birth date", "DOB (MM/DD/YYYY)", "Date of birth *",
    "Bank Account Number", "Bank account", "Routing Number", "IBAN",
    "Passport Number", "Passport",
    "Driver's License Number", "Drivers License", "Driver’s Licence", "driver license #",
    "Tax ID", "Tax Identification Number", "TIN", "National ID", "National Identity Number", "National Insurance Number",
    // N2
    "Year of Birth", "Birth Year", "SIN", "Social Insurance Number", "A-Number", "Alien Registration Number", "USCIS Number", "I-94 Number",
    "Visa Number", "Visa No.", "Credit Card Number", "Debit card number", "Card Number", "CVV", "State ID", "Government ID", "Government-issued ID",
    "Identification Number", "ID Number",
    // N3: asking for the number
    "Passport Number", "Passport No.", "Passport #", "Passport ID", "Driver's License Number", "Driver's License #", "Driver's license ID", "Visa #",
    "Please enter your passport number", "Passport number?",
    // review fix: spellings the first list missed
    "D.O.B.", "DOB", "Driving licence number", "Driving License No.", "Driver's license no.", "NI Number", "NI No.", "NINO",
    "National Insurance number", "NHS number", "NHS No.", "Mother's maiden name", "Mother\u2019s Maiden Name",
    "N.I. number", "N.I.", "N.I. No.", "National Insurance (NI) number", "Your NHS number", "Driving licence no", "Driving licence #",
  ];
  const YES_NO = [
    "Do you have a valid driver's license?", "Do you hold a valid passport?", "Do you have a valid driver's license", "Are you eligible to obtain a passport",
    "Valid driver's license required?", "Have you ever held a visa?", "Do you require visa sponsorship?", "Visa status", "Visa type",
    "Will you need a US visa", "Is a passport required for this role?",
  ];
  const ORDINARY = ["Email", "Phone", "Veteran status", "Disability status", "Gender", "First Name", "LinkedIn Profile", "Current location", "Start date", "Date available", "Race/Ethnicity", "Are you legally authorized to work in the US?", "Do you require visa sponsorship?",
    "Employee ID", "Job ID", "Requisition ID", "Nickname", "Do you hold a driving licence?", "Which NHS trust do you work for?", "Nice to meet you",
    "Number of years working in the NHS", "Driving licence category", "Full UK driving licence", "NHS trust", "Notes on NI", "Nina"];

  it.each(SENSITIVE)("redacts %s", (label) => {
    const rows = buildRecordRows([], { "jf-1": "123-45-6789" }, [field("jf-1", label, "text")]);
    expect(rows).toEqual([{ label, type: "text", value: "[redacted]", source: "user", read_back: true }]);
    expect(JSON.stringify(rows)).not.toContain("123-45-6789");
  });
  it.each(ORDINARY)("does not redact %s", (label) => {
    const rows = buildRecordRows([], { "jf-1": "plain answer" }, [field("jf-1", label, "text")]);
    expect(rows).toHaveLength(1);
    expect(rows[0].value).toBe("plain answer");
  });
  it.each(YES_NO)("keeps the yes/no or status question %s", (label) => {
    const rows = buildRecordRows([], { "jf-1": "Yes" }, [field("jf-1", label, "radio")]);
    expect(rows).toEqual([{ label, type: "radio", value: "Yes", source: "user", read_back: true }]);
  });
  it("the patterns are one exported constant of regular expressions", () => {
    expect(Array.isArray(SENSITIVE_LABEL_PATTERNS)).toBe(true);
    expect(SENSITIVE_LABEL_PATTERNS.every((re) => re instanceof RegExp)).toBe(true);
  });
  it("redacts whatever the source was: a planned value is never written for a sensitive label, an unanswered one is omitted", () => {
    const plan = [item("jf-1", "Date of Birth", "text", { key: "dob", value: "1980-01-01" })];
    expect(buildRecordRows(plan, { "jf-1": "" }, [field("jf-1", "Date of Birth", "text")])).toEqual([]);
    const rows = buildRecordRows(plan, { "jf-1": "1980-01-01" }, [field("jf-1", "Date of Birth", "text")]);
    expect(rows).toEqual([{ label: "Date of Birth", type: "text", value: "[redacted]", source: "user", read_back: true }]);
  });
  it("redacts select, radio, file and list values too, and uses the plan's echoed label", () => {
    const plan = [item("jf-1", "Passport", "file", { action: "manual" })];
    const rows = buildRecordRows(plan, { "jf-1": "passport.pdf", "jf-2": ["a", "b"], "jf-3": "x" }, [field("jf-1", "Scan", "file"), field("jf-2", "Bank account", "select"), field("jf-3", "National ID", "radio")]);
    expect(rows.map((r) => r.value)).toEqual(["[redacted]", "[redacted]", "[redacted]"]);
    expect(rows.every((r) => r.source === "user" && r.read_back === true)).toBe(true);
  });
});

// Plan with Claude: the items of a planned fill carry the manager's `source` for the text that went in (the executable plan's ExecRow).
describe("rows from a planned fill", () => {
  const DRAFT = "I would bring the scale and the people focus the role asks for.";
  const why = [field("jf-1", "Why this role?", "textarea")];
  it("record marks unchanged draft generated guarded", () => {
    const plan = [item("jf-1", "Why this role?", "textarea", { key: undefined, value: DRAFT, source: "generated" })];
    expect(buildRecordRows(plan, { "jf-1": DRAFT }, why)).toEqual([{ label: "Why this role?", type: "textarea", value: DRAFT, source: "generated", guarded: true, read_back: true }]);
    expect(buildRecordRows(plan, { "jf-1": ` ${DRAFT.replace(" ", "  ")} ` }, why)[0]).toMatchObject({ source: "generated", guarded: true });
  });
  it("a draft the applicant changed on the page is theirs", () => {
    const plan = [item("jf-1", "Why this role?", "textarea", { key: undefined, value: DRAFT, source: "generated" })];
    const rows = buildRecordRows(plan, { "jf-1": `${DRAFT} And more.` }, why);
    expect(rows).toEqual([{ label: "Why this role?", type: "textarea", value: `${DRAFT} And more.`, source: "user", read_back: true }]);
  });
  it("a question the applicant answered, or a draft they edited, is user although the extension typed it", () => {
    const plan = [item("jf-1", "Preferred office", "text", { key: undefined, value: "Detroit", source: "user" })];
    const rows = buildRecordRows(plan, { "jf-1": "Detroit" }, [field("jf-1", "Preferred office", "text")]);
    expect(rows).toEqual([{ label: "Preferred office", type: "text", value: "Detroit", source: "user", read_back: true }]);
  });
  it("record marks Claude option as bank with committed text", () => {
    const plan = [item("jf-1", "Work authorization", "select", { key: "work-authorization", value: "Yes", chosen_option: "Yes, I am authorized", source: "claude-option" })];
    const rows = buildRecordRows(plan, { "jf-1": "Yes, I am authorized" }, [field("jf-1", "Work authorization", "select")]);
    expect(rows).toEqual([{ label: "Work authorization", type: "select", value: "Yes, I am authorized", source: "bank", canonical_key: "work-authorization", read_back: true }]);
  });
  it("a Claude-chosen dropdown option records the text the page committed, with the key", () => {
    const plan = [item("jf-1", "Work from", "typeahead", { key: "work-country", value: "United States", option_texts: ["USA", "United States of America"], source: "claude-option" })];
    const rows = buildRecordRows(plan, { "jf-1": "United States of America" }, [field("jf-1", "Work from", "typeahead")]);
    expect(rows).toEqual([{ label: "Work from", type: "typeahead", value: "United States of America", source: "bank", canonical_key: "work-country", read_back: true }]);
  });
  describe("items of a planned fill carry digests, never the texts", () => {
    const withDigests = (texts, over) => ({ id: "jf-1", label: over.label, widget: over.widget, action: "fill", ...(over.key ? { key: over.key } : {}), source: over.source, digests: texts.map(textDigest) });
    it("an unchanged draft is generated and guarded, and an edit on the page is the applicant's", () => {
      const plan = [withDigests([DRAFT], { label: "Why this role?", widget: "textarea", source: "generated" })];
      expect(buildRecordRows(plan, { "jf-1": ` ${DRAFT.replace(" ", "  ")} ` }, why)).toEqual([{ label: "Why this role?", type: "textarea", value: DRAFT.replace(" ", "  ").trim(), source: "generated", guarded: true, read_back: true }]);
      expect(buildRecordRows(plan, { "jf-1": `${DRAFT} And more.` }, why)[0]).toMatchObject({ source: "user" });
    });
    it("a bank or Claude-chosen answer is a bank row with the committed text, and a changed page value is the applicant's", () => {
      const plan = [withDigests(["Yes", "Yes, I am authorized"], { label: "Work authorization", widget: "select", source: "claude-option", key: "work-authorization" })];
      const fields = [field("jf-1", "Work authorization", "select")];
      expect(buildRecordRows(plan, { "jf-1": "Yes, I am authorized" }, fields)).toEqual([{ label: "Work authorization", type: "select", value: "Yes, I am authorized", source: "bank", canonical_key: "work-authorization", read_back: true }]);
      expect(buildRecordRows(plan, { "jf-1": "No" }, fields)[0]).toMatchObject({ source: "user", value: "No" });
    });
    it("a digest item holds no text", () => {
      const keys = Object.keys(withDigests(["x"], { label: "L", widget: "text", source: "bank" }));
      expect(keys).not.toContain("value");
      expect(keys).not.toContain("chosen_option");
    });
  });
  it("a sensitive label is still redacted, whatever the source", () => {
    const plan = [item("jf-1", "Date of Birth", "text", { key: undefined, value: "1980-01-01", source: "user" })];
    expect(buildRecordRows(plan, { "jf-1": "1980-01-01" }, [field("jf-1", "Date of Birth", "text")])[0]).toMatchObject({ value: "[redacted]", source: "user" });
  });
});
