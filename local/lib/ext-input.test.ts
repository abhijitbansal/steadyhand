import { describe, expect, it } from "vitest";
import { ExtError, MAX_BODY_BYTES, normalizeLabel, parseFillPlanBody, parseRecordBody, parseValueKey, readJsonBody, toYamlDoc } from "./ext-input";

const post = (body: BodyInit, headers: Record<string, string> = { "content-type": "application/json" }) =>
  new Request("http://127.0.0.1:4827/api/ext/x", { method: "POST", body, headers });
const fail = (fn: () => unknown, status: number) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ExtError);
    expect((error as ExtError).status).toBe(status);
    return;
  }
  throw new Error("did not throw");
};
const field = (over: Record<string, unknown> = {}) => ({ id: "f1", label: "First name", widget: "text", options: null, ...over });
const JOB = "2026-10-12-acme-ai-vp-engineering";
const row = (over: Record<string, unknown> = {}) => ({ label: "First name", type: "text", value: "Jordan", source: "bank", read_back: true, canonical_key: "first-name", ...over });
const record = (over: Record<string, unknown> = {}) => ({ job: JOB, method: "ats", ats: "greenhouse", form_url: "https://boards.greenhouse.io/acme/jobs/1", cover_letter: "file", fields: [row()], ...over });
const METHODS = ["ats", "email"];

describe("readJsonBody", () => {
  it("parses application/json, with or without a charset", async () => {
    expect(await readJsonBody(post('{"a":1}'))).toEqual({ a: 1 });
    expect(await readJsonBody(post('{"a":1}', { "content-type": "application/json; charset=utf-8" }))).toEqual({ a: 1 });
  });
  it("rejects any other content type with 415", async () => {
    await expect(readJsonBody(post("{}", { "content-type": "text/plain" }))).rejects.toMatchObject({ status: 415 });
    await expect(readJsonBody(post("{}", {}))).rejects.toMatchObject({ status: 415 });
  });
  it("rejects malformed JSON with 400", async () => {
    await expect(readJsonBody(post("{nope"))).rejects.toMatchObject({ status: 400 });
  });
  it("rejects a body over 1 MiB with 413, by the declared length before reading", async () => {
    let read = false;
    const req = post("x", { "content-type": "application/json", "content-length": String(MAX_BODY_BYTES + 1) });
    Object.defineProperty(req, "text", { value: () => ((read = true), Promise.resolve("")) });
    await expect(readJsonBody(req)).rejects.toMatchObject({ status: 413 });
    expect(read).toBe(false);
  });
  it("rejects an oversized body with no declared length with 413 while streaming", async () => {
    const big = JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) });
    await expect(readJsonBody(post(big))).rejects.toMatchObject({ status: 413 });
  });
  it("counts bytes, not characters", async () => {
    const big = JSON.stringify({ pad: "é".repeat(MAX_BODY_BYTES / 2) }); // under 1 MiB in characters, over in bytes
    await expect(readJsonBody(post(big))).rejects.toMatchObject({ status: 413 });
  });
});

describe("parseValueKey", () => {
  it("accepts lowercase letters, digits and hyphens", () => {
    expect(parseValueKey({ key: "first-name" })).toBe("first-name");
  });
  it.each(["../x", "a/b", "Upper", "a b", "", "x".repeat(81), "a\0b", "key\n"])("rejects %j", (key) => fail(() => parseValueKey({ key }), 400));
  it("rejects a non-string key and a non-object body", () => {
    fail(() => parseValueKey({ key: 5 }), 400);
    fail(() => parseValueKey(null), 400);
    fail(() => parseValueKey([]), 400);
  });
});

