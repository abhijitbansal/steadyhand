import { describe, expect, it } from "vitest";
import { MAX_WATCHERS, WATCH_MS, dismissCandidate, dropWatch, getWatchers, isExpired, judgeNavigation, judgeText, setCandidate, startWatch } from "../src/watch.js";
import { addressDigest, isSubmissionSignal, submissionSignals } from "../src/submission.js";

function fakeArea(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
  };
}

const NOW = 1_000_000;
const FORM = "https://boards.greenhouse.io/acme/jobs/101/apply?gh_jid=101&token=abc123#top";
const start = (session, tabId = 5, extra = {}) => startWatch(session, tabId, { job: "acme-ceo", url: FORM, baseline: [], textWatch: true, now: NOW, ...extra });

describe("startWatch and getWatchers", () => {
  it("stores the job, the origin only, a 30 minute deadline, the baseline and nothing about the page address", async () => {
    const session = fakeArea();
    const baseline = submissionSignals({ url: "https://x.test/a?status=success" }).map((s) => s.id);
    await start(session, 5, { baseline });
    const watcher = (await getWatchers(session))[5];
    expect(watcher).toEqual({ job: "acme-ceo", origin: "https://boards.greenhouse.io", tenant: "acme", startedAt: NOW, deadline: NOW + WATCH_MS, baseline, textWatch: true, ignore: [], snooze: "", candidate: null });
    expect(WATCH_MS).toBe(30 * 60 * 1000);
    expect(JSON.stringify(session.data)).not.toMatch(/abc123|gh_jid|apply|top/);
  });

  it("a watch on a form frame keeps the frame's id and origin (scheme and host), nothing of its address", async () => {
    const session = fakeArea();
    await start(session, 5, { frameId: 7, frameOrigin: "https://www.comeet.co" });
    expect((await getWatchers(session))[5]).toMatchObject({ frameId: 7, frameOrigin: "https://www.comeet.co" });
    expect(JSON.stringify(session.data)).not.toMatch(/jobs\/B1|apply/);
  });

  it.each([
    ["no origin", { frameId: 7, frameOrigin: "" }],
    ["frame 0", { frameId: 0, frameOrigin: "https://www.comeet.co" }],
    ["a frame id that is not a whole number", { frameId: 1.5, frameOrigin: "https://www.comeet.co" }],
  ])("a watch with %s is a top-frame watch", async (_name, extra) => {
    const session = fakeArea();
    await start(session, 5, extra);
    const watcher = (await getWatchers(session))[5];
    expect(watcher.frameId).toBeUndefined();
    expect(watcher.frameOrigin).toBeUndefined();
  });

  it.each([
    ["no job", { job: "" }],
    ["a job that is not a string", { job: 7 }],
    ["a page that is not http(s)", { url: "chrome://settings" }],
    ["a page that is not a URL", { url: "nope" }],
  ])("starts nothing for %s", async (_name, bad) => {
    const session = fakeArea();
    expect(await start(session, 5, bad)).toBeNull();
    expect(await getWatchers(session)).toEqual({});
  });

  it("restarting a tab replaces its watcher (a new step of the form has a new baseline and a new deadline)", async () => {
    const session = fakeArea();
    await start(session, 5, { baseline: ["url:path:thank"] });
    await setCandidate(session, 5, isSubmissionSignal({ url: "https://boards.greenhouse.io/acme/confirmation" }));
    await start(session, 5, { now: NOW + 5000 });
    expect((await getWatchers(session))[5]).toMatchObject({ baseline: [], candidate: null, startedAt: NOW + 5000 });
  });

  it("keeps the MAX_WATCHERS newest tabs", async () => {
    const session = fakeArea();
    for (let tab = 1; tab <= MAX_WATCHERS + 3; tab += 1) await start(session, tab);
    const ids = Object.keys(await getWatchers(session)).map(Number);
    expect(ids).toHaveLength(MAX_WATCHERS);
    expect(ids).not.toContain(1);
    expect(ids).toContain(MAX_WATCHERS + 3);
  });

  it("ignores a poisoned stored value and entries that are not watchers", async () => {
    expect(await getWatchers(fakeArea({ submitWatch: ["x"] }))).toEqual({});
    expect(await getWatchers(fakeArea({ submitWatch: { 5: "x", 6: { job: "" }, 7: { job: "a", origin: "https://x.test", deadline: 1 } } }))).toEqual({ 7: expect.objectContaining({ job: "a", candidate: null, baseline: [], ignore: [] }) });
  });

  it("drops one watcher", async () => {
    const session = fakeArea();
    await start(session, 5);
    await start(session, 6);
    await dropWatch(session, 5);
    expect(Object.keys(await getWatchers(session))).toEqual(["6"]);
    await dropWatch(session, 99); // not there: nothing happens
  });
});

