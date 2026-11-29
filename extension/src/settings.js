// settings.js: the pairing settings. The only place the token and server URL are stored: chrome.storage.local
// (`jf.server`, `jf.token`). The server URL is validated on the way in and on the way out, so a tampered store cannot
// point the token at another host. The token is never read back into a visible field.
//
// The one other thing kept here is a pending pair (`jf.pendingPair`, chrome.storage.session: memory only): the server URL
// and token a /pair page sent (pair-message.js) that the applicant has not confirmed in the panel yet. It is one entry
// (the last message wins), it expires after PENDING_TTL_MS, and the panel takes it (reads and removes it) when the
// applicant presses Pair or Not now. Nothing here saves the settings from it: the panel pings the manager first.

import { DEFAULT_SERVER, validateServerUrl } from "./api.js";
import { withStorageLock } from "./tab-storage.js";

export const KEY_SERVER = "jf.server";
export const KEY_TOKEN = "jf.token";
const MAX_TOKEN = 512;

/** { server, token }: token is "" (unpaired) when none is stored or the stored server is not a local address. */
export async function loadSettings(local) {
  const stored = await local.get([KEY_SERVER, KEY_TOKEN]);
  const checked = validateServerUrl(stored?.[KEY_SERVER] ?? DEFAULT_SERVER);
  const token = typeof stored?.[KEY_TOKEN] === "string" ? stored[KEY_TOKEN] : "";
  return checked.ok && token !== "" ? { server: checked.url, token } : { server: checked.ok ? checked.url : DEFAULT_SERVER, token: "" };
}

export async function saveSettings(local, { server, token }) {
  const checked = validateServerUrl(server);
  if (!checked.ok) return checked;
  const clean = typeof token === "string" ? token.trim() : "";
  if (clean === "" || clean.length > MAX_TOKEN || /\s/.test(clean)) return { ok: false, error: "Enter the pairing token printed by `uv run jf local` (no spaces)." };
  await local.set({ [KEY_SERVER]: checked.url, [KEY_TOKEN]: clean });
  return { ok: true, server: checked.url };
}

export const PENDING_KEY = "jf.pendingPair";
export const PENDING_TTL_MS = 10 * 60_000;

/** The stored entry when it is well formed, local, and within PENDING_TTL_MS of `now`; else null. */
function validPending(stored, now) {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const { base, token, at } = stored;
  const checked = validateServerUrl(base);
  if (!checked.ok || checked.url !== base) return null;
  if (typeof token !== "string" || token === "" || token.length > MAX_TOKEN || /\s/.test(token)) return null;
  if (typeof at !== "number" || !Number.isFinite(at) || Math.abs(now - at) > PENDING_TTL_MS) return null;
  return { base, token, at };
}

// Every change to the pending pair runs alone through withStorageLock (tab-storage.js), which Web Locks serialises across the
// service worker and the panel; and every removal is compare-and-remove: it re-reads the key and removes it only if it still
// holds the very entry that was judged expired or taken. A newer request stored in between is never deleted.
const readStored = async (session) => (await session.get(PENDING_KEY))?.[PENDING_KEY];
const sameEntry = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Removes the key only while it still holds `seen`. Returns whether it removed it. */
async function removeIfStill(session, seen) {
  if (!sameEntry(await readStored(session), seen)) return false;
  await session.remove(PENDING_KEY);
  return true;
}

/** { stored, pending }: pending is null (none, malformed or expired); an expired or malformed entry is removed with its token. */
async function readPending(session, now) {
  const stored = await readStored(session);
  if (stored === undefined) return { stored, pending: null };
  const pending = validPending(stored, now);
  if (pending === null) await removeIfStill(session, stored);
  return { stored, pending };
}

/**
 * Replaces any earlier pending pair: the last message wins. `base` must already be the normalised server URL. With
 * `minGapMs`, a pending pair for the same base (the same origin) that is younger than that is kept and nothing is stored:
 * the answer is false (checked and written under one lock, so two messages cannot both pass).
 */
export const setPendingPair = (session, { base, token, at }, { minGapMs = 0 } = {}) =>
  withStorageLock(async () => {
    if (minGapMs > 0) {
      const { pending } = await readPending(session, at);
      if (pending !== null && pending.base === base && at - pending.at < minGapMs) return false;
    }
    await session.set({ [PENDING_KEY]: { base, token, at } });
    return true;
  });

/** The pending pair, or null (none, malformed, or expired: an expired or malformed entry is removed with its token). */
export const peekPendingPair = (session, now) => withStorageLock(async () => (await readPending(session, now)).pending);

/** Sweeps an expired or malformed pending pair (and its token) out of storage; a fresh one stays. */
export const purgeExpiredPending = async (session, now) => { await peekPendingPair(session, now); };

/**
 * Reads and removes the pending pair, so a pair is confirmed or dropped exactly once. With `expected` ({ base, at }: the entry
 * the panel showed) it takes only that entry: when the stored one is a different request, or one lands before the removal,
 * nothing is removed and the answer is null.
 */
export const takePendingPair = (session, now, expected = null) => withStorageLock(async () => {
  const { stored, pending } = await readPending(session, now);
  if (pending === null) return null;
  if (expected !== null && (pending.base !== expected.base || pending.at !== expected.at)) return null;
  return (await removeIfStill(session, stored)) ? pending : null;
});

/** Calls `onChange()` when the pending pair is set or removed (a pair message arrived while the panel is open). */
export function watchPendingPair(session, onChange) {
  session.onChanged?.addListener((changes) => {
    if (!changes || PENDING_KEY in changes) onChange();
  });
}
