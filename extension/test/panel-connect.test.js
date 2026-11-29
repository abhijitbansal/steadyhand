// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SERVER, TOKEN, click, json, makeEnv, setValue } from "./panel-env.js";

const status = (env) => env.q("[data-role=status]").textContent;

describe("pairing screen", () => {
  it("unpaired: shows the pairing form with the default server, a masked token field, and makes no API call", async () => {
    const env = makeEnv({ paired: false });
    await env.mount();
    expect(status(env)).toMatch(/not paired/i);
    expect(env.q("input[name=server]").value).toBe(SERVER);
    expect(env.q("input[name=token]").type).toBe("password");
    expect(env.q("input[name=token]").value).toBe("");
    expect(env.calls).toEqual([]);
    expect(env.q("[data-role=job-header]")).toBeNull();
  });

  it("refuses to save a server that is not the local one, and stores nothing", async () => {
    const env = makeEnv({ paired: false });
    await env.mount();
    setValue(env.q("input[name=server]"), "https://evil.example.test:4827");
    setValue(env.q("input[name=token]"), TOKEN);
    click(env.q("button[data-action=save]"));
    await vi.waitFor(() => expect(env.q("[data-role=connection-error]").textContent).toMatch(/127\.0\.0\.1/));
    expect(env.local.writes).toEqual([]);
    expect(env.calls).toEqual([]);
  });

  it("saves server and token under jf.server / jf.token, pings with the header, and never shows the token again", async () => {
    const env = makeEnv({ paired: false });
    await env.mount();
    setValue(env.q("input[name=server]"), "http://127.0.0.1:4900/");
    setValue(env.q("input[name=token]"), TOKEN);
    click(env.q("button[data-action=save]"));
    await vi.waitFor(() => expect(status(env)).toMatch(/connected/i));
    expect(env.local.data["jf.server"]).toBe("http://127.0.0.1:4900");
    expect(env.local.data["jf.token"]).toBe(TOKEN);
    expect(env.callsTo("/api/ext/ping")[0].headers.get("x-jf-pair-token")).toBe(TOKEN);
    expect(env.root.innerHTML.includes(TOKEN)).toBe(false);
    expect(env.root.textContent.includes(TOKEN)).toBe(false);
    expect([...env.root.querySelectorAll("input")].some((input) => input.value === TOKEN)).toBe(false);
  });

  it("rejects an empty token", async () => {
    const env = makeEnv({ paired: false });
    await env.mount();
    click(env.q("button[data-action=save]"));
    await vi.waitFor(() => expect(env.q("[data-role=connection-error]").textContent).toMatch(/token/i));
    expect(env.local.writes).toEqual([]);
  });

  it("403 shows 'token rejected: re-pair' and offers the pairing form again", async () => {
    const env = makeEnv({ ping: () => new Response("forbidden", { status: 403 }) });
    await env.mount();
    expect(status(env)).toMatch(/token rejected: re-pair/i);
    expect(env.q("input[name=token]")).not.toBeNull();
    expect(env.q("input[name=token]").value).toBe("");
    expect(env.callsTo("/api/ext/jobs")).toEqual([]);
  });

  it("a network error says jf local is not running and how to start it", async () => {
    const env = makeEnv({ ping: () => { throw new TypeError("Failed to fetch"); } });
    await env.mount();
    expect(status(env)).toContain("jf local is not running: start it with `uv run jf local`");
    expect(env.q("button[data-action=test]")).not.toBeNull();
  });

  it("'Test connection' pings again with the stored settings", async () => {
    let up = false;
    const env = makeEnv({ ping: () => { if (!up) throw new TypeError("down"); return json({ ok: true, version: 1 }); } });
    await env.mount();
    up = true;
    click(env.q("button[data-action=test]"));
    await vi.waitFor(() => expect(status(env)).toMatch(/connected/i));
  });

  it.each(["https://evil.example.test:1", "http://localhost:4827"])("a stored server that is not http://127.0.0.1:<port> (%s) is ignored (treated as unpaired)", async (stored) => {
    const env = makeEnv({ local: { "jf.server": stored } });
    await env.mount();
    expect(status(env)).toMatch(/not paired/i);
    expect(env.calls).toEqual([]);
  });

  it("when connected, the pairing form is tucked in a collapsed details element", async () => {
    const env = makeEnv();
    await env.mount();
    const details = env.q("details[data-role=connection]");
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
  });
});