describe("isExpired", () => {
  it("is false up to and including the deadline, true after it, and true for a watcher with no usable deadline", () => {
    const watcher = { deadline: NOW + WATCH_MS };
    expect(isExpired(watcher, NOW)).toBe(false);
    expect(isExpired(watcher, NOW + WATCH_MS)).toBe(false);
    expect(isExpired(watcher, NOW + WATCH_MS + 1)).toBe(true);
    expect(isExpired({}, NOW)).toBe(true);
    expect(isExpired({ deadline: "later" }, NOW)).toBe(true);
  });
});

describe("judgeNavigation", () => {
  const watcher = (extra = {}) => ({ job: "acme-ceo", origin: "https://boards.greenhouse.io", tenant: "acme", startedAt: NOW, deadline: NOW + WATCH_MS, baseline: [], textWatch: true, ignore: [], candidate: null, ...extra });
  const SAME = "https://boards.greenhouse.io/acme/jobs/101/confirmation";

  it("keeps the watch and reports a signal on the same site", () => {
    const verdict = judgeNavigation(watcher(), { url: SAME, title: "Acme" }, NOW + 1000);
    expect(verdict.keep).toBe(true);
    expect(verdict.signal).toMatchObject({ source: "url", word: "confirmation" });
  });

  it("keeps the watch without a signal on a step of the form", () => {
    expect(judgeNavigation(watcher(), { url: "https://boards.greenhouse.io/acme/jobs/101/apply/step-2", title: "Apply" }, NOW)).toEqual({ keep: true, signal: null });
  });

  it("a title change alone (no new address) can raise the signal on the same site", () => {
    const verdict = judgeNavigation(watcher(), { url: undefined, title: "Application submitted" }, NOW);
    expect(verdict).toMatchObject({ keep: true, signal: { source: "title" } });
  });

  it("ignores a signal the page already showed (baseline) and one the applicant dismissed", () => {
    const seen = isSubmissionSignal({ url: SAME }).key;
    expect(judgeNavigation(watcher({ baseline: [seen] }), { url: SAME }, NOW).signal).toBeNull();
    expect(judgeNavigation(watcher({ ignore: [seen] }), { url: SAME }, NOW).signal).toBeNull();
  });

  it.each([
    ["another site", "https://example.test/confirmation"],
    ["another sub-domain", "https://job-boards.greenhouse.io/acme/confirmation"],
    ["http instead of https", "http://boards.greenhouse.io/acme/confirmation"],
    ["another port", "https://boards.greenhouse.io:8443/acme/confirmation"],
    ["a page that is not http", "chrome://newtab/"],
    ["an address that is not a URL", "nope"],
  ])("ends the watch when the tab goes to %s, even with a signal there", (_name, url) => {
    expect(judgeNavigation(watcher(), { url, title: "Application submitted" }, NOW)).toEqual({ keep: false, reason: "left-site" });
  });

  it("ends the watch after the deadline, even with a signal", () => {
    expect(judgeNavigation(watcher(), { url: SAME }, NOW + WATCH_MS + 1)).toEqual({ keep: false, reason: "expired" });
  });
});

describe("setCandidate and dismissCandidate", () => {
  const signal = isSubmissionSignal({ url: "https://boards.greenhouse.io/acme/jobs/101/confirmation?token=abc123" });

  it("stores the first signal as id, source and a description, and never the address", async () => {
    const session = fakeArea();
    await start(session);
    expect(await setCandidate(session, 5, signal)).toBe(true);
    const stored = (await getWatchers(session))[5].candidate;
    expect(stored).toEqual({ id: "url:path:confirmation", key: signal.key, source: "url", describe: signal.describe });
    expect(JSON.stringify(session.data)).not.toContain("abc123");
  });

  it("keeps the first signal when a second one arrives, and does nothing without a watcher", async () => {
    const session = fakeArea();
    expect(await setCandidate(session, 5, signal)).toBe(false);
    await start(session);
    await setCandidate(session, 5, signal);
    expect(await setCandidate(session, 5, isSubmissionSignal({ title: "Application submitted" }))).toBe(false);
    expect((await getWatchers(session))[5].candidate.id).toBe("url:path:confirmation");
  });

  it("refuses a signal without an id", async () => {
    const session = fakeArea();
    await start(session);
    expect(await setCandidate(session, 5, { source: "url" })).toBe(false);
    expect(await setCandidate(session, 5, null)).toBe(false);
  });

  it("dismissing clears the candidate, remembers its id so the same signal never comes back, and keeps watching", async () => {
    const session = fakeArea();
    await start(session);
    await setCandidate(session, 5, signal);
    await dismissCandidate(session, 5);
    const watcher = (await getWatchers(session))[5];
    expect(watcher).toMatchObject({ candidate: null, ignore: [signal.key] });
    expect(judgeNavigation(watcher, { url: "https://boards.greenhouse.io/acme/jobs/101/confirmation?token=abc123" }, NOW).signal).toBeNull();
    expect(judgeNavigation(watcher, { url: "https://boards.greenhouse.io/acme/jobs/101/confirmation?token=other" }, NOW).signal).toMatchObject({ word: "confirmation" }); // another address is news
    expect(judgeNavigation(watcher, { url: "https://boards.greenhouse.io/acme/jobs/101/thank-you" }, NOW).signal).toMatchObject({ word: "thank" });
  });

  it("dismissing with no candidate or no watcher does nothing", async () => {
    const session = fakeArea();
    await dismissCandidate(session, 5);
    await start(session);
    await dismissCandidate(session, 5);
    expect((await getWatchers(session))[5].ignore).toEqual([]);
  });
});

