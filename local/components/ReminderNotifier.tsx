"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** One due reminder: only what a notice shows. Never a whole job. */
export interface Reminder {
  id: string;
  company: string;
  action: string | null;
  due: string;
}

/** How often an open tab refreshes its data and looks again for reminders that became due. */
export const NOTICE_INTERVAL_MS = 15 * 60 * 1000;

/** The browser calls the notifier needs, so a test can stand in for them. `permission()` is null when there is no Notification API. */
export interface NoticeApi {
  permission: () => string | null;
  request: () => Promise<string>;
  /** `tag` is the reminder id, so two tabs showing the same reminder collapse into one notice. */
  show: (title: string, body: string, tag: string) => void;
  /** null when the browser refuses storage; `memory` then keeps a notice from repeating while the page is open. */
  storage: Pick<Storage, "getItem" | "setItem"> | null;
}

export const noticeKey = (today: string): string => `jf-notified:${today}`;

const two = (n: number) => String(n).padStart(2, "0");

/** The date on this browser's clock, YYYY-MM-DD. The server-rendered date goes stale in a tab left open past midnight. */
export const clientToday = (now: Date = new Date()): string => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;

/** Ids already shown this page load, by day: the fallback for a browser that blocks storage. */
export type NoticeMemory = Map<string, Set<string>>;

function readSeen(api: NoticeApi, today: string, memory: NoticeMemory): Set<string> {
  const seen = new Set(memory.get(today));
  try {
    const raw = api.storage?.getItem(noticeKey(today)) ?? null;
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    if (Array.isArray(parsed)) for (const id of parsed) if (typeof id === "string") seen.add(id);
  } catch {
    // storage blocked or holding junk: the in-memory set still holds this page's notices
  }
  return seen;
}

function writeSeen(api: NoticeApi, today: string, seen: Set<string>, memory: NoticeMemory): void {
  memory.set(today, seen);
  try {
    api.storage?.setItem(noticeKey(today), JSON.stringify([...seen]));
  } catch {
    // storage blocked: `memory` carries it
  }
}

/** One notification per reminder per day: those whose id is not yet stored under today's key, then recorded. */
export function showUnseen(api: NoticeApi, due: readonly Reminder[], today: string, memory: NoticeMemory = new Map()): void {
  if (api.permission() !== "granted") return;
  const seen = readSeen(api, today, memory);
  const fresh = due.filter((reminder) => !seen.has(reminder.id));
  if (fresh.length === 0) return;
  for (const reminder of fresh) {
    api.show(`Follow up with ${reminder.company}`, reminder.action ?? "A follow-up is due.", reminder.id);
    seen.add(reminder.id);
  }
  writeSeen(api, today, seen, memory);
}

export interface NoticeOptions {
  /** Shared between runs so a blocked storage cannot make a notice repeat; a fresh one per call when omitted. */
  memory?: NoticeMemory;
  /** Called on every 15-minute tick before the check, so the page can fetch a fresh list. */
  onTick?: () => void;
}

/**
 * Tells `onPermission` the current permission (null without the API), shows what is due when it is granted, and checks again every
 * 15 minutes. It never asks for permission. `due` and `today` may be functions so a long-lived tab reads the latest list and the
 * current day. Returns the stop function.
 */
export function startNotices(
  api: NoticeApi,
  due: readonly Reminder[] | (() => readonly Reminder[]),
  today: string | (() => string),
  onPermission: (permission: string | null) => void,
  { memory = new Map(), onTick }: NoticeOptions = {},
): () => void {
  const currentDue = () => (typeof due === "function" ? due() : due);
  const currentDay = () => (typeof today === "function" ? today() : today);
  onPermission(api.permission());
  showUnseen(api, currentDue(), currentDay(), memory);
  const timer = setInterval(() => {
    onTick?.();
    showUnseen(api, currentDue(), currentDay(), memory);
  }, NOTICE_INTERVAL_MS);
  return () => clearInterval(timer);
}

/** The click handler of the Turn on button, the one place permission is asked. A grant shows what is due right away. */
export async function enableReminders(
  api: NoticeApi,
  due: readonly Reminder[],
  today: string,
  onPermission: (permission: string | null) => void,
  memory: NoticeMemory = new Map(),
): Promise<void> {
  const answer = await api.request();
  onPermission(answer);
  if (answer === "granted") showUnseen(api, due, today, memory);
}

export interface ReminderNotifierViewProps {
  permission: string | null;
  onEnable: () => void;
}

/** Presentation only: the one button, shown while the browser has not been asked. Nothing for any other state. */
export function ReminderNotifierView({ permission, onEnable }: ReminderNotifierViewProps) {
  if (permission !== "default") return null;
  return (
    <div className="lm-notifier">
      <button type="button" className="lm-quiet" onClick={onEnable}>Turn on reminders in this browser</button>
    </div>
  );
}

function browserApi(): NoticeApi | null {
  if (typeof Notification === "undefined") return null;
  let storage: NoticeApi["storage"] = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  return {
    permission: () => Notification.permission,
    request: () => Promise.resolve(Notification.requestPermission()),
    show: (title, body, tag) => {
      try {
        new Notification(title, { body, tag });
      } catch {
        // some browsers only allow notifications through a service worker; the page still lists the reminders
      }
    },
    storage,
  };
}

/**
 * Browser notices for follow-ups that are due. Asks for permission only when the owner presses the button, never on load.
 * The day comes from this browser's clock. Every 15 minutes it refreshes the page data (so a reminder that became due, or a new
 * day, reaches `due`), and a new `due` is checked the moment it arrives.
 */
export function ReminderNotifier({ due }: { due: Reminder[] }) {
  const router = useRouter();
  const [permission, setPermission] = useState<string | null>(null);
  const memory = useRef<NoticeMemory>(new Map());
  const latest = useRef(due);
  latest.current = due;
  const refresh = useRef(router.refresh);
  refresh.current = router.refresh;

  useEffect(() => {
    const api = browserApi();
    if (api === null) return undefined;
    return startNotices(api, () => latest.current, clientToday, setPermission, { memory: memory.current, onTick: () => refresh.current() });
  }, []);

  useEffect(() => {
    const api = browserApi();
    if (api !== null) showUnseen(api, due, clientToday(), memory.current);
  }, [due]);

  return (
    <ReminderNotifierView
      permission={permission}
      onEnable={() => {
        const api = browserApi();
        if (api !== null) void enableReminders(api, due, clientToday(), setPermission, memory.current);
      }}
    />
  );
}
