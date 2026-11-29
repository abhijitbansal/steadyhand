import { describe, expect, it } from "vitest";
import { LINKEDIN_HOSTS, NOT_LINKEDIN_HOSTS } from "./linkedin-hosts.js";
import { bindingKey, isLinkedIn, isLinkedInUrl, jobIdFromUrl, matchTab, normalizeUrl } from "../src/match.js";

const job = (id, over = {}) => ({ id, company: "Acme", title: "VP Engineering", status: "tailored", apply_url: null, ats: null, urls: [], materials: [], record_missing: [], ...over });
const UUID = "3f2b8c1e-5a7d-4e19-9c3b-0a1d2e3f4a5b";

describe("normalizeUrl", () => {
  it("lowercases the host, drops the hash, the trailing slash and tracking params", () => {
    expect(normalizeUrl("HTTPS://Boards.Greenhouse.IO/acme/jobs/1/?utm_source=x&gh_src=y&source=z&ref=r&trk=t&utm_medium=m#apply")).toBe("https://boards.greenhouse.io/acme/jobs/1");
  });
  it("keeps the other query params, in a stable order", () => {
    expect(normalizeUrl("https://x.test/a?b=2&a=1")).toBe("https://x.test/a?a=1&b=2");
    expect(normalizeUrl("https://x.test/a?gh_jid=5")).toBe("https://x.test/a?gh_jid=5");
  });
  it("returns an empty string for text that is not an http(s) URL", () => {
    for (const bad of ["", "nope", "javascript:alert(1)", "chrome://extensions", null, undefined, 5]) expect(normalizeUrl(bad)).toBe("");
  });
});

describe("hash routes", () => {
  it("normalizeUrl keeps #/ and #!/ route fragments (the server keeps them too) and drops every other fragment", () => {
    expect(normalizeUrl("https://careers.test/app#/jobs/123")).toBe("https://careers.test/app#/jobs/123");
    expect(normalizeUrl("https://careers.test/app/?a=1#!/jobs/123")).toBe("https://careers.test/app?a=1#!/jobs/123");
    for (const hash of ["#top", "#token=abc", "#", "#/", "#!"]) {
      const kept = normalizeUrl(`https://careers.test/app${hash}`);
      expect(kept === "https://careers.test/app" || kept === "https://careers.test/app#/").toBe(true);
    }
    expect(normalizeUrl("https://careers.test/app#token=abc")).toBe("https://careers.test/app");
    expect(normalizeUrl("https://careers.test/app#section")).toBe("https://careers.test/app");
  });
  it("two jobs on one SPA path that differ only by the hash route get different binding keys, and matching still works", () => {
    expect(bindingKey("https://careers.test/app#/jobs/1")).not.toBe(bindingKey("https://careers.test/app#/jobs/2"));
    const jobs = [{ id: "a", company: "Acme", title: "x", status: "pursue", apply_url: "https://careers.test/app#/jobs/1" }, { id: "b", company: "Beta", title: "y", status: "pursue", apply_url: "https://careers.test/app#/jobs/2" }];
    expect(matchTab("https://careers.test/app/#/jobs/2", jobs).job.id).toBe("b");
  });
});

describe("bindingKey", () => {
  it("is the normalised URL without the fragment, keeping the identifying query params", () => {
    expect(bindingKey("https://Boards.test/acme/jobs/1/?gh_jid=1&x=2#frag")).toBe("https://boards.test/acme/jobs/1?gh_jid=1&x=2");
    expect(bindingKey("not a url")).toBe("");
  });
  it("two jobs on one path that differ only by a query id get different keys", () => {
    expect(bindingKey("https://careers.test/jobs?gh_jid=123")).not.toBe(bindingKey("https://careers.test/jobs?gh_jid=456"));
  });
  it("ignores tracking params, param order and the fragment", () => {
    const a = bindingKey("https://careers.test/jobs?gh_jid=123&utm_source=x&b=2&a=1#top");
    expect(a).toBe(bindingKey("https://careers.test/jobs?a=1&b=2&gh_jid=123&ref=y&gh_src=z"));
    expect(bindingKey("https://careers.test/jobs?utm_source=x&gh_src=y#top")).toBe("https://careers.test/jobs");
  });
});


