// @vitest-environment jsdom
// Apply with Claude pressed on the manager's job page: the job waits in the panel until the applicant presses Start there (Chrome gives site access only on a press in the panel).
import { describe, expect, it } from "vitest";
import { putApplyAsk } from "../src/bindings.js";
import { makeRunEnv, settle, startedEnv } from "./apply-run-env.js";
import { JOBS } from "./panel-env.js";

const PAGE = "http://127.0.0.1:4827/jobs/2026-10-13-acme-principal";
const waiting = (env, windowId = 3, job = JOBS[0].id) => putApplyAsk(env.chrome.storage.session, { job, tabId: env.other.id, windowId, at: env.clock.now });

async function onJobPage(options = {}) {
  const env = await makeRunEnv({ startUrl: PAGE, ...options });
  env.badges = [];
  env.chrome.action = { setBadgeText: async (badge) => { env.badges.push(badge); } };
  return env;
}

describe("a start asked for on the job page", () => {
  it("waits in a panel that opens later, names the job, and starts only on Start", async () => {
    const env = await onJobPage();
    await waiting(env);
    env.app = await env.mount();
    await settle();
    expect(env.section().textContent).toContain("Acme");
    expect(env.manager.log).toEqual([]);
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    await env.go("apply-start", "Start");
    expect(env.manager.log[0]).toBe("start");
    expect([...env.granted].join(" ")).toContain("https://boards.greenhouse.io/*");
  });
  it("shows at once in a panel that is open, and the badge goes", async () => {
    const env = await onJobPage();
    env.app = await env.mount();
    await settle();
    expect(env.button("apply-start")).toBe(null);
    await waiting(env);
    await settle();
    expect(env.button("apply-start", "Start")).not.toBe(null);
    expect(env.badges.at(-1)).toEqual({ tabId: env.other.id, text: "" });
  });
  it("is left for the panel of the other window", async () => {
    const env = await onJobPage();
    await waiting(env, 8);
    env.app = await env.mount();
    await settle();
    expect(env.button("apply-start")).toBe(null);
    expect(env.session.data.applyAsk).toBeDefined();
  });
  it("Cancel drops it", async () => {
    const env = await onJobPage();
    await waiting(env);
    env.app = await env.mount();
    await settle();
    await env.go("apply-cancel");
    expect(env.button("apply-start")).toBe(null);
    expect(env.manager.log).toEqual([]);
  });
  it("a job whose documents are not approved gets a sentence, not a Start", async () => {
    const env = await onJobPage({ jobs: [{ ...JOBS[0], status: "pursue" }] });
    await waiting(env);
    env.app = await env.mount();
    await settle();
    expect(env.button("apply-start")).toBe(null);
    expect(env.section().textContent).toMatch(/documents are not approved/);
  });
  it("does not disturb a run that is going on", async () => {
    const env = await startedEnv();
    await waiting(env);
    await settle();
    expect(env.button("apply-start")).toBe(null);
    expect(env.button("apply-stop")).not.toBe(null);
  });
});
