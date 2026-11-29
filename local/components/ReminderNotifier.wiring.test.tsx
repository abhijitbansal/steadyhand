import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@local/components/hooks-harness";
import { NOTICE_INTERVAL_MS, ReminderNotifier, type Reminder } from "@local/components/ReminderNotifier";

// The shipped component, with effects that really run: React's hooks are swapped for the harness's.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const A: Reminder = { id: "job-a", company: "Acme", action: "Send a note", due: "2026-10-24" };
const B: Reminder = { id: "job-b", company: "Globex", action: null, due: "2026-10-25" };

interface Shown { title: string; body?: string; tag?: string }
let shown: Shown[];
let request: ReturnType<typeof vi.fn<() => void>>;
let store: Map<string, string>;

function stubBrowser(permission: string, storage: "ok" | "blocked" = "ok") {
  shown = [];
  store = new Map();
  request = vi.fn<() => void>();
  class FakeNotification {
    static permission = permission;
    static requestPermission = async () => { request(); FakeNotification.permission = "granted"; return "granted"; };
    constructor(title: string, options?: { body?: string; tag?: string }) { shown.push({ title, ...options }); }
  }
  vi.stubGlobal("Notification", FakeNotification);
  const blocked = () => { throw new Error("blocked"); };
  vi.stubGlobal("window", {
    localStorage: storage === "ok"
      ? { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
      : { getItem: blocked, setItem: blocked },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 25, 9, 0, 0));
  refresh.mockClear();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("ReminderNotifier as shipped (effects run)", () => {
  it("shows a notice for each due reminder on mount, tagged with its id", () => {
    stubBrowser("granted");
    const view = mount(ReminderNotifier, { due: [A] });
    expect(shown).toEqual([{ title: "Follow up with Acme", body: "Send a note", tag: "job-a" }]);
    view.unmount();
  });

  it("a reminder that appears in a later due prop produces a notice, once", () => {
    stubBrowser("granted");
    const view = mount(ReminderNotifier, { due: [A] });
    view.setProps({ due: [A, B] });
    expect(shown.map((n) => n.tag)).toEqual(["job-a", "job-b"]);
    view.setProps({ due: [A, B] }); // a refresh that changes nothing
    expect(shown).toHaveLength(2);
    view.unmount();
  });

  it("every 15 minutes it refreshes the page data, and a new day (browser clock) notifies again", () => {
    stubBrowser("granted");
    const view = mount(ReminderNotifier, { due: [A] });
    expect(refresh).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(2026, 9, 26, 0, 5, 0)); // past midnight, tab left open
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(shown).toHaveLength(2); // the stale prop's reminder, on the new day
    expect(Object.keys(Object.fromEntries(store))).toEqual(["jf-notified:2026-10-25", "jf-notified:2026-10-26"]);
    view.setProps({ due: [A, B] }); // what the refreshed layout hands down
    expect(shown.map((n) => n.tag)).toEqual(["job-a", "job-a", "job-b"]);
    view.unmount();
  });

  it("blocked storage does not re-show notices when the layout refreshes or the timer ticks", () => {
    stubBrowser("granted", "blocked");
    const view = mount(ReminderNotifier, { due: [A] });
    view.setProps({ due: [A] });
    view.setProps({ due: [A] });
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS * 2);
    expect(shown).toHaveLength(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("asks for permission only on the click, then shows what is due", async () => {
    stubBrowser("default");
    const view = mount(ReminderNotifier, { due: [A] });
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS);
    expect(request).not.toHaveBeenCalled();
    const element = view.output as { props: { permission: string | null; onEnable: () => void } };
    expect(element.props.permission).toBe("default");
    element.props.onEnable();
    expect(request).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(shown.map((n) => n.tag)).toEqual(["job-a"]);
    view.unmount();
  });

  it("without the Notification API it renders nothing and starts no timer", () => {
    stubBrowser("granted");
    vi.stubGlobal("Notification", undefined);
    const view = mount(ReminderNotifier, { due: [A] });
    expect((view.output as { props: { permission: string | null } }).props.permission).toBeNull(); // the view then renders nothing
    expect(vi.getTimerCount()).toBe(0);
    view.unmount();
  });

  it("unmounting stops the timer", () => {
    stubBrowser("granted");
    const view = mount(ReminderNotifier, { due: [A] });
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