describe("pairing from the /pair page", () => {
  const NEW_SERVER = "http://127.0.0.1:4900";
  const NEW_TOKEN = "fresh-pair-token-fresh-pair-token-1111";
  const TTL = 10 * 60_000;
  const pending = (env, over = {}) => ({ base: NEW_SERVER, token: NEW_TOKEN, at: env.clock.now, ...over });
  const prompt = (env) => env.q("[data-role=pair-prompt]");
  const PRESS_GUARD_MS = 1000; // a press this soon after the prompt's request changed is ignored
  const accept = (env) => { env.clock.now += PRESS_GUARD_MS; click(env.q("button[data-action=pair-accept]")); };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const noTokenInPanel = (env) => {
    expect(env.root.innerHTML.includes(NEW_TOKEN)).toBe(false);
    expect(env.root.textContent.includes(NEW_TOKEN)).toBe(false);
    expect([...env.root.querySelectorAll("input")].some((input) => input.value === NEW_TOKEN)).toBe(false);
  };

  it("asks 'Pair with 127.0.0.1:<port>?' with Pair and Not now, and shows no token", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    expect(prompt(env).textContent).toContain("Pair with 127.0.0.1:4900?");
    expect(env.q("button[data-action=pair-accept]").textContent).toBe("Pair");
    expect(env.q("button[data-action=pair-decline]").textContent).toBe("Not now");
    expect(env.calls).toEqual([]); // asking pings nothing
    expect(env.local.writes).toEqual([]);
    noTokenInPanel(env);
  });

  it("the panel asks and saves only after a successful ping", async () => {
    const seen = [];
    const env = makeEnv({ paired: false, ping: () => { seen.push({ writesBeforePing: env.local.writes.length }); return json({ ok: true, version: 1 }); } });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    accept(env);
    await vi.waitFor(() => expect(status(env)).toMatch(/connected/i));
    expect(seen[0]).toEqual({ writesBeforePing: 0 }); // the ping came first
    expect(env.callsTo("/api/ext/ping")[0].headers.get("x-jf-pair-token")).toBe(NEW_TOKEN);
    expect(env.local.data["jf.server"]).toBe(NEW_SERVER);
    expect(env.local.data["jf.token"]).toBe(NEW_TOKEN);
    expect(env.session.data["jf.pendingPair"]).toBeUndefined();
    expect(prompt(env)).toBeNull();
    noTokenInPanel(env);
  });

  it("a failed ping saves nothing, clears the pending pair and says so", async () => {
    let reject = false;
    const env = makeEnv({ ping: () => (reject ? new Response("forbidden", { status: 403 }) : json({ ok: true, version: 1 })) });
    await env.mount(); // already paired with TOKEN: that pairing must stay as it is
    const before = structuredClone(env.local.data);
    reject = true;
    await env.session.set({ "jf.pendingPair": pending(env) });
    await vi.waitFor(() => expect(prompt(env)).not.toBeNull());
    accept(env);
    await vi.waitFor(() => expect(env.q("[data-role=pair-error]").textContent).toBe("The manager at 127.0.0.1:4900 did not accept this token. Nothing was saved."));
    expect(env.local.data).toEqual(before);
    expect(env.local.writes).toEqual([]);
    expect(env.session.data["jf.pendingPair"]).toBeUndefined();
    expect(prompt(env)).toBeNull();
    noTokenInPanel(env);
  });

  it("a manager that does not answer (not running, network error) says 'did not answer', and saves nothing", async () => {
    const env = makeEnv({ paired: false, ping: () => { throw new TypeError("Failed to fetch"); } });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    accept(env);
    await vi.waitFor(() => expect(env.q("[data-role=pair-error]").textContent).toBe("The manager at 127.0.0.1:4900 did not answer. Nothing was saved."));
    expect(env.local.writes).toEqual([]);
  });

  it.each([[403], [500]])("a manager that answers %i keeps the 'did not accept this token' text", async (status) => {
    const env = makeEnv({ paired: false, ping: () => new Response("no", { status }) });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    accept(env);
    await vi.waitFor(() => expect(env.q("[data-role=pair-error]").textContent).toBe("The manager at 127.0.0.1:4900 did not accept this token. Nothing was saved."));
    expect(env.local.writes).toEqual([]);
  });

  it("the prompt says where the request came from, and names a different server than the one already paired", async () => {
    const env = makeEnv(); // paired with http://127.0.0.1:4827
    await env.mount();
    await env.session.set({ "jf.pendingPair": pending(env) });
    await vi.waitFor(() => expect(prompt(env)).not.toBeNull());
    expect(prompt(env).textContent).toContain("A page at 127.0.0.1:4900/pair sent this.");
    expect(prompt(env).textContent).toContain("This is a different server than the one you are paired with (127.0.0.1:4827).");
  });

  it("no 'different server' line when unpaired, or when the request is for the server already paired", async () => {
    const unpaired = makeEnv({ paired: false });
    await unpaired.session.set({ "jf.pendingPair": pending(unpaired) });
    await unpaired.mount();
    expect(prompt(unpaired).textContent).toContain("A page at 127.0.0.1:4900/pair sent this.");
    expect(prompt(unpaired).textContent).not.toContain("different server");
    const same = makeEnv();
    await same.session.set({ "jf.pendingPair": pending(same, { base: "http://127.0.0.1:4827" }) });
    await same.mount();
    expect(prompt(same).textContent).toContain("A page at 127.0.0.1:4827/pair sent this.");
    expect(prompt(same).textContent).not.toContain("different server");
  });

  it("shows port 80 as 80 (the URL parser drops a default port), in the prompt and in the paired-server line", async () => {
    const env = makeEnv({ local: { "jf.server": "http://127.0.0.1:80", "jf.token": TOKEN } });
    await env.session.set({ "jf.pendingPair": pending(env, { base: "http://127.0.0.1:80" }) });
    await env.mount();
    expect(prompt(env).textContent).toContain("Pair with 127.0.0.1:80?");
    expect(prompt(env).textContent).toContain("A page at 127.0.0.1:80/pair sent this.");
    const other = makeEnv({ local: { "jf.server": "http://127.0.0.1:80", "jf.token": TOKEN } });
    await other.session.set({ "jf.pendingPair": pending(other) });
    await other.mount();
    expect(prompt(other).textContent).toContain("(127.0.0.1:80)");
  });

  it("Not now drops the pending pair without a request or a save", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    click(env.q("button[data-action=pair-decline]"));
    await vi.waitFor(() => expect(prompt(env)).toBeNull());
    expect(env.session.data["jf.pendingPair"]).toBeUndefined();
    expect(env.calls).toEqual([]);
    expect(env.local.writes).toEqual([]);
  });

  it("a pair message that arrives while the panel is open shows the prompt, and the last one wins", async () => {
    const env = makeEnv({ paired: false });
    await env.mount();
    expect(prompt(env)).toBeNull();
    await env.session.set({ "jf.pendingPair": pending(env) });
    await vi.waitFor(() => expect(prompt(env).textContent).toContain("127.0.0.1:4900"));
    await env.session.set({ "jf.pendingPair": pending(env, { base: "http://127.0.0.1:4950" }) });
    await vi.waitFor(() => expect(prompt(env).textContent).toContain("127.0.0.1:4950"));
    expect(prompt(env).textContent).not.toContain("4900");
  });

  it("asks while already paired, and Pair replaces the old pairing only after the ping", async () => {
    const env = makeEnv();
    await env.mount();
    await env.session.set({ "jf.pendingPair": pending(env) });
    await vi.waitFor(() => expect(prompt(env)).not.toBeNull());
    expect(env.local.data["jf.token"]).toBe(TOKEN);
    accept(env);
    await vi.waitFor(() => expect(env.local.data["jf.token"]).toBe(NEW_TOKEN));
    expect(env.local.data["jf.server"]).toBe(NEW_SERVER);
  });

  it("an expired pending pair is not offered, and its token is removed", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env, { at: env.clock.now - TTL - 1 }) });
    await env.mount();
    expect(prompt(env)).toBeNull();
    expect(env.session.data["jf.pendingPair"]).toBeUndefined();
  });

  it("Pair binds to the entry the prompt showed: a different entry swapped in before the click is not paired, and stays pending", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    expect(prompt(env).textContent).toContain("127.0.0.1:4900");
    const newer = { base: "http://127.0.0.1:4950", token: "swapped-token-swapped-token-2222", at: env.clock.now + 1 };
    env.session.data["jf.pendingPair"] = newer; // arrives between the render and the click
    accept(env);
    await vi.waitFor(() => expect(prompt(env).textContent).toContain("127.0.0.1:4950"));
    expect(env.calls).toEqual([]); // nothing was sent to either manager
    expect(env.local.writes).toEqual([]);
    expect(env.session.data["jf.pendingPair"]).toEqual(newer); // the new request is still waiting for its own answer
    expect(env.root.innerHTML.includes(newer.token)).toBe(false);
  });

  it("the same server asked again with a different token (a later 'at') is a different entry too", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    env.session.data["jf.pendingPair"] = pending(env, { token: "other-token-other-token-other-3333", at: env.clock.now + 5 });
    accept(env);
    await settle();
    expect(env.session.data["jf.pendingPair"].token).toBe("other-token-other-token-other-3333");
    expect(prompt(env)).not.toBeNull();
    expect(env.calls).toEqual([]);
    expect(env.local.writes).toEqual([]);
  });

  it("the token was accepted but the save failed: says so and keeps nothing pending", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    env.local.set = async () => { throw new Error("storage quota"); };
    accept(env);
    await vi.waitFor(() => expect(env.q("[data-role=pair-error]").textContent).toBe("The token was accepted but could not be saved. Press Pair the extension on the manager page again."));
    expect(env.callsTo("/api/ext/ping")).toHaveLength(1);
    expect(env.session.data["jf.pendingPair"]).toBeUndefined();
    expect(prompt(env)).toBeNull();
    noTokenInPanel(env);
  });

  it("a third request landing between the peek and the take is not paired either: compare-and-take refuses it, and the prompt moves to it", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    const third = { base: "http://127.0.0.1:4977", token: "third-token-third-token-third-token-4444", at: env.clock.now + 2 };
    const realGet = env.session.get.bind(env.session);
    let armed = true;
    env.session.get = async (key) => {
      const result = await realGet(key);
      if (armed && key === "jf.pendingPair") { armed = false; env.session.data["jf.pendingPair"] = third; } // right after the panel's peek read
      return result;
    };
    accept(env);
    await vi.waitFor(() => expect(prompt(env).textContent).toContain("127.0.0.1:4977"));
    expect(env.calls).toEqual([]);
    expect(env.local.writes).toEqual([]);
    expect(env.session.data["jf.pendingPair"]).toEqual(third); // never removed
    expect(env.q("[data-role=pair-error]")).toBeNull();
  });

  it("Pair first: a Not now press while it runs does nothing", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const env = makeEnv({ paired: false, ping: async () => { await gate; return json({ ok: true, version: 1 }); } });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    const decline = env.q("button[data-action=pair-decline]");
    accept(env);
    await vi.waitFor(() => expect(env.callsTo("/api/ext/ping")).toHaveLength(1)); // Pair is in flight
    click(decline);
    await settle();
    expect(env.callsTo("/api/ext/ping")).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(status(env)).toMatch(/connected/i));
    expect(env.local.data["jf.token"]).toBe(NEW_TOKEN); // Pair finished as if Not now had never been pressed
    expect(env.callsTo("/api/ext/ping")).toHaveLength(2); // the pairing ping, then the panel's own load ping with the saved settings
  });

  it("Not now first: a Pair press while it runs does nothing (no 'expired' line, no request, no save)", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    const acceptButton = env.q("button[data-action=pair-accept]");
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const realRemove = env.session.remove.bind(env.session);
    let removing = false;
    env.session.remove = async (key) => { removing = true; await gate; return realRemove(key); };
    click(env.q("button[data-action=pair-decline]"));
    await vi.waitFor(() => expect(removing).toBe(true)); // Not now is in flight
    env.clock.now += PRESS_GUARD_MS;
    click(acceptButton);
    release();
    await settle();
    expect(env.q("[data-role=pair-error]")).toBeNull();
    expect(env.calls).toEqual([]);
    expect(env.local.writes).toEqual([]);
    expect(env.session.data["jf.pendingPair"]).toBeUndefined();
  });

  it("ignores a Pair press within 1000 ms of the prompt's request changing, then accepts", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    env.clock.now += 5000;
    const replacement = pending(env, { base: "http://127.0.0.1:4950", token: "late-token-late-token-late-token-5555", at: env.clock.now });
    await env.session.set({ "jf.pendingPair": replacement });
    await vi.waitFor(() => expect(prompt(env).textContent).toContain("127.0.0.1:4950"));
    env.clock.now += 999;
    click(env.q("button[data-action=pair-accept]")); // a click aimed at the old prompt lands on the new one
    await settle();
    expect(env.calls).toEqual([]);
    expect(env.session.data["jf.pendingPair"]).toEqual(replacement);
    env.clock.now += 1; // 1000 ms since the prompt changed
    click(env.q("button[data-action=pair-accept]"));
    await vi.waitFor(() => expect(env.local.data["jf.token"]).toBe(replacement.token));
    expect(env.local.data["jf.server"]).toBe("http://127.0.0.1:4950");
  });

  describe("expiry while the prompt is open", () => {
    const timers = [];
    beforeEach(() => { timers.length = 0; });
    const scheduleTimeout = (fn, ms) => {
      const timer = { fn, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    };
    const live = () => timers.filter((t) => !t.cancelled);

    it("a timer redraws at the expiry, and the expired prompt and its token go", async () => {
      timers.length = 0;
      const env = makeEnv({ paired: false, deps: { scheduleTimeout } });
      await env.session.set({ "jf.pendingPair": pending(env) });
      await env.mount();
      expect(prompt(env)).not.toBeNull();
      expect(live()).toHaveLength(1);
      expect(live()[0].ms).toBe(TTL + 1);
      env.clock.now += TTL + 1;
      await live()[0].fn();
      await vi.waitFor(() => expect(prompt(env)).toBeNull());
      expect(env.session.data["jf.pendingPair"]).toBeUndefined();
      expect(env.q("[data-role=pair-error]")).toBeNull(); // nothing was pressed: no error, the prompt just goes
    });

    it("a replacement request cancels the old timer and schedules its own; Not now cancels it", async () => {
      timers.length = 0;
      const env = makeEnv({ paired: false, deps: { scheduleTimeout } });
      await env.mount();
      expect(live()).toHaveLength(0);
      await env.session.set({ "jf.pendingPair": pending(env) });
      await vi.waitFor(() => expect(live()).toHaveLength(1));
      env.clock.now += 1000;
      await env.session.set({ "jf.pendingPair": pending(env, { base: "http://127.0.0.1:4950", at: env.clock.now }) });
      await vi.waitFor(() => expect(timers.length).toBe(2));
      expect(timers[0].cancelled).toBe(true);
      expect(live()).toHaveLength(1);
      click(env.q("button[data-action=pair-decline]"));
      await vi.waitFor(() => expect(live()).toHaveLength(0));
    });
  });

  it("a pair that expires while the prompt is open says so and saves nothing", async () => {
    const env = makeEnv({ paired: false });
    await env.session.set({ "jf.pendingPair": pending(env) });
    await env.mount();
    env.clock.now += TTL + 1;
    accept(env);
    await vi.waitFor(() => expect(env.q("[data-role=pair-error]").textContent).toMatch(/expired/i));
    expect(env.calls).toEqual([]);
    expect(env.local.writes).toEqual([]);
  });
});