describe("a shared host serves many employers: the company is part of the site", () => {
  const JOB_A = "https://job-boards.greenhouse.io/companya/jobs/111";
  const startA = (session) => startWatch(session, 5, { job: "company-a", url: JOB_A, baseline: [], textWatch: false, now: NOW });

  it("keeps the company, never the path", async () => {
    const session = fakeArea();
    await startA(session);
    expect((await getWatchers(session))[5]).toMatchObject({ origin: "https://job-boards.greenhouse.io", tenant: "companya" });
    expect(JSON.stringify(session.data)).not.toMatch(/jobs\/111/);
  });

  it("another company on the same host ends the watch, with or without a signal there", async () => {
    const session = fakeArea();
    await startA(session);
    const watcher = (await getWatchers(session))[5];
    expect(judgeNavigation(watcher, { url: "https://job-boards.greenhouse.io/companyb/jobs/222", title: "Job Application for Director at CompanyB" }, NOW)).toEqual({ keep: false, reason: "left-site" });
    expect(judgeNavigation(watcher, { url: "https://job-boards.greenhouse.io/companyb/jobs/222/confirmation" }, NOW)).toEqual({ keep: false, reason: "left-site" });
  });

  it("another job of the same company is still the same site (its own check is the panel's)", async () => {
    const session = fakeArea();
    await startA(session);
    const watcher = (await getWatchers(session))[5];
    expect(judgeNavigation(watcher, { url: "https://job-boards.greenhouse.io/companya/jobs/222/apply" }, NOW).keep).toBe(true);
  });

  it("a watch stored without a company (an older entry) is the same as the empty company", () => {
    const old = { job: "x", origin: "https://careers.example.test", startedAt: NOW, deadline: NOW + WATCH_MS, baseline: [], textWatch: false, ignore: [], candidate: null };
    expect(judgeNavigation(old, { url: "https://careers.example.test/thanks" }, NOW)).toMatchObject({ keep: true, signal: { word: "thanks" } });
  });
});

describe("Not now: every signal on the page, and the address it was pressed at", () => {
  const URL_A = "https://boards.greenhouse.io/acme/jobs/101/confirmation?token=abc123";
  const TITLE = "Thank you for applying";

  async function dismissed(extra) {
    const session = fakeArea();
    await start(session);
    await setCandidate(session, 5, isSubmissionSignal({ url: URL_A, title: TITLE }));
    const keys = submissionSignals({ url: URL_A, title: TITLE }).map((s) => s.key);
    await dismissCandidate(session, 5, { keys, snooze: addressDigest(URL_A), ...extra });
    return (await getWatchers(session))[5];
  }

  it("remembers the keys of the address AND the title, once each, and the digest of the address", async () => {
    const watcher = await dismissed();
    expect(watcher.ignore).toHaveLength(2);
    expect(watcher.ignore.map((key) => key.replace(/@[0-9a-f]+$/, "")).sort()).toEqual(["title:thank you for applying", "url:path:confirmation"]);
    expect(watcher.snooze).toBe(addressDigest(URL_A));
    expect(JSON.stringify(watcher)).not.toContain("abc123");
  });

  it("the title signal stays quiet at ANOTHER address once it was dismissed with the page (without the snooze)", async () => {
    const watcher = await dismissed({ snooze: "" });
    expect(judgeNavigation(watcher, { url: "https://boards.greenhouse.io/acme/jobs/101/done", title: TITLE }, NOW).signal).toBeNull();
  });

  it("the banner is snoozed at that address: a new title there raises nothing, a new address does", async () => {
    const watcher = await dismissed();
    expect(judgeNavigation(watcher, { url: URL_A, title: "Application submitted" }, NOW).signal).toBeNull();
    expect(judgeNavigation(watcher, { url: undefined, title: "Application submitted" }, NOW).signal).toMatchObject({ source: "title" }); // no address on the event: the title alone is judged
    expect(judgeNavigation(watcher, { url: "https://boards.greenhouse.io/acme/jobs/101/thank-you", title: "Acme" }, NOW).signal).toMatchObject({ word: "thank" });
  });

  it("the page text is snoozed too, and a text key from the page is ignored", async () => {
    const watcher = await dismissed();
    expect(judgeText(watcher, "We have received your application", URL_A)).toBeNull();
    expect(judgeText(watcher, "We have received your application", "https://boards.greenhouse.io/acme/jobs/101/other")).toMatchObject({ source: "text" });
    expect(judgeText({ ...watcher, snooze: "" }, "We have received your application", URL_A)).toMatchObject({ source: "text" });
  });
});
