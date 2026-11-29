// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { hasAutoScan } from "../src/bindings.js";
import { click, makeEnv } from "./panel-env.js";

const TAB_ID = 11;
const plan = (env) => env.qa("[data-role=plan-row]");

/** A tab the Apply button opened: flagged for one automatic scan. */
async function flagged(options = {}, status = "complete") {
  const env = makeEnv(options);
  env.tab.status = status;
  await env.session.set({ autoScan: { [TAB_ID]: true } });
  return env;
}

describe("a tab the Apply button opened", () => {
  it("scans once by itself when the panel opens on it, then waits for the applicant to press Fill", async () => {
    const env = await flagged();
    await env.mount();
    await vi.waitFor(() => expect(plan(env).length).toBeGreaterThan(0));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
    expect(env.pageValue("first")).toBe(""); // nothing was filled
    expect(env.q("button[data-action=fill]")).not.toBeNull(); // Fill is offered, not pressed
    expect(await hasAutoScan(env.session, TAB_ID)).toBe(false);
  });

  it("does not scan a second time on a later refresh", async () => {
    const env = await flagged();
    await env.mount();
    await vi.waitFor(() => expect(plan(env).length).toBeGreaterThan(0));
    const before = env.chrome.tabs.query.mock.calls.length;
    env.chrome.tabs.onUpdated.emit(TAB_ID, { status: "complete" });
    env.chrome.tabs.onActivated.emit({});
    await vi.waitFor(() => expect(env.chrome.tabs.query.mock.calls.length).toBeGreaterThan(before + 3));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
  });

  it("never fills on its own", async () => {
    const env = await flagged();
    await env.mount();
    await vi.waitFor(() => expect(plan(env).length).toBeGreaterThan(0));
    const injected = env.scripts.filter((call) => call.func).map((call) => call.func.toString());
    expect(injected.every((code) => !/applyPlan|applyAll/.test(code))).toBe(true);
    expect(env.callsTo("/api/ext/record")).toEqual([]);
    expect(env.callsTo("/api/ext/bind")).toEqual([]);
  });

  it("waits for the page to finish loading, keeping the flag", async () => {
    const env = await flagged({}, "loading");
    await env.mount();
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
    expect(await hasAutoScan(env.session, TAB_ID)).toBe(true);
    env.tab.status = "complete";
    env.chrome.tabs.onUpdated.emit(TAB_ID, { status: "complete" });
    await vi.waitFor(() => expect(plan(env).length).toBeGreaterThan(0));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
  });

  it("clears the ! badge on that tab when the panel opens on it", async () => {
    const env = await flagged({}, "loading");
    await env.mount();
    expect(env.chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: TAB_ID, text: "" });
  });

  it("does not scan when the page matches no job", async () => {
    const env = await flagged({ tabUrl: "https://unrelated.example.test/page" });
    await env.mount();
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
    expect(env.chrome.scripting.executeScript).not.toHaveBeenCalled();
  });
});

describe("any other tab", () => {
  it("is never scanned automatically and its badge is left alone", async () => {
    const env = makeEnv();
    env.tab.status = "complete";
    await env.mount();
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
    expect(env.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(env.chrome.action.setBadgeText).not.toHaveBeenCalled();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(plan(env).length).toBeGreaterThan(0));
  });
});
