import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPLYABLE_STATUSES, applicationUrl, formUrl, isLinkedIn, runBlocked } from "./apply-url";

const { cases, form_url: formUrlCases } = JSON.parse(readFileSync(new URL("../../tests/fixtures/apply-url/cases.json", import.meta.url), "utf8")) as {
  cases: { name: string; job: Parameters<typeof applicationUrl>[0]; expect: unknown }[];
  form_url: { in: string; out: string }[];
};

describe("applicationUrl (same cases as extension/test/apply-url.test.js)", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(applicationUrl(c.job)).toEqual(c.expect);
  });
});

describe("formUrl (same pairs as tests/test_apply_url_fixture.py)", () => {
  it.each(formUrlCases.map((c) => [c.in, c.out] as const))("%s", (raw, out) => {
    expect(formUrl(raw)).toBe(out);
    expect(formUrl(formUrl(raw))).toBe(out);
  });
});

describe("APPLYABLE_STATUSES", () => {
  it("is the statuses before an application is submitted", () => {
    expect([...APPLYABLE_STATUSES].sort()).toEqual(["found", "pursue", "scored", "tailored"]);
  });
});

const linkedinHosts = JSON.parse(readFileSync(new URL("../../tests/fixtures/linkedin-hosts.json", import.meta.url), "utf8")) as { pattern: string; linkedin: string[]; not_linkedin: string[] };

describe("isLinkedIn (the table every copy of the rule runs: tests/fixtures/linkedin-hosts.json)", () => {
  it.each(linkedinHosts.linkedin)("%s is LinkedIn", (host) => {
    expect(isLinkedIn(host)).toBe(true);
  });
  it.each(linkedinHosts.not_linkedin)("%j is not LinkedIn", (host) => {
    expect(isLinkedIn(host)).toBe(false);
  });
  it("is the pattern of jobfinder/platforms.py", () => {
    expect(isLinkedIn.toString()).toContain(linkedinHosts.pattern);
  });
  it("a job with only a LinkedIn-family address has no company link to open", () => {
    for (const url of ["https://lnkd.in/abc", "https://media.licdn.com/x", "https://www.linkedin.de/jobs/view/1"]) {
      expect(applicationUrl({ apply_url: null, urls: [url], status: "scored" } as Parameters<typeof applicationUrl>[0])).toEqual({ reason: "linkedin-only" });
    }
  });
});

describe("runBlocked: why Apply with Claude is off", () => {
  const ready = { status: "tailored", record_missing_no_cover: [], apply_url: "https://jobs.example.test/1/apply", urls: [] };
  it("is on for an approved job with the company's https form", () => {
    expect(runBlocked(ready)).toBeNull();
  });
  it.each([
    [{ status: "pursue" }, /documents are approved/],
    [{ record_missing_no_cover: ["claims.md"] }, /documents are approved/],
    [{ apply_url: null }, /own application link/],
    [{ apply_url: null, urls: ["https://www.linkedin.com/jobs/view/1"] }, /own application link/],
    [{ apply_url: "https://www.linkedin.com/jobs/view/1" }, /https link to the company's own/],
    [{ apply_url: "http://jobs.example.test/1" }, /https link to the company's own/],
  ])("%j", (over, words) => {
    expect(runBlocked({ ...ready, ...over })).toMatch(words);
  });
});
