// @vitest-environment jsdom
// Open in manager: the manager's cookie is SameSite=Strict, so a link followed from the side panel (a navigation started by
// chrome-extension://) reaches it without the cookie and lands on Forbidden. The panel opens every manager link with
// chrome.tabs.create, which Chrome treats as the browser's own navigation, and only for the paired server's own address.
import { describe, expect, it, vi } from "vitest";
import { SERVER, click, makeEnv } from "./panel-env.js";

const MANAGER_ROLES = ["job-link", "open-manager", "open-find", "tab-manager-link"];
const anchor = (env, role) => env.q(`a[data-role="${role}"]`);
const clickAnchor = (el) => {
  const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
};

async function mounted(options = {}) {
  const env = makeEnv(options);
  env.app = await env.mount();
  return env;
}

describe("manager links open with chrome.tabs.create", () => {
  it.each(MANAGER_ROLES)("a click on [data-role=%s] creates one tab at the paired server and is not followed by the panel", async (role) => {
    const env = await mounted();
    expect(anchor(env, role), role).not.toBeNull();
    const event = clickAnchor(anchor(env, role));
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1));
    const { url } = env.chrome.tabs.create.mock.calls[0][0];
    expect(url.startsWith(`${SERVER}/`)).toBe(true);
    expect(url).toBe(anchor(env, role).getAttribute("href"));
  });

  it("the Documents link keeps the #documents anchor of the job page", async () => {
    const env = await mounted();
    clickAnchor(anchor(env, "open-manager"));
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1));
    expect(env.chrome.tabs.create.mock.calls[0][0].url).toBe(`${SERVER}/jobs/acme-ceo#documents`);
  });

  it("the picker's confirmation link opens the same way", async () => {
    const env = await mounted({ tabUrl: "https://careers.nowhere.example.test/apply/1" });
    click(env.q("[data-role=pick-item]"));
    await vi.waitFor(() => expect(anchor(env, "pick-manager-link")).not.toBeNull());
    const event = clickAnchor(anchor(env, "pick-manager-link"));
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1));
    expect(env.chrome.tabs.create.mock.calls[0][0].url.startsWith(`${SERVER}/jobs/`)).toBe(true);
  });

  it("a middle-click (auxclick) is handled too: it opens a background tab and the anchor is not followed", async () => {
    const env = await mounted();
    const event = new window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    anchor(env, "job-link").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1));
    expect(env.chrome.tabs.create.mock.calls[0][0]).toEqual({ url: anchor(env, "job-link").getAttribute("href"), active: false });
  });

  it("an auxclick of another button (right) is left alone", async () => {
    const env = await mounted();
    const event = new window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 });
    anchor(env, "job-link").dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.chrome.tabs.create).not.toHaveBeenCalled();
  });

  it.each([["ctrlKey"], ["metaKey"]])("a click with %s opens a background tab", async (modifier) => {
    const env = await mounted();
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true, [modifier]: true });
    anchor(env, "job-link").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1));
    expect(env.chrome.tabs.create.mock.calls[0][0]).toEqual({ url: anchor(env, "job-link").getAttribute("href"), active: false });
  });

  it("a plain click still opens a foreground tab (no active flag)", async () => {
    const env = await mounted();
    clickAnchor(anchor(env, "job-link"));
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1));
    expect(env.chrome.tabs.create.mock.calls[0][0]).toEqual({ url: anchor(env, "job-link").getAttribute("href") });
  });

  it("a data-manager anchor whose href is another site creates no tab", async () => {
    const env = await mounted();
    const evil = document.createElement("a");
    evil.setAttribute("data-manager", "");
    evil.setAttribute("href", "https://evil.example.test/");
    env.root.append(evil);
    const event = clickAnchor(evil);
    expect(event.defaultPrevented).toBe(true); // the panel never follows it itself either
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.chrome.tabs.create).not.toHaveBeenCalled();
  });

  it("an address that only starts like the server's (127.0.0.1:48270) creates no tab", async () => {
    const env = await mounted();
    const lookalike = document.createElement("a");
    lookalike.setAttribute("data-manager", "");
    lookalike.setAttribute("href", `${SERVER}0/jobs/x`);
    env.root.append(lookalike);
    clickAnchor(lookalike);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.chrome.tabs.create).not.toHaveBeenCalled();
  });

  it("the anchors keep their href and target for assistive technology and a copied link", async () => {
    const env = await mounted();
    for (const role of MANAGER_ROLES) {
      expect(anchor(env, role).getAttribute("href").startsWith(`${SERVER}/`), role).toBe(true);
      expect(anchor(env, role).getAttribute("target"), role).toBe("_blank");
      expect(anchor(env, role).hasAttribute("data-manager"), role).toBe(true);
    }
  });

  it("a tab that cannot be created says so in the panel", async () => {
    const env = await mounted();
    env.chrome.tabs.create.mockRejectedValueOnce(new Error("no window"));
    clickAnchor(anchor(env, "job-link"));
    await vi.waitFor(() => expect(env.q("[data-role=manager-failed]")).not.toBeNull());
    expect(env.q("[data-role=manager-failed]").textContent).toBe("Could not open the manager.");
  });

  it("the help link still opens through its own handler, to the packaged help page", async () => {
    const env = await mounted();
    click(env.q("[data-action=open-help]"));
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1));
    expect(env.chrome.tabs.create.mock.calls[0][0].url).toContain("chrome-extension://test/src/help.html");
  });
});