describe("parseFillPlanBody", () => {
  const body = (over: Record<string, unknown> = {}) => ({ job: JOB, ats: "greenhouse", fields: [field()], ...over });
  it("returns the job, ats and the four-key field list", () => {
    expect(parseFillPlanBody(body())).toEqual({ job: JOB, ats: "greenhouse", fields: [field()] });
  });
  it("defaults options to null and ats to null", () => {
    const parsed = parseFillPlanBody({ job: JOB, fields: [{ id: "a", label: "x", widget: "unknown" }] });
    expect(parsed.ats).toBeNull();
    expect(parsed.fields[0].options).toBeNull();
  });
  it("caps fields at 1000", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => field({ id: `f${i}` }));
    expect(parseFillPlanBody(body({ fields: many(1000) })).fields).toHaveLength(1000);
    fail(() => parseFillPlanBody(body({ fields: many(1001) })), 400);
  });
  it("rejects a label over 500 characters instead of truncating", () => {
    expect(parseFillPlanBody(body({ fields: [field({ label: "x".repeat(500) })] })).fields[0].label).toHaveLength(500);
    fail(() => parseFillPlanBody(body({ fields: [field({ label: "x".repeat(501) })] })), 400);
  });
  it("rejects duplicate ids, non-string ids and empty ids", () => {
    fail(() => parseFillPlanBody(body({ fields: [field(), field()] })), 400);
    fail(() => parseFillPlanBody(body({ fields: [field({ id: 3 })] })), 400);
    fail(() => parseFillPlanBody(body({ fields: [field({ id: "" })] })), 400);
  });
  it.each(["Text", " text", "TEXT", "button", "", 7])("rejects widget %j", (widget) => fail(() => parseFillPlanBody(body({ fields: [field({ widget })] })), 400));
  it("accepts every widget in the vocabulary", () => {
    for (const widget of ["text", "textarea", "select", "radio", "checkbox", "file", "react-select", "typeahead", "date", "unknown"]) {
      expect(parseFillPlanBody(body({ fields: [field({ widget })] })).fields[0].widget).toBe(widget);
    }
  });
  it("caps options at 200 strings of 300 characters", () => {
    expect(parseFillPlanBody(body({ fields: [field({ options: Array.from({ length: 200 }, () => "o".repeat(300)) })] })).fields[0].options).toHaveLength(200);
    fail(() => parseFillPlanBody(body({ fields: [field({ options: Array.from({ length: 201 }, () => "o") })] })), 400);
    fail(() => parseFillPlanBody(body({ fields: [field({ options: ["o".repeat(301)] })] })), 400);
    fail(() => parseFillPlanBody(body({ fields: [field({ options: [1] })] })), 400);
    fail(() => parseFillPlanBody(body({ fields: [field({ options: "yes" })] })), 400);
  });
  it("rejects unknown keys on a field, a bad job and a bad ats", () => {
    fail(() => parseFillPlanBody(body({ fields: [field({ extra: 1 })] })), 400);
    fail(() => parseFillPlanBody(body({ job: "../x" })), 400);
    fail(() => parseFillPlanBody(body({ ats: "--evil" })), 400);
    fail(() => parseFillPlanBody(body({ ats: 3 })), 400);
  });
  it("rejects a NUL in an id, a label or an option", () => {
    fail(() => parseFillPlanBody(body({ fields: [field({ label: "a\0b" })] })), 400);
    fail(() => parseFillPlanBody(body({ fields: [field({ id: "a\0b" })] })), 400);
    fail(() => parseFillPlanBody(body({ fields: [field({ options: ["a\0b"] })] })), 400);
  });
  it("rejects fields that are not a list", () => {
    fail(() => parseFillPlanBody(body({ fields: "x" })), 400);
    fail(() => parseFillPlanBody({ job: JOB }), 400);
  });
});

