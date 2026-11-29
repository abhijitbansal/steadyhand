// pair-message.js: the /pair page's one-click pairing. The local manager's /pair page sends { type: "pair", base, token }
// (chrome.runtime.onMessageExternal; externally_connectable allows pages on 127.0.0.1 only). This module judges the message
// and, when it passes, stores it as a PENDING pair (settings.js). It never saves the settings: the panel asks the applicant,
// pings the manager with the token, and only then saves (panel-app.js).
//   - the message is exactly { type, base, token }
//   - `base` is a local server URL (api.js validateServerUrl: http, 127.0.0.1, a port)
//   - the sender's origin is exactly that base's origin, and the sender's page is exactly `/pair` on it
//   - the token is 1 to 512 characters with no whitespace
// Replies carry a fixed word, never the token, the base or any server text.

import { validateServerUrl } from "./api.js";
import { setPendingPair } from "./settings.js";

export const PAIR = "pair";
export const PAIR_PATH = "/pair";
const MAX_TOKEN = 512;
// A page cannot flood the panel's prompt: a second pending pair from the same origin within this time is refused ("too-fast").
export const MIN_GAP_MS = 5000;
const KEYS = ["base", "token", "type"];

const fail = (reason) => ({ ok: false, reason });

export function isPairMessage(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const keys = Object.keys(message).sort();
  return message.type === PAIR && keys.length === KEYS.length && keys.every((key, i) => key === KEYS[i]) && typeof message.base === "string" && typeof message.token === "string";
}

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** null when the message may be held as a pending pair; else a fixed word for what is wrong. */
export function pairProblem(message, sender) {
  const checked = validateServerUrl(message?.base);
  if (!checked.ok) return "bad-server";
  const origin = new URL(checked.url).origin;
  if (typeof sender?.origin !== "string" || sender.origin !== origin) return "bad-origin";
  const page = typeof sender.url === "string" ? parse(sender.url) : null;
  if (page === null || page.origin !== origin || page.pathname !== PAIR_PATH) return "bad-page";
  const token = message.token;
  if (typeof token !== "string" || token.length < 1 || token.length > MAX_TOKEN || /\s/.test(token)) return "bad-token";
  return null;
}

/** Stores the pending pair (the last message wins, at most one per origin per MIN_GAP_MS) and answers { ok: true }, or answers { ok: false, reason } and stores nothing. */
export async function acceptPair(message, sender, { storage, now = () => Date.now() }) {
  const problem = pairProblem(message, sender);
  if (problem !== null) return fail(problem);
  const stored = await setPendingPair(storage, { base: validateServerUrl(message.base).url, token: message.token, at: now() }, { minGapMs: MIN_GAP_MS });
  return stored ? { ok: true } : fail("too-fast");
}