describe("jobIdFromUrl", () => {
  it("reads the Greenhouse numeric id from the path or gh_jid", () => {
    expect(jobIdFromUrl("https://boards.greenhouse.io/acme/jobs/4012345")).toBe("4012345");
    expect(jobIdFromUrl("https://acme.com/careers?gh_jid=998877")).toBe("998877");
  });
  it("reads an Ashby or Lever UUID path segment, lowercased", () => {
    expect(jobIdFromUrl(`https://jobs.ashbyhq.com/acme/${UUID.toUpperCase()}/application`)).toBe(UUID);
    expect(jobIdFromUrl(`https://jobs.lever.co/acme/${UUID}/apply`)).toBe(UUID);
  });
  it("reads the Workday _R suffix", () => {
    expect(jobIdFromUrl("https://acme.wd5.myworkdayjobs.com/en-US/ext/job/Remote/VP-Engineering_R12345-1")).toBe("R12345");
    expect(jobIdFromUrl("https://acme.wd5.myworkdayjobs.com/en-US/ext/job/Remote/VP-Engineering_R12345/apply")).toBe("R12345");
  });
  it("is null when there is no id, and never matches a LinkedIn view id", () => {
    expect(jobIdFromUrl("https://example.com/careers")).toBeNull();
    expect(jobIdFromUrl("https://www.linkedin.com/jobs/view/3912345678")).toBeNull();
    expect(jobIdFromUrl("")).toBeNull();
  });
});

