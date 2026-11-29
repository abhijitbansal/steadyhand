import { describe, expect, it } from "vitest";
import { EMBEDDED_ATS_HOSTS, isKnownAtsHost } from "../src/ats-hosts.js";

describe("isKnownAtsHost", () => {
  it.each(["www.comeet.co", "boards.greenhouse.io", "COMEET.CO.", "comeet.co", "jobs.lever.co"])("%s is a known ATS host", (host) => {
    expect(isKnownAtsHost(host)).toBe(true);
  });
  it.each(["notcomeet.co", "comeet.co.evil.test", "", "greenhouse.io.example.test", "evil-lever.co"])("%s is not", (host) => {
    expect(isKnownAtsHost(host)).toBe(false);
  });
  it("a non-string is not a host", () => {
    expect(isKnownAtsHost(undefined)).toBe(false);
    expect(isKnownAtsHost(null)).toBe(false);
  });
  it("the list has the fourteen hosts of the plan, in order", () => {
    expect(EMBEDDED_ATS_HOSTS).toHaveLength(14);
    expect(EMBEDDED_ATS_HOSTS[0]).toBe("comeet.co");
    expect(EMBEDDED_ATS_HOSTS[13]).toBe("applytojob.com");
  });
});