describe("parseRecordBody", () => {
  it("returns the job, method and the fields document", () => {
    const parsed = parseRecordBody(record(), METHODS);
    expect(parsed.job).toBe(JOB);
    expect(parsed.method).toBe("ats");
    expect(parsed.doc).toEqual({
      ats: "greenhouse", form_url: "https://boards.greenhouse.io/acme/jobs/1", cover_letter: "file",
      fields: [row()],
    });
  });
  it("keeps save_link only when it is false (do not save the form address as the job's link) and refuses anything else but true", () => {
    expect(parseRecordBody(record({ save_link: false }), METHODS).doc.save_link).toBe(false);
    expect("save_link" in parseRecordBody(record({ save_link: true }), METHODS).doc).toBe(false);
    expect("save_link" in parseRecordBody(record(), METHODS).doc).toBe(false);
    for (const bad of ["false", 0, null, [], {}]) fail(() => parseRecordBody(record({ save_link: bad }), METHODS), 400);
  });
  it("keeps requisition_id and guarded when given", () => {
    const parsed = parseRecordBody(record({ requisition_id: "R-1", fields: [row({ guarded: true })] }), METHODS);
    expect(parsed.doc.requisition_id).toBe("R-1");
    expect(parsed.doc.fields[0].guarded).toBe(true);
  });
  it("rejects a method that is not in the allowed list", () => fail(() => parseRecordBody(record({ method: "carrier-pigeon" }), METHODS), 400));
  it("rejects an invalid row type and source", () => {
    fail(() => parseRecordBody(record({ fields: [row({ type: "slider" })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ source: "guess" })] }), METHODS), 400);
  });
  it("rejects the extension's [withheld] placeholder as a value (a recorded row is a submitted answer), alone or in a list", () => {
    fail(() => parseRecordBody(record({ fields: [row({ value: "[withheld]" })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ value: ["English", "[withheld]"] })] }), METHODS), 400);
    expect(parseRecordBody(record({ fields: [row({ value: "withheld" })] }), METHODS).doc.fields[0].value).toBe("withheld"); // only the exact placeholder
  });
  it.each([
    ["trimmed", "  [withheld]  "],
    ["upper case", "[WITHHELD]"],
    ["mixed case", "[Withheld]"],
    ["with text after it", "[withheld] see the manager"],
    ["with a line break around it", "\n[withheld]\n"],
    ["full-width brackets", "［withheld］"],
    ["with a zero-width space in front", "​[withheld]"],
    ["jf's own placeholder for the comp figure", "[withheld: comp]"],
    ["jf's older placeholder for a pay figure", "(withheld, see fields.yaml)"],
    ["jf's placeholder, trimmed and in capitals", " [WITHHELD: COMP] "],
  ])("rejects a placeholder that is %s, alone and in a list", (_name, value) => {
    fail(() => parseRecordBody(record({ fields: [row({ value })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ value: ["English", value] })] }), METHODS), 400);
  });
  it("still accepts an answer that merely mentions the word", () => {
    for (const value of ["withheld", "I withheld nothing", "notes: [withheld", "(withheld)"]) {
      expect(parseRecordBody(record({ fields: [row({ value })] }), METHODS).doc.fields[0].value).toBe(value);
    }
  });
  it("accepts the optional basis pre-submit, keeps it in the document, and writes it to fields.yaml", () => {
    const parsed = parseRecordBody(record({ basis: "pre-submit" }), METHODS);
    expect(parsed.doc.basis).toBe("pre-submit");
    expect(JSON.parse(toYamlDoc(parsed.doc)).basis).toBe("pre-submit");
  });
  it("a record without a basis has none in its document (Mark applied is unchanged)", () => {
    expect(parseRecordBody(record(), METHODS).doc).not.toHaveProperty("basis");
    expect(parseRecordBody(record({ basis: null }), METHODS).doc).not.toHaveProperty("basis");
  });
  it.each([["post-submit"], ["PRE-SUBMIT"], [""], [5], [["pre-submit"]], [{}]])("rejects the basis %j", (basis) => {
    fail(() => parseRecordBody(record({ basis }), METHODS), 400);
  });
  it("rejects an ats vendor and a cover mode outside the enums", () => {
    fail(() => parseRecordBody(record({ ats: "myspace" }), METHODS), 400);
    fail(() => parseRecordBody(record({ cover_letter: "carrier" }), METHODS), 400);
  });
  it("caps rows at 500, labels at 500 characters and string values at 20000", () => {
    const many = (n: number) => Array.from({ length: n }, () => row());
    expect(parseRecordBody(record({ fields: many(500) }), METHODS).doc.fields).toHaveLength(500);
    fail(() => parseRecordBody(record({ fields: many(501) }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ label: "x".repeat(501) })] }), METHODS), 400);
    expect(parseRecordBody(record({ fields: [row({ value: "x".repeat(20_000) })] }), METHODS).doc.fields[0].value).toHaveLength(20_000);
    fail(() => parseRecordBody(record({ fields: [row({ value: "x".repeat(20_001) })] }), METHODS), 400);
  });
  it("rejects an empty row list, a NUL, a blank label and unknown row keys", () => {
    fail(() => parseRecordBody(record({ fields: [] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ value: "a\0b" })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ label: "   " })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ extra: 1 })] }), METHODS), 400);
  });
  it("requires read_back to be a boolean", () => {
    fail(() => parseRecordBody(record({ fields: [row({ read_back: "yes" })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [{ ...row(), read_back: undefined }] }), METHODS), 400);
  });
  it("accepts scalar, list and null values only", () => {
    for (const value of [null, "x", 3, true, ["a", 2, false]]) parseRecordBody(record({ fields: [row({ value })] }), METHODS);
    fail(() => parseRecordBody(record({ fields: [row({ value: { a: 1 } })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ value: [["x"]] })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ value: 1e21 })] }), METHODS), 400);
  });
  it("rejects a form_url with credentials, a bidi override, no host or whitespace", () => {
    for (const form_url of ["https://user:pw@h.example/a", "https://", "https://h.example/\u202ea", "https://h.example/a b", "https://h.example/\ta", "ftp://h.example"]) {
      fail(() => parseRecordBody(record({ form_url }), METHODS), 400);
    }
  });
  it("normalises form_url like the bind route does", () => {
    expect(parseRecordBody(record({ form_url: "HTTPS://H.Example/a" }), METHODS).doc.form_url).toBe("https://h.example/a");
  });
  it("keeps requisition_id, labels and canonical_key on one plain line", () => {
    for (const requisition_id of ["R1\nx", "R1\u2028x", "R1\u202ex", "R1\tx", "", "x".repeat(201)]) {
      fail(() => parseRecordBody(record({ requisition_id }), METHODS), 400);
    }
    fail(() => parseRecordBody(record({ fields: [row({ label: "a\u202eb" })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ canonical_key: "a\nb" })] }), METHODS), 400);
    expect(parseRecordBody(record({ requisition_id: "x".repeat(200) }), METHODS).doc.requisition_id).toHaveLength(200);
  });
  it("collapses whitespace runs in labels to one space, in record rows and fill-plan fields alike", () => {
    const messy = "  First\r\n\tname\u2028 (legal)\u0085 ";
    expect(parseRecordBody(record({ fields: [row({ label: messy })] }), METHODS).doc.fields[0].label).toBe("First name (legal)");
    expect(parseFillPlanBody({ job: JOB, fields: [field({ label: messy })] }).fields[0].label).toBe("First name (legal)");
    expect(normalizeLabel(messy)).toBe("First name (legal)");
  });
  it("measures the label length after collapsing", () => {
    expect(parseFillPlanBody({ job: JOB, fields: [field({ label: `${" ".repeat(900)}x${"\n".repeat(900)}` })] }).fields[0].label).toBe("x");
    fail(() => parseFillPlanBody({ job: JOB, fields: [field({ label: "x".repeat(501) })] }), 400);
  });
  it("fill-plan accepts an unlabelled field (empty after collapsing); a record row without a label is refused", () => {
    for (const label of ["", "   ", "\n\t\u2028"]) {
      const plan = parseFillPlanBody({ job: JOB, fields: [field({ id: "a" }), field({ id: "b", label }), field({ id: "c", label: "Email" })] });
      expect(plan.fields.map((f) => f.label)).toEqual(["First name", "", "Email"]);
      fail(() => parseRecordBody(record({ fields: [row({ label })] }), METHODS), 400);
    }
  });
  it("fill-plan strips bidi and control characters from labels; record still refuses them", () => {
    const dirty = "Na\u202eme\u0001 \u2066x\u2069 \u0007\u200e";
    const cleaned = parseFillPlanBody({ job: JOB, fields: [field({ label: dirty })] }).fields[0].label;
    expect(cleaned).not.toMatch(/[\u202a-\u202e\u2066-\u2069\u0000-\u001f]/);
    expect(cleaned.startsWith("Name x")).toBe(true);
    expect(cleaned).toBe(cleaned.replace(/\s+/g, " ").trim());
    expect(parseFillPlanBody({ job: JOB, fields: [field({ label: "a \u202e b" })] }).fields[0].label).toBe("a b");
    fail(() => parseRecordBody(record({ fields: [row({ label: dirty })] }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ label: "Na\u202eme" })] }), METHODS), 400);
  });
  it("drops token-like query items and hash-route tokens from form_url but keeps job ids, so the record message and apply_url are token-free", () => {
    const secret = "abcdefghijklmnopqrstuvwxyz0123456789";
    const url = (form_url: string) => parseRecordBody(record({ form_url }), METHODS).doc.form_url;
    expect(url(`https://boards.example.test/acme/jobs/1?gh_jid=101&token=${secret}&${secret}&jobId=JR-0012345678901234567`))
      .toBe("https://boards.example.test/acme/jobs/1?gh_jid=101&jobId=JR-0012345678901234567");
    expect(url(`https://boards.example.test/apply#/form?sig=${secret}&req=7`)).toBe("https://boards.example.test/apply#/form?req=7");
  });
  it("accepts a form_url up to 4096 characters after normalisation, strips the fragment, refuses longer", () => {
    const base = "https://h.example/";
    const exact = base + "a".repeat(4096 - base.length);
    expect(parseRecordBody(record({ form_url: exact }), METHODS).doc.form_url).toBe(exact);
    fail(() => parseRecordBody(record({ form_url: `${exact}a` }), METHODS), 400);
    const withFragment = `${base}x?y=1#${"f".repeat(5000)}`;
    expect(parseRecordBody(record({ form_url: withFragment }), METHODS).doc.form_url).toBe(`${base}x?y=1`);
    fail(() => parseRecordBody(record({ form_url: `${base}${"a".repeat(20_000)}` }), METHODS), 400);
  });
  it("drops an in-page fragment but keeps a hash-route fragment, which identifies the form", () => {
    const url = (form_url: string) => parseRecordBody(record({ form_url }), METHODS).doc.form_url;
    expect(url("https://careers.example.com/#/jobs/123/apply")).toBe("https://careers.example.com/#/jobs/123/apply");
    expect(url("https://careers.example.com/#!/jobs/123")).toBe("https://careers.example.com/#!/jobs/123");
    expect(url("https://careers.example.com/apply#section-2")).toBe("https://careers.example.com/apply");
    expect(url("https://careers.example.com/apply#")).toBe("https://careers.example.com/apply");
    expect(url("https://careers.example.com/apply#token=abc")).toBe("https://careers.example.com/apply");
  });
  it("counts a kept hash-route fragment toward the 4096 cap", () => {
    const base = "https://h.example/#/";
    expect(parseRecordBody(record({ form_url: base + "a".repeat(4096 - base.length) }), METHODS).doc.form_url).toHaveLength(4096);
    fail(() => parseRecordBody(record({ form_url: base + "a".repeat(4097 - base.length) }), METHODS), 400);
  });
  it("still allows a multi-line answer value", () => {
    expect(parseRecordBody(record({ fields: [row({ value: "a\nb" })] }), METHODS).doc.fields[0].value).toBe("a\nb");
  });
  it("rejects a bad job, a non-http form_url and a lone surrogate", () => {
    fail(() => parseRecordBody(record({ job: "x" }), METHODS), 400);
    fail(() => parseRecordBody(record({ form_url: "javascript:alert(1)" }), METHODS), 400);
    fail(() => parseRecordBody(record({ fields: [row({ value: "\ud800" })] }), METHODS), 400);
  });
});

describe("toYamlDoc", () => {
  it("is JSON that stays plain ASCII, so line-break and control characters cannot reshape the YAML", () => {
    const out = toYamlDoc({ a: "line sep\u0085nelé😀\ttab" });
    expect(out).toMatch(/^[\x20-\x7e\n]*$/);
    expect(out).toContain("\\u2028");
    expect(out).toContain("\\u0085");
    expect(out).toContain("\\U0001F600");
    expect(JSON.parse(out.replace("\\U0001F600", "\\ud83d\\ude00")).a).toBe("line sep\u0085nelé😀\ttab");
  });
});