describe("matchTab", () => {
  it("exact apply_url wins", () => {
    const a = job("a", { apply_url: "https://boards.greenhouse.io/acme/jobs/1" });
    const b = job("b", { apply_url: "https://boards.greenhouse.io/acme/jobs/2" });
    const hit = matchTab("https://boards.greenhouse.io/acme/jobs/2", [a, b]);
    expect(hit?.job.id).toBe("b");
    expect(hit?.how).toBe("apply_url");
  });
  it("tracking params ignored", () => {
    const a = job("a", { apply_url: "https://boards.greenhouse.io/acme/jobs/1" });
    expect(matchTab("https://Boards.greenhouse.io/acme/jobs/1/?utm_source=li&gh_src=abc#app", [a])?.how).toBe("apply_url");
  });
  it("matches a stored listing url too", () => {
    const a = job("a", { urls: ["https://www.linkedin.com/jobs/view/3912345678"] });
    expect(matchTab("https://www.linkedin.com/jobs/view/3912345678/?trk=x", [a])).toEqual({ job: a, how: "listing" });
  });
  it("ats id match on same host", () => {
    const a = job("a", { apply_url: `https://jobs.ashbyhq.com/acme/${UUID}` });
    const hit = matchTab(`https://jobs.ashbyhq.com/acme/${UUID}/application`, [a, job("b")]);
    expect(hit).toEqual({ job: a, how: "ats-id" });
  });
  it("ats id match needs the same host", () => {
    const a = job("a", { apply_url: "https://boards.greenhouse.io/acme/jobs/777" });
    expect(matchTab("https://other.example.com/x?gh_jid=777", [a])).toBeNull();
  });
  it("ats id match that hits two jobs is ambiguous and returns null", () => {
    const a = job("a", { company: "Zed", apply_url: "https://boards.greenhouse.io/acme/jobs/9" });
    const b = job("b", { company: "Yak", apply_url: "https://boards.greenhouse.io/other/jobs/9" });
    expect(matchTab("https://boards.greenhouse.io/acme/jobs/9/apply", [a, b])).toBeNull();
  });
  it("linkedin-only job does not match an ats url", () => {
    const a = job("a", { company: "Zed", urls: ["https://www.linkedin.com/jobs/view/3912345678"] });
    expect(matchTab("https://boards.greenhouse.io/acme/jobs/3912345678", [a])).toBeNull();
  });
  it("company hint matches only when unique", () => {
    const acme = job("a", { company: "Acme" });
    const other = job("b", { company: "Northwind" });
    expect(matchTab("https://boards.greenhouse.io/acme/jobs/55", [acme, other])).toEqual({ job: acme, how: "company" });
    expect(matchTab("https://acme.wd5.myworkdayjobs.com/en-US/ext", [acme, other])?.job.id).toBe("a");
    const twin = job("c", { company: "Acme", title: "CTO" });
    expect(matchTab("https://boards.greenhouse.io/acme/jobs/55", [acme, twin, other])).toBeNull();
  });
  it("company hint ignores closed jobs when counting", () => {
    const open = job("a", { company: "Acme" });
    for (const status of ["skip", "rejected", "withdrawn", "declined", "accepted", "ghosted"]) {
      const closed = job("z", { company: "Acme", status });
      expect(matchTab("https://boards.greenhouse.io/acme/jobs/55", [open, closed])?.job.id).toBe("a");
      expect(matchTab("https://boards.greenhouse.io/acme/jobs/55", [closed])).toBeNull();
    }
  });
  it("company slug must be a whole host label or path segment", () => {
    const acme = job("a", { company: "Acme" });
    expect(matchTab("https://boards.greenhouse.io/acmecorp/jobs/55", [acme])).toBeNull();
    expect(matchTab("https://notacme.example.com/jobs", [acme])).toBeNull();
    expect(matchTab("https://example.com/search?q=acme", [acme])).toBeNull();
  });
  it("multi-word and legal-suffix company names produce slugs", () => {
    expect(matchTab("https://jobs.lever.co/acme-labs/x", [job("a", { company: "Acme Labs, Inc." })])?.job.id).toBe("a");
    expect(matchTab("https://boards.greenhouse.io/acmelabs/jobs/5", [job("a", { company: "Acme Labs" })])?.job.id).toBe("a");
    expect(matchTab("https://boards.greenhouse.io/acme/jobs/5", [job("a", { company: "Acme Inc" })])?.job.id).toBe("a");
  });
  it("no match returns null", () => {
    expect(matchTab("https://example.com/", [job("a")])).toBeNull();
    expect(matchTab("https://example.com/", [])).toBeNull();
    expect(matchTab("chrome://extensions", [job("a", { apply_url: "https://example.com/" })])).toBeNull();
  });
  it("tolerates odd job records", () => {
    const odd = [null, {}, job("a", { urls: null, apply_url: 5, company: null })];
    expect(matchTab("https://example.com/x", odd)).toBeNull();
  });
});

// The one place the panel decides "this is LinkedIn". dom.js repeats the rule for the page scripts (they cannot import);
// safety.test.js compares the two on the same table (linkedin-hosts.js).
describe("isLinkedIn and isLinkedInUrl", () => {
  it.each(LINKEDIN_HOSTS)("host %s is LinkedIn", (host) => {
    expect(isLinkedIn(host)).toBe(true);
    expect(isLinkedInUrl(`https://${host}/jobs/view/1`)).toBe(true);
  });
  it.each(NOT_LINKEDIN_HOSTS)("host %j is not LinkedIn", (host) => {
    expect(isLinkedIn(host)).toBe(false);
  });
  it("urls: only http(s) pages on a LinkedIn host; the path or query never counts", () => {
    expect(isLinkedInUrl("https://boards.greenhouse.io/linkedin")).toBe(false);
    expect(isLinkedInUrl("https://example.com/?next=https://linkedin.com/")).toBe(false);
    expect(isLinkedInUrl("https://linkedin.com@evil.example/")).toBe(false);
    expect(isLinkedInUrl("garbage")).toBe(false);
    expect(isLinkedInUrl("")).toBe(false);
    expect(isLinkedInUrl(undefined)).toBe(false);
  });
});
