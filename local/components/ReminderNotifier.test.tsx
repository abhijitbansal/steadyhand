import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NOTICE_INTERVAL_MS, ReminderNotifier, clientToday, ReminderNotifierView, enableReminders, noticeKey, startNotices, type NoticeApi, type Reminder,
} from "@local/components/ReminderNotifier";
import { findOne } from "@local/components/tree-support";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

const TODAY = "2026-10-25";
const due: Reminder[] = [
  { id: "job-a", company: "Acme", action: "Send a note", due: "2026-10-24" },
  { id: "job-b", company: "Globex", action: null, due: "2026-10-25" },
];

function fakeApi(over: Partial<NoticeApi> = {}) {
  const store = new Map<string, string>();
  const shown: { title: string; body: string; tag: string }[] = [];
  const api: NoticeApi = {
    permission: () => "granted",
    request: vi.fn(async () => "granted"),
    show: (title, body, tag) => { shown.push({ title, body, tag }); },
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); } },
    ...over,
  };
  return { api, store, shown };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("ReminderNotifier", () => {
  it("never calls requestPermission on render, only on the click", () => {
    const request = vi.fn(async () => "granted");
    vi.stubGlobal("Notification", Object.assign(function Notification() {}, { permission: "default", requestPermission: request }));
    renderToStaticMarkup(<ReminderNotifier due={due} />);
    const { api } = fakeApi({ permission: () => "default", request });
    const stop = startNotices(api, due, TODAY, () => undefined);
    expect(request).not.toHaveBeenCalled();
    stop();

    const view = ReminderNotifierView({ permission: "default", onEnable: () => void enableReminders(api, due, TODAY, () => undefined) });
    expect(request).not.toHaveBeenCalled();
    const button = findOne(view, (e) => e.type === "button");
    (button.props.onClick as () => void)();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("shows the Turn on reminders button only while permission is default", () => {
    const html = (permission: string | null) => renderToStaticMarkup(<>{ReminderNotifierView({ permission, onEnable: () => undefined })}</>);
    expect(html("default")).toContain("Turn on reminders in this browser");
    for (const p of ["granted", "denied", null]) expect(html(p)).toBe("");
  });

  it("shows one notification per reminder per day: the same ids on a second run show nothing", () => {
    const { api, shown, store } = fakeApi();
    const stop = startNotices(api, due, TODAY, () => undefined);
    expect(shown).toHaveLength(2);
    expect(shown[0]).toEqual({ title: "Follow up with Acme", body: "Send a note", tag: "job-a" });
    expect(shown[1].title).toBe("Follow up with Globex");
    expect(JSON.parse(store.get(noticeKey(TODAY)) ?? "[]")).toEqual(["job-a", "job-b"]);
    stop();
    startNotices(api, due, TODAY, () => undefined)();
    expect(shown).toHaveLength(2);
    // tomorrow is a new key, so the same reminders show again
    startNotices(api, due, "2026-10-26", () => undefined)();
    expect(shown).toHaveLength(4);
  });

  it("a reminder added later is shown on the next 15-minute check, once, and a stopped check shows nothing", () => {
    vi.useFakeTimers();
    const { api, shown } = fakeApi();
    const list = [due[0]];
    const stop = startNotices(api, () => list, TODAY, () => undefined);
    expect(shown).toHaveLength(1);
    list.push(due[1]);
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS);
    expect(shown).toHaveLength(2);
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS);
    expect(shown).toHaveLength(2);
    stop();
    list.push({ id: "job-c", company: "Initech", action: null, due: TODAY });
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS * 2);
    expect(shown).toHaveLength(2);
  });

  it("shows nothing and asks for nothing unless permission is granted", () => {
    const { api, shown } = fakeApi({ permission: () => "denied" });
    startNotices(api, due, TODAY, () => undefined)();
    expect(shown).toHaveLength(0);
    expect(api.request).not.toHaveBeenCalled();
  });

  it("enableReminders shows the due notices once permission is granted, and not when it is refused", async () => {
    let state = "default";
    const granted = fakeApi({ permission: () => state, request: vi.fn(async () => (state = "granted")) });
    const seen: (string | null)[] = [];
    await enableReminders(granted.api, due, TODAY, (p) => seen.push(p));
    expect(seen).toEqual(["granted"]);
    expect(granted.shown).toHaveLength(2);

    const refused = fakeApi({ permission: () => "default", request: vi.fn(async () => "denied") });
    await enableReminders(refused.api, due, TODAY, (p) => seen.push(p));
    expect(seen).toEqual(["granted", "denied"]);
    expect(refused.shown).toHaveLength(0);
  });

  it("still shows the notice when storage is unavailable, and does not throw", () => {
    const { api, shown } = fakeApi({ storage: null });
    startNotices(api, due, TODAY, () => undefined)();
    expect(shown).toHaveLength(2);
    const blocked = () => { throw new Error("blocked"); };
    const throwing = fakeApi({ storage: { getItem: blocked, setItem: blocked } });
    expect(() => startNotices(throwing.api, due, TODAY, () => undefined)()).not.toThrow();
  });

  it("blocked storage does not make a notice repeat: the in-memory set carries it across ticks and across runs that share it", () => {
    vi.useFakeTimers();
    const blocked = () => { throw new Error("blocked"); };
    const { api, shown } = fakeApi({ storage: { getItem: blocked, setItem: blocked } });
    const memory = new Map<string, Set<string>>();
    const stop = startNotices(api, due, TODAY, () => undefined, { memory });
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS * 3);
    expect(shown).toHaveLength(2);
    stop();
    startNotices(api, due, TODAY, () => undefined, { memory })(); // a re-run after a page refresh, same page
    expect(shown).toHaveLength(2);
    const none = fakeApi({ storage: null });
    startNotices(none.api, due, TODAY, () => undefined)();
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS);
    expect(none.shown).toHaveLength(2);
  });

  it("calls onTick before each check, and the day may be a function read at each check", () => {
    vi.useFakeTimers();
    const { api, shown } = fakeApi();
    let day = TODAY;
    const onTick = vi.fn();
    const stop = startNotices(api, due, () => day, () => undefined, { onTick });
    expect(shown).toHaveLength(2);
    day = "2026-10-26";
    vi.advanceTimersByTime(NOTICE_INTERVAL_MS);
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(shown).toHaveLength(4);
    stop();
  });

  it("clientToday is the local calendar date of the browser clock", () => {
    expect(clientToday(new Date(2026, 9, 5, 23, 59))).toBe("2026-10-05");
    expect(clientToday(new Date(2026, 11, 31, 0, 0))).toBe("2026-12-31");
  });

  it("renders nothing without the Notification API", () => {
    expect(renderToStaticMarkup(<ReminderNotifier due={due} />)).toBe("");
    const { api } = fakeApi({ permission: () => null });
    const seen: (string | null)[] = [];
    startNotices(api, due, TODAY, (p) => seen.push(p))();
    expect(seen).toEqual([null]);
    expect(ReminderNotifierView({ permission: null, onEnable: () => undefined })).toBeNull();
  });
});
