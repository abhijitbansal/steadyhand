// @vitest-environment jsdom
// A watch belongs to one job on one page. A tab reused for another posting, a new Scan or a plain Fill ends it, so a
// confirmation page can never raise "Looks submitted" for an application the applicant did not fill and attach.
import { describe, expect, it, vi } from "vitest";
import { JOBS, click } from "./panel-env.js";
import { TAILORED, banner, expectNothingRecorded, filled, settle, stored, watcher } from "./watch-env.js";

const ACME_TWO = { ...JOBS[0], id: "acme-cfo", title: "CFO", apply_url: "https://boards.greenhouse.io/acme/jobs/202", materials: [] };
const GLOBEX = { ...JOBS[1], apply_url: "https://boards.greenhouse.io/globex/jobs/303" };
const move = (env, url, title = "Job Application") => {
  env.navigate(url, title);
  env.chrome.tabs.onUpdated.emit(11, { url }, env.tab);
};

describe("a tab reused for another job ends the watch (the same-host scenario)", () => {
  it("another company on the same host: the worker's and the poll's check end it before B's confirmation can raise a banner", async () => {
    const env = await filled({ jobs: [TAILORED, GLOBEX] });
    expect(watcher(env)).toMatchObject({ origin: "https://boards.greenhouse.io", tenant: "acme" });
    move(env, "https://boards.greenhouse.io/globex/jobs/303");
    await env.tick();
    expect(stored(env).submitWatch).toEqual({});
    expect(stored(env).recordSnapshots).toEqual({});
    move(env, "https://boards.greenhouse.io/globex/jobs/303/confirmation");
    await env.tick();
    await env.tick();
    await settle();
    expect(banner(env)).toBeNull();
    await expectNothingRecorded(env);
  });

  it("another job of the SAME company: the panel finds the tab on that job and ends the watch; typing by hand then submitting raises nothing for the first job", async () => {
    const env = await filled({ jobs: [TAILORED, ACME_TWO] });
    move(env, "https://boards.greenhouse.io/acme/jobs/202");
    await vi.waitFor(() => expect(env.q("[data-section=job]").textContent).toContain("CFO")); // the panel resolved the tab to the other job
    await vi.waitFor(() => expect(stored(env).submitWatch).toEqual({}));
    expect(stored(env).recordSnapshots).toEqual({});
    move(env, "https://boards.greenhouse.io/acme/jobs/202/confirmation");
    await env.tick();
    await env.tick();
    await settle();
    expect(banner(env)).toBeNull();
    await expectNothingRecorded(env);
  });

  it("a page that matches no job keeps the watch (a confirmation page rarely matches one)", async () => {
    const env = await filled({ jobs: [TAILORED, ACME_TWO] });
    move(env, "https://boards.greenhouse.io/acme/jobs/101/apply/step-2");
    await env.tick();
    await settle();
    expect(watcher(env)).toBeTruthy();
    expect(stored(env).recordSnapshots[11]).toBeTruthy();
  });

  it("it also ends when the applicant goes to the other job's page and back: the first job's watch is not revived", async () => {
    const env = await filled({ jobs: [TAILORED, ACME_TWO] });
    move(env, "https://boards.greenhouse.io/acme/jobs/202");
    await vi.waitFor(() => expect(stored(env).submitWatch).toEqual({}));
    move(env, "https://boards.greenhouse.io/acme/jobs/101/confirmation");
    await env.tick();
    await settle();
    expect(banner(env)).toBeNull();
  });
});

describe("a new Scan or a plain Fill ends an older watch and its answers", () => {
  it("Scan", async () => {
    const env = await filled();
    expect(watcher(env)).toBeTruthy();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(stored(env).submitWatch).toEqual({}));
    expect(stored(env).recordSnapshots).toEqual({});
    await vi.waitFor(() => expect(env.q("button[data-action=scan]").disabled).toBe(false));
  });

  it("Fill", async () => {
    const env = await filled();
    expect(watcher(env)).toBeTruthy();
    await env.app.actions.fill();
    expect(stored(env).submitWatch).toEqual({});
    expect(stored(env).recordSnapshots).toEqual({});
  });

  it("a confirmation after either one raises nothing and records nothing", async () => {
    const env = await filled();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(stored(env).submitWatch).toEqual({}));
    move(env, "https://boards.greenhouse.io/acme/jobs/101/confirmation");
    await env.tick();
    await settle();
    expect(banner(env)).toBeNull();
    await expectNothingRecorded(env);
  });

  it("Fill and attach still starts a fresh watch after a Scan", async () => {
    const env = await filled();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(stored(env).submitWatch).toEqual({}));
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(watcher(env)).toBeTruthy());
  });
});

describe("Not now on a page with several signals", () => {
  const PAGE = "https://boards.greenhouse.io/acme/jobs/101/confirmation?token=abc123";

  it("one press keeps every signal of that page away, even when the title or the address changes there", async () => {
    const env = await filled();
    move(env, PAGE, "Thank you for applying");
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
    click(env.q("button[data-action=dismiss-watch]"));
    await vi.waitFor(() => expect(banner(env)).toBeNull());
    expect(watcher(env).ignore.map((key) => key.replace(/@[0-9a-f]+$/, "")).sort()).toEqual(["title:thank you for applying", "url:path:confirmation"]);
    expect(watcher(env).snooze).toMatch(/^[0-9a-f]+$/);
    expect(JSON.stringify(stored(env).submitWatch)).not.toContain("abc123");
    env.navigate(PAGE, "Application submitted"); // the same page, a new title
    env.chrome.tabs.onUpdated.emit(11, { title: "Application submitted" }, env.tab);
    await env.tick();
    await env.tick();
    await settle();
    expect(banner(env)).toBeNull();
    await expectNothingRecorded(env);
  });

  it("a different address raises it again", async () => {
    const env = await filled();
    move(env, PAGE, "Thank you for applying");
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
    click(env.q("button[data-action=dismiss-watch]"));
    await vi.waitFor(() => expect(banner(env)).toBeNull());
    move(env, "https://boards.greenhouse.io/acme/jobs/101/thank-you", "Acme");
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
  });

  it("reads the page text too, where access was already granted: a phrase on the dismissed page does not bring it back", async () => {
    const env = await filled({ hasAccess: true });
    env.page.window.document.body.textContent = "Thank you for applying! We have received your application.";
    move(env, PAGE, "Acme");
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
    click(env.q("button[data-action=dismiss-watch]"));
    await vi.waitFor(() => expect(banner(env)).toBeNull());
    expect(watcher(env).ignore.some((key) => key.startsWith("text:"))).toBe(true);
    env.page.window.document.body.textContent = "Application submitted. We have received your application.";
    await env.tick();
    await env.tick();
    await settle();
    expect(banner(env)).toBeNull();
  });
});
