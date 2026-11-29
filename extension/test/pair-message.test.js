import { describe, expect, it } from "vitest";
import { acceptPair, isPairMessage, pairProblem } from "../src/pair-message.js";
import { PENDING_KEY, PENDING_TTL_MS, peekPendingPair, purgeExpiredPending, setPendingPair, takePendingPair, watchPendingPair } from "../src/settings.js";

const BASE = "http://127.0.0.1:4827";
const TOKEN = "synthetic-pair-token-0123456789abcdef";
const NOW = 5_000_000;
const message = (extra = {}) => ({ type: "pair", base: BASE, token: TOKEN, ...extra });
const sender = (extra = {}) => ({ origin: BASE, url: `${BASE}/pair`, ...extra });

function area(initial = {}) {
  const data = { ...initial };
  const listeners = [];
  const fire = (changes) => { if (Object.keys(changes).length > 0) listeners.forEach((fn) => fn(changes, "session")); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  return {
    data, listeners,
    onChanged: { addListener: (fn) => listeners.push(fn) },
    get: async (keys) => Object.fromEntries([].concat(keys).filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
    // like Chrome: onChanged reports only keys whose value really changed
    set: async (obj) => {
      const changes = {};
      for (const [key, value] of Object.entries(obj)) if (!(key in data) || !same(data[key], value)) changes[key] = { oldValue: data[key], newValue: value };
      Object.assign(data, structuredClone(obj));
      fire(changes);
    },
    remove: async (key) => {
      const changes = {};
      for (const k of [].concat(key)) if (k in data) changes[k] = { oldValue: data[k] };
      for (const k of [].concat(key)) delete data[k];
      fire(changes);
    },
  };
}

describe("isPairMessage", () => {
  it("accepts exactly type, base and token", () => {
    expect(isPairMessage(message())).toBe(true);
  });
  it.each([[null], [undefined], ["pair"], [42], [[]], [{}], [{ type: "pair" }], [{ type: "pair", base: BASE }], [{ type: "pair", base: 1, token: TOKEN }], [{ type: "pair", base: BASE, token: 1 }], [{ type: "PAIR", base: BASE, token: TOKEN }], [{ type: "jf-open-job", base: BASE, token: TOKEN }]])("ignores %j", (odd) => {
    expect(isPairMessage(odd)).toBe(false);
  });
  it("refuses extra keys", () => {
    expect(isPairMessage(message({ extra: 1 }))).toBe(false);
    expect(isPairMessage(message({ server: BASE }))).toBe(false);
  });
});

describe("pairProblem", () => {
  it("accepts a pair message only from the exact /pair url on the base origin", () => {
    expect(pairProblem(message(), sender())).toBeNull();
    expect(pairProblem(message(), sender({ url: `${BASE}/pair?from=ui#top` }))).toBeNull(); // query and fragment are not the path
    expect(pairProblem(message({ base: `${BASE}/` }), sender())).toBeNull();
  });
  it.each([
    ["wrong port", message(), sender({ origin: "http://127.0.0.1:4900", url: "http://127.0.0.1:4900/pair" })],
    ["a page on 127.0.0.1 on another port, base claims the manager's", message({ base: "http://127.0.0.1:9999" }), sender()],
    ["another path", message(), sender({ url: `${BASE}/jobs/2026-10-13-acme-principal` })],
    ["a longer path", message(), sender({ url: `${BASE}/pair/extra` })],
    ["a trailing slash", message(), sender({ url: `${BASE}/pair/` })],
    ["a prefix", message(), sender({ url: `${BASE}/pairs` })],
    ["a different case", message(), sender({ url: `${BASE}/Pair` })],
    ["the root", message(), sender({ url: `${BASE}/` })],
    ["https", message({ base: "https://127.0.0.1:4827" }), sender({ origin: "https://127.0.0.1:4827", url: "https://127.0.0.1:4827/pair" })],
    ["localhost", message({ base: "http://localhost:4827" }), sender({ origin: "http://localhost:4827", url: "http://localhost:4827/pair" })],
    ["a remote host", message({ base: "http://evil.example.test:4827" }), sender({ origin: "http://evil.example.test:4827", url: "http://evil.example.test:4827/pair" })],
    ["no sender origin", message(), { url: `${BASE}/pair` }],
    ["no sender url", message(), { origin: BASE }],
    ["no sender", message(), undefined],
    ["a sender url on another origin than its origin", message(), sender({ url: "http://127.0.0.1:9999/pair" })],
    ["a garbage sender url", message(), sender({ url: "not a url" })],
  ])("refuses %s", (_name, msg, from) => {
    expect(pairProblem(msg, from)).toEqual(expect.any(String));
  });
  it("refuses extra keys, a token with whitespace and a 513-char token", () => {
    expect(isPairMessage(message({ more: true }))).toBe(false);
    for (const token of ["has space", "tab\there", "new\nline", " leading", "trailing ", ""]) expect(pairProblem(message({ token }), sender()), JSON.stringify(token)).toBe("bad-token");
    expect(pairProblem(message({ token: "a".repeat(513) }), sender())).toBe("bad-token");
    expect(pairProblem(message({ token: "a".repeat(512) }), sender())).toBeNull();
    expect(pairProblem(message({ token: "a" }), sender())).toBeNull();
  });
  it("answers with a fixed word that holds neither the token nor the base", () => {
    const tokenWithSpace = `${TOKEN} x`;
    for (const [msg, from] of [[message({ token: tokenWithSpace }), sender()], [message({ base: "http://evil.example.test:1" }), sender()], [message(), sender({ url: `${BASE}/other` })]]) {
      const problem = pairProblem(msg, from);
      expect(problem).toMatch(/^[a-z-]+$/);
      expect(problem).not.toContain(TOKEN);
    }
  });
});

describe("acceptPair", () => {
  it("stores a pending pair and nothing else (the settings are not its to write: background.test.js checks the local area)", async () => {
    const session = area();
    const reply = await acceptPair(message(), sender(), { storage: session, now: () => NOW });
    expect(reply).toEqual({ ok: true });
    expect(session.data[PENDING_KEY]).toEqual({ base: BASE, token: TOKEN, at: NOW });
    expect(Object.keys(session.data)).toEqual([PENDING_KEY]);
  });
  it("normalises the base it stores", async () => {
    const session = area();
    await acceptPair(message({ base: ` ${BASE}/ ` }), sender(), { storage: session, now: () => NOW });
    expect(session.data[PENDING_KEY].base).toBe(BASE);
  });
  it("stores nothing and answers a fixed word for a problem", async () => {
    const session = area();
    const reply = await acceptPair(message(), sender({ url: `${BASE}/jobs/x` }), { storage: session, now: () => NOW });
    expect(reply).toEqual({ ok: false, reason: expect.stringMatching(/^[a-z-]+$/) });
    expect(session.data).toEqual({});
  });
  it("the reply to the page never contains the token", async () => {
    const session = area();
    const replies = [
      await acceptPair(message(), sender(), { storage: session, now: () => NOW }),
      await acceptPair(message({ token: `${TOKEN} bad` }), sender(), { storage: session, now: () => NOW }),
      await acceptPair(message(), sender({ origin: "http://127.0.0.1:1" }), { storage: session, now: () => NOW }),
      await acceptPair(message({ base: "http://evil.example.test:1" }), sender(), { storage: session, now: () => NOW }),
    ];
    for (const reply of replies) expect(JSON.stringify(reply)).not.toContain(TOKEN);
  });
  describe("a flood from one origin", () => {
    const send = (session, at, extra = {}) => acceptPair(message(extra), sender(), { storage: session, now: () => at });

    it("refuses a second pending from the same origin within 5000 ms with a fixed word, and stores nothing", async () => {
      const session = area();
      expect(await send(session, NOW)).toEqual({ ok: true });
      const reply = await send(session, NOW + 4999, { token: "second-token-second-token-second-11" });
      expect(reply).toEqual({ ok: false, reason: "too-fast" });
      expect(session.data[PENDING_KEY]).toEqual({ base: BASE, token: TOKEN, at: NOW }); // the first one is untouched
      expect(JSON.stringify(reply)).not.toContain("second-token");
    });
    it("accepts again from 5000 ms on, and the newer message then wins", async () => {
      const session = area();
      await send(session, NOW);
      expect(await send(session, NOW + 5000, { token: "second-token-second-token-second-11" })).toEqual({ ok: true });
      expect(session.data[PENDING_KEY]).toMatchObject({ token: "second-token-second-token-second-11", at: NOW + 5000 });
    });
    it("does not limit another origin, or a request after the first was answered or expired", async () => {
      const session = area();
      await send(session, NOW);
      const other = await acceptPair(message({ base: "http://127.0.0.1:4900" }), sender({ origin: "http://127.0.0.1:4900", url: "http://127.0.0.1:4900/pair" }), { storage: session, now: () => NOW + 1 });
      expect(other).toEqual({ ok: true });
      await takePendingPair(session, NOW + 2); // answered in the panel
      expect(await send(session, NOW + 3)).toEqual({ ok: true });
      expect(await send(session, NOW + PENDING_TTL_MS + 10_000)).toEqual({ ok: true }); // the earlier one expired
    });
  });

  it("the last message wins", async () => {
    const session = area();
    await acceptPair(message({ token: "first-token" }), sender(), { storage: session, now: () => NOW });
    await acceptPair(message({ token: "second-token", base: "http://127.0.0.1:4900" }), sender({ origin: "http://127.0.0.1:4900", url: "http://127.0.0.1:4900/pair" }), { storage: session, now: () => NOW + 1 });
    expect(await peekPendingPair(session, NOW + 2)).toEqual({ base: "http://127.0.0.1:4900", token: "second-token", at: NOW + 1 });
  });
});

describe("pending pair", () => {
  it("peek reads without taking; take reads once and clears", async () => {
    const session = area();
    await setPendingPair(session, { base: BASE, token: TOKEN, at: NOW });
    expect(await peekPendingPair(session, NOW + 1)).toEqual({ base: BASE, token: TOKEN, at: NOW });
    expect(await peekPendingPair(session, NOW + 1)).not.toBeNull();
    expect(await takePendingPair(session, NOW + 1)).toEqual({ base: BASE, token: TOKEN, at: NOW });
    expect(await takePendingPair(session, NOW + 1)).toBeNull();
    expect(session.data).toEqual({});
  });
  it("expires after PENDING_TTL_MS: null from peek and take, and the stored token goes", async () => {
    expect(PENDING_TTL_MS).toBe(10 * 60_000);
    const session = area();
    await setPendingPair(session, { base: BASE, token: TOKEN, at: NOW });
    expect(await peekPendingPair(session, NOW + PENDING_TTL_MS)).not.toBeNull(); // on the edge: still valid
    expect(await peekPendingPair(session, NOW + PENDING_TTL_MS + 1)).toBeNull();
    expect(session.data).toEqual({});
    await setPendingPair(session, { base: BASE, token: TOKEN, at: NOW });
    expect(await takePendingPair(session, NOW + PENDING_TTL_MS + 1)).toBeNull();
    expect(session.data).toEqual({});
  });
  it("a tampered or malformed entry is null", async () => {
    for (const bad of ["x", null, { base: "https://evil.example.test", token: TOKEN, at: NOW }, { base: BASE, token: 5, at: NOW }, { base: BASE, token: TOKEN, at: "now" }, { base: BASE, token: "a b", at: NOW }, { base: BASE, token: "a".repeat(513), at: NOW }]) {
      const session = area({ [PENDING_KEY]: bad });
      expect(await peekPendingPair(session, NOW + 1), JSON.stringify(bad)).toBeNull();
    }
  });
  describe("removal is compare-and-remove", () => {
    const fresh = { base: BASE, token: "fresh-token-fresh-token-fresh-1111", at: NOW + PENDING_TTL_MS + 5 };
    const expired = { base: BASE, token: TOKEN, at: NOW };
    /** The first read of the pending key returns what was stored, then another context stores `after` (as acceptPair would). */
    const racing = (stored, after) => {
      const session = area({ [PENDING_KEY]: stored });
      const realGet = session.get;
      let first = true;
      session.get = async (key) => {
        const result = await realGet(key);
        if (first && key === PENDING_KEY) { first = false; session.data[PENDING_KEY] = after; }
        return result;
      };
      return session;
    };
    const LATER = NOW + PENDING_TTL_MS + 6;

    it("purge does not delete a fresh entry stored after it judged the old one expired", async () => {
      const session = racing(expired, fresh);
      await purgeExpiredPending(session, LATER);
      expect(session.data[PENDING_KEY]).toEqual(fresh);
    });
    it("peek's expiry removal is compare-and-remove too", async () => {
      const session = racing(expired, fresh);
      expect(await peekPendingPair(session, LATER)).toBeNull();
      expect(session.data[PENDING_KEY]).toEqual(fresh);
    });
    it("an expired entry that nobody replaced is still removed", async () => {
      const session = area({ [PENDING_KEY]: expired });
      await purgeExpiredPending(session, LATER);
      expect(session.data).toEqual({});
    });
    it("take with the expected entry removes only that entry", async () => {
      const entry = { base: BASE, token: TOKEN, at: NOW };
      const session = area({ [PENDING_KEY]: entry });
      expect(await takePendingPair(session, NOW + 1, { base: BASE, at: NOW })).toEqual(entry);
      expect(session.data).toEqual({});
    });
    it("take with an expected entry that is no longer the stored one takes nothing, even if another lands in between", async () => {
      const entry = { base: BASE, token: TOKEN, at: NOW };
      const other = { base: "http://127.0.0.1:4900", token: "other-token-other-token-other-2222", at: NOW + 1 };
      const stored = area({ [PENDING_KEY]: other });
      expect(await takePendingPair(stored, NOW + 2, { base: BASE, at: NOW })).toBeNull();
      expect(stored.data[PENDING_KEY]).toEqual(other);
      const session = racing(entry, other); // read sees `entry`, then `other` lands
      expect(await takePendingPair(session, NOW + 2, { base: BASE, at: NOW })).toBeNull();
      expect(session.data[PENDING_KEY]).toEqual(other);
    });
    it("a same-base entry with a later `at` is a different entry", async () => {
      const session = area({ [PENDING_KEY]: { base: BASE, token: TOKEN, at: NOW + 7 } });
      expect(await takePendingPair(session, NOW + 8, { base: BASE, at: NOW })).toBeNull();
      expect(session.data[PENDING_KEY]).toBeDefined();
    });
  });
  it("a time in the future is not a valid pending pair", async () => {
    const session = area({ [PENDING_KEY]: { base: BASE, token: TOKEN, at: NOW + PENDING_TTL_MS * 5 } });
    expect(await peekPendingPair(session, NOW)).toBeNull();
  });
  it("watch calls back for a change of the pending key only", async () => {
    const session = area();
    const seen = [];
    watchPendingPair(session, () => seen.push("changed"));
    await session.set({ other: 1 });
    expect(seen).toEqual([]);
    await setPendingPair(session, { base: BASE, token: TOKEN, at: NOW });
    expect(seen).toEqual(["changed"]);
    await takePendingPair(session, NOW);
    expect(seen).toEqual(["changed", "changed"]);
  });
  it("the fake area fires only for real changes, as Chrome does", async () => {
    const session = area();
    const seen = [];
    watchPendingPair(session, () => seen.push("changed"));
    await setPendingPair(session, { base: BASE, token: TOKEN, at: NOW });
    await setPendingPair(session, { base: BASE, token: TOKEN, at: NOW }); // same value: no event
    await session.remove("not-there"); // nothing to remove: no event
    expect(seen).toEqual(["changed"]);
  });
});
