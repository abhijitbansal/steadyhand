import { describe, expect, it } from "vitest";
import { tabStates } from "../src/tabs.js";
import { bindingKey } from "../src/match.js";

const jobs = [
  { id: "acme-ceo", company: "Acme", title: "CEO", status: "tailored", apply_url: "https://boards.greenhouse.io/acme/jobs/101", ats: "greenhouse", urls: [] },
  { id: "globex-cto", company: "Globex", title: "CTO", status: "applied", apply_url: "https://jobs.ashbyhq.com/globex/6f1c2c1e-1111-4222-8333-444455556666", ats: "ashby", urls: [] },
  { id: "initech-vp", company: "Initech", title: "VP", status: "pursue", apply_url: null, ats: null, urls: [] },
];
const tab = (id, url) => ({ id, url, title: `T${id}` });

describe("tabStates", () => {
  it("lists a tab matched to a job as not-started", () => {
    const out = tabStates([tab(1, "https://boards.greenhouse.io/acme/jobs/101")], {}, jobs);
    expect(out).toEqual([{ tabId: 1, jobId: "acme-ceo", company: "Acme", title: "CEO", state: "not-started" }]);
  });

  it("applied job gives applied state", () => {
    const out = tabStates([tab(2, "https://jobs.ashbyhq.com/globex/6f1c2c1e-1111-4222-8333-444455556666/application")], {}, jobs);
    expect(out.map((r) => [r.jobId, r.state])).toEqual([["globex-cto", "applied"]]);
  });

  it.each(["applied", "screen", "interview", "offer", "ghosted", "rejected", "accepted", "declined"])("status %s counts as applied", (status) => {
    const list = [{ ...jobs[0], status }];
    expect(tabStates([tab(1, jobs[0].apply_url)], {}, list)[0].state).toBe("applied");
  });

  it("session flag gives in-progress", () => {
    const url = "https://boards.greenhouse.io/acme/jobs/101";
    const sessions = { 1: { key: bindingKey(url), state: "in-progress" } };
    expect(tabStates([tab(1, url)], {}, jobs, sessions)[0].state).toBe("in-progress");
  });

  it("a session flag for another page in the same tab is ignored", () => {
    const sessions = { 1: { key: "https://other.test/x", state: "in-progress" } };
    expect(tabStates([tab(1, "https://boards.greenhouse.io/acme/jobs/101")], {}, jobs, sessions)[0].state).toBe("not-started");
  });

  it("an applied job stays applied even with a session flag", () => {
    const url = "https://jobs.ashbyhq.com/globex/6f1c2c1e-1111-4222-8333-444455556666";
    const sessions = { 3: { key: bindingKey(url), state: "in-progress" } };
    expect(tabStates([tab(3, url)], {}, jobs, sessions)[0].state).toBe("applied");
  });

  it("unbound tab is omitted", () => {
    expect(tabStates([tab(1, "https://news.example.test/story"), tab(2, "chrome://extensions"), tab(3, undefined)], {}, jobs)).toEqual([]);
  });

  it("two tabs for one job both listed", () => {
    const url = "https://boards.greenhouse.io/acme/jobs/101";
    const out = tabStates([tab(1, url), tab(2, `${url}?gh_src=x`)], {}, jobs);
    expect(out.map((r) => [r.tabId, r.jobId])).toEqual([[1, "acme-ceo"], [2, "acme-ceo"]]);
  });

  it("a manual binding on the tab's URL wins and includes jobs without an apply_url", () => {
    const url = "https://careers.initech.example.test/apply/42?step=2";
    const out = tabStates([tab(7, url)], { [bindingKey(url)]: "initech-vp" }, jobs);
    expect(out.map((r) => [r.tabId, r.jobId, r.company])).toEqual([[7, "initech-vp", "Initech"]]);
  });

  it("a binding to a job that no longer exists falls back to matching, then omits", () => {
    const url = "https://news.example.test/story";
    expect(tabStates([tab(1, url)], { [bindingKey(url)]: "deleted-job" }, jobs)).toEqual([]);
  });

  it("keeps tab order and ignores a malformed tab list", () => {
    const a = "https://boards.greenhouse.io/acme/jobs/101";
    const b = "https://jobs.ashbyhq.com/globex/6f1c2c1e-1111-4222-8333-444455556666";
    expect(tabStates([tab(9, b), tab(4, a)], {}, jobs).map((r) => r.tabId)).toEqual([9, 4]);
    expect(tabStates(null, {}, jobs)).toEqual([]);
    expect(tabStates([null, { id: "x" }], {}, jobs)).toEqual([]);
  });
});
