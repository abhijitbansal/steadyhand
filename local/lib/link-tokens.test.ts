import { describe, expect, it } from "vitest";
import { withoutTokenParams } from "./link-tokens";

const SECRET = "abcdefghijklmnopqrstuvwxyz0123456789";
const UUID = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";
const BASE = "https://boards.example.test/acme/jobs/1";

describe("withoutTokenParams", () => {
  it("drops query values and bare items that look like tokens, keeps ordinary ones and the fragment", () => {
    expect(withoutTokenParams(`${BASE}?gh_jid=101&token=${SECRET}&team=eng&sig=${SECRET}#top`)).toBe(`${BASE}?gh_jid=101&team=eng#top`);
    expect(withoutTokenParams(`${BASE}?${SECRET}&team=eng`)).toBe(`${BASE}?team=eng`);
    expect(withoutTokenParams(`${BASE}?${SECRET}`)).toBe(BASE);
    expect(withoutTokenParams(`${BASE}?a=${encodeURIComponent(`${SECRET}${SECRET}`)}`)).toBe(BASE);
  });

  it("keeps digits, UUIDs and the known job-id parameter names, even when the value is long", () => {
    expect(withoutTokenParams(`${BASE}?jid=${UUID}&n=12345678901234567890123`)).toBe(`${BASE}?jid=${UUID}&n=12345678901234567890123`);
    const long = "JR-0012345678901234567";
    for (const name of ["jobId", "job_id", "JobReqId", "requisitionId", "requisition_id", "gh_jid", "jid", "reqId", "jr"]) {
      expect(withoutTokenParams(`${BASE}?${name}=${long}&token=${SECRET}`), name).toBe(`${BASE}?${name}=${long}`);
    }
  });

  it("strips a token inside a kept hash route and leaves the route and its job ids alone", () => {
    expect(withoutTokenParams(`${BASE}#/apply?token=${SECRET}&jobId=7`)).toBe(`${BASE}#/apply?jobId=7`);
    expect(withoutTokenParams(`${BASE}#!/apply?${SECRET}`)).toBe(`${BASE}#!/apply`);
    expect(withoutTokenParams(`${BASE}?x=1#/apply?token=${SECRET}`)).toBe(`${BASE}?x=1#/apply`);
  });

  it("leaves a url with no query alone", () => {
    expect(withoutTokenParams(BASE)).toBe(BASE);
    expect(withoutTokenParams(`${BASE}#section`)).toBe(`${BASE}#section`);
  });
});
