import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applicationUrl, formUrl } from "../src/apply-url.js";

const { cases, form_url: formUrlCases } = JSON.parse(readFileSync(new URL("../../tests/fixtures/apply-url/cases.json", import.meta.url), "utf8"));

describe("formUrl (same pairs as tests/test_apply_url_fixture.py)", () => {
  it.each(formUrlCases.map((c) => [c.in, c.out]))("%s", (raw, out) => {
    expect(formUrl(raw)).toBe(out);
    expect(formUrl(formUrl(raw))).toBe(out);
  });
});

describe("applicationUrl (same cases as local/lib/apply-url.test.ts)", () => {
  it.each(cases.map((c) => [c.name, c]))("%s", (_name, c) => {
    expect(applicationUrl(c.job)).toEqual(c.expect);
  });
  it("ignores a non-object job", () => {
    expect(applicationUrl(null)).toEqual({ reason: "no-url" });
    expect(applicationUrl("https://x.test")).toEqual({ reason: "no-url" });
  });
});
