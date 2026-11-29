import { describe, expect, it } from "vitest";
import { SHARED_HOSTS, sameSite, siteOf } from "../src/site.js";

describe("siteOf: the origin, and on a host shared by many employers the company", () => {
  it.each([
    ["https://boards.greenhouse.io/acme/jobs/101?gh_src=x", "https://boards.greenhouse.io", "acme"],
    ["https://job-boards.greenhouse.io/Acme/jobs/101/confirmation", "https://job-boards.greenhouse.io", "acme"],
    ["https://boards.greenhouse.io/embed/job_app?for=Acme&token=1", "https://boards.greenhouse.io", "acme"],
    ["https://boards.greenhouse.io/embed/job_app/confirmation?for=acme", "https://boards.greenhouse.io", "acme"],
    ["https://jobs.lever.co/acme/1b2c3d4e-aaaa-bbbb-cccc-1234567890ab/apply", "https://jobs.lever.co", "acme"],
    ["https://jobs.eu.lever.co/acme/x", "https://jobs.eu.lever.co", "acme"],
    ["https://jobs.ashbyhq.com/acme/9f0e/application", "https://jobs.ashbyhq.com", "acme"],
    ["https://jobs.smartrecruiters.com/Acme/743999-director", "https://jobs.smartrecruiters.com", "acme"],
    ["https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/abc", "https://jobs.smartrecruiters.com", "acme"],
    ["https://jobs.jobvite.com/acme/job/oAbC1fwq/apply", "https://jobs.jobvite.com", "acme"],
    ["https://ats.rippling.com/acme/jobs/uuid/apply", "https://ats.rippling.com", "acme"],
    ["https://career5.successfactors.com/career?company=Acme&career_ns=job_application", "https://career5.successfactors.com", "acme"],
    ["https://career2.successfactors.eu/career?company=acme&career_job_req_id=1", "https://career2.successfactors.eu", "acme"],
  ])("%s -> company %s", (url, origin, tenant) => {
    expect(siteOf(url)).toEqual({ origin, tenant });
  });

  it.each([
    ["Workday", "https://acme.wd5.myworkdayjobs.com/en-US/External/job/X_R1/apply"],
    ["iCIMS", "https://careers-acme.icims.com/jobs/1234/director-ai/job"],
    ["BambooHR", "https://acme.bamboohr.com/careers/123"],
  ])("%s has the company in the host name: the origin already says it, the path adds nothing", (_name, url) => {
    expect(siteOf(url).tenant).toBe("");
    expect(siteOf(url).origin).toBe(new URL(url).origin);
  });

  it("any other host is its origin only, whatever its path", () => {
    expect(siteOf("https://careers.initech.example.test/apply/9?x=1")).toEqual({ origin: "https://careers.initech.example.test", tenant: "" });
    expect(siteOf("https://careers.initech.example.test/other")).toEqual({ origin: "https://careers.initech.example.test", tenant: "" });
  });

  it("a host that only ends like a shared one is not shared", () => {
    expect(siteOf("https://notgreenhouse.io/acme/jobs/1").tenant).toBe("");
    expect(siteOf("https://greenhouse.io.evil.test/acme/jobs/1").tenant).toBe("");
  });

  it("keeps the company short, and is null for anything that is not an http(s) address", () => {
    expect(siteOf(`https://jobs.lever.co/${"a".repeat(200)}/x`).tenant).toHaveLength(64);
    for (const bad of ["chrome://newtab/", "nope", "", undefined, null, 5]) expect(siteOf(bad)).toBeNull();
  });

  it("lists every shared host the brief names, once", () => {
    expect(SHARED_HOSTS.map((entry) => entry.name).sort()).toEqual(["ashby", "bamboohr", "greenhouse", "icims", "jobvite", "lever", "rippling", "smartrecruiters", "successfactors", "workday"]);
  });
});

describe("sameSite", () => {
  it("compares origin and company", () => {
    const a = siteOf("https://jobs.lever.co/acme/1");
    expect(sameSite(a, siteOf("https://jobs.lever.co/acme/2/thanks"))).toBe(true);
    expect(sameSite(a, siteOf("https://jobs.lever.co/globex/1"))).toBe(false);
    expect(sameSite(a, siteOf("https://jobs.eu.lever.co/acme/1"))).toBe(false);
    expect(sameSite(a, null)).toBe(false);
    expect(sameSite(null, null)).toBe(false);
  });
});
