import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { csrfToken, uiCookieName } from "./auth";
import { handleCandidateDecide, handleIgnoreUndo } from "./candidates-route";
import { resetDataCache } from "./data";
import { setJfRunner, type JfResult } from "./jf";
import { handleRun } from "./run-route";
import { cancelRun, resetRunnerForTests, setRunnerTestHooks } from "./runner";
import { JOB, localData, resultJson, rig, type Rig } from "./runner-test-support";
import { PAIR_TOKEN, PORT, UI_TOKEN } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;
const RUN = "2026-10-26-find-0a1b2c3d";
const ok = (stdout = "", stderr = ""): JfResult => ({ code: 0, stdout, stderr });

describe("candidate routes", () => {
  let r: Rig;
  let cfg: Rig["cfg"];
  let calls: { args: readonly string[]; via?: string }[];
  let write: () => JfResult;

  beforeEach(() => {
    r = rig();
    cfg = r.cfg;
    Object.assign(process.env, { JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root });
    resetRunnerForTests();
    resetDataCache();
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
    calls = [];
    write = () => ok("2026-10-26-zeta-labs-vp-engineering\n");
    setJfRunner(async (args, opts) => {
      calls.push({ args, via: opts?.via });
      if (args[0] === "local-data") return ok(localData());
      if (args[0] === "validate") return ok("0 problem(s)\n");
      if (args[0] === "index") return ok();
      return write();
    });
  });
  afterEach(() => {
    cancelRun();
    setJfRunner(null);
    resetRunnerForTests();
    resetDataCache();
  });

  const creds = (): Record<string, string> => ({
    host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg),
  });
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${BASE}${url}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { ...creds(), ...headers } });
  const decide = (body: unknown, headers: Record<string, string> = {}) => handleCandidateDecide(post("/api/candidates/decide", body, headers), cfg);
  const undo = (body: unknown, headers: Record<string, string> = {}) => handleIgnoreUndo(post("/api/ignore/undo", body, headers), cfg);
  const writes = () => calls.filter((c) => c.args[0] === "candidates" || c.args[0] === "ignore");

  describe("decide route", () => {
    it("runs the exact jf argv for accept, ignore posting and ignore company, then validates and indexes", async () => {
      expect((await decide({ run: RUN, item: "c3", decision: "accept" })).status).toBe(200);
      expect(writes()[0].args).toEqual(["candidates", "accept", RUN, "c3"]);
      expect(calls.map((c) => c.args[0]).filter((a) => a !== "local-data")).toEqual(["candidates", "validate", "index"]);
      await decide({ run: RUN, item: "c3", decision: "ignore-posting" });
      expect(writes()[1].args).toEqual(["candidates", "ignore", RUN, "c3", "--scope=posting"]);
      await decide({ run: RUN, item: "c12", decision: "ignore-company", reason: "-too junior; seen it" });
      expect(writes()[2].args).toEqual(["candidates", "ignore", RUN, "c12", "--scope=company", "--reason=-too junior; seen it"]);
      expect(writes().every((c) => c.via === "manager")).toBe(true);
    });

    it("leaves a blank reason out of the command", async () => {
      await decide({ run: RUN, item: "c1", decision: "ignore-posting", reason: "   " });
      expect(writes()[0].args).toEqual(["candidates", "ignore", RUN, "c1", "--scope=posting"]);
    });

    it("validates run, item, decision and reason before jf is asked", async () => {
      const bad: unknown[] = [
        {}, { run: RUN, item: "c1" }, { run: RUN, decision: "accept" }, { item: "c1", decision: "accept" },
        { run: "../x", item: "c1", decision: "accept" }, { run: "2026-10-26-find-0A1B2C3D", item: "c1", decision: "accept" }, { run: `${RUN}x`, item: "c1", decision: "accept" },
        { run: RUN, item: "c", decision: "accept" }, { run: RUN, item: "c12345", decision: "accept" }, { run: RUN, item: "x1", decision: "accept" }, { run: RUN, item: "c1 ", decision: "accept" }, { run: RUN, item: 1, decision: "accept" },
        { run: RUN, item: "c1", decision: "delete" }, { run: RUN, item: "c1", decision: "ignore" }, { run: RUN, item: "c1", decision: "" },
        { run: RUN, item: "c1", decision: "accept", reason: "no reason goes with an add" },
        { run: RUN, item: "c1", decision: "ignore-posting", reason: "two\nlines" }, { run: RUN, item: "c1", decision: "ignore-posting", reason: "x".repeat(301) },
        { run: RUN, item: "c1", decision: "ignore-posting", reason: 5 }, { run: RUN, item: "c1", decision: "ignore-posting", extra: true },
        "{not json", [], null,
      ];
      for (const body of bad) {
        const res = await decide(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
      expect(calls).toEqual([]);
    });

    it("accepts a reason of exactly 300 characters", async () => {
      expect((await decide({ run: RUN, item: "c1", decision: "ignore-posting", reason: "x".repeat(300) })).status).toBe(200);
    });

    it("refuses without the cookie, the csrf header or a local origin, and runs no jf", async () => {
      const body = { run: RUN, item: "c1", decision: "accept" };
      for (const headers of [{ "x-jf-csrf": "wrong" }, { origin: "http://evil.example" }, { host: "evil.example" }] as Record<string, string>[]) {
        expect((await decide(body, headers)).status).toBe(403);
      }
      const noCookie = creds();
      delete noCookie.cookie;
      expect((await handleCandidateDecide(new Request(`${BASE}/api/candidates/decide`, { method: "POST", body: JSON.stringify(body), headers: noCookie }), cfg)).status).toBe(403);
      const pair = new Request(`${BASE}/api/candidates/decide`, {
        method: "POST", body: JSON.stringify(body),
        headers: { host: `127.0.0.1:${PORT}`, origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop", "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json" },
      });
      expect((await handleCandidateDecide(pair, cfg)).status).toBe(403);
      expect(calls).toEqual([]);
    });

    it("answers 409 while a Claude run is active, and runs no candidates command", async () => {
      r.configure({ stdout: resultJson(), sleepMs: 5000 });
      expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), cfg)).status).toBe(202);
      calls.length = 0;
      const res = await decide({ run: RUN, item: "c1", decision: "accept" });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toBe(`Claude is working on ${JOB}; wait or cancel.`);
      expect((await undo({ id: "i1" })).status).toBe(409);
      expect(writes()).toEqual([]);
    });

    it("shows jf's refusal text as it is, never the candidate's own text", async () => {
      write = () => ({ code: 2, stdout: "", stderr: "error: title holds text the exports refuse; ignore this candidate instead\n" });
      const res = await decide({ run: RUN, item: "c1", decision: "accept" });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { ok: boolean; lines: string[]; validate: number };
      expect(body).toMatchObject({ ok: false, validate: -1 });
      expect(body.lines.join(" ")).toContain("title holds text the exports refuse; ignore this candidate instead");
      expect(calls.some((c) => c.args[0] === "validate")).toBe(false);
    });

    it("masks long numbers in a jf failure and answers 502 with fixed text when jf cannot run", async () => {
      write = () => ({ code: 2, stdout: "", stderr: "error: something 123456789 failed\n" });
      const masked = await decide({ run: RUN, item: "c1", decision: "accept" });
      expect(JSON.stringify(await masked.json())).not.toContain("123456789");
      setJfRunner(async () => {
        throw new Error("could not run Zeta Labs 250000");
      });
      const res = await decide({ run: RUN, item: "c1", decision: "accept" });
      expect(res.status).toBe(502);
      expect(await res.text()).not.toContain("250000");
    });

    it("drops the cached listing after a write so the next page sees the decision", async () => {
      await decide({ run: RUN, item: "c1", decision: "accept" });
      calls.length = 0;
      await decide({ run: RUN, item: "c2", decision: "accept" });
      expect(calls.some((c) => c.args[0] === "validate")).toBe(true);
    });

    it("exposes POST only", async () => {
      const route = await import("../app/api/candidates/decide/route");
      expect(typeof route.POST).toBe("function");
      expect((route as Record<string, unknown>).GET).toBeUndefined();
    });

    it("the route file answers a bare 403 when the server is not configured", async () => {
      const route = await import("../app/api/candidates/decide/route");
      const saved = process.env.JF_LOCAL_UI_TOKEN;
      delete process.env.JF_LOCAL_UI_TOKEN;
      try {
        const res = await route.POST(post("/api/candidates/decide", { run: RUN, item: "c1", decision: "accept" }));
        expect(res.status).toBe(403);
      } finally {
        process.env.JF_LOCAL_UI_TOKEN = saved;
      }
      expect(calls).toEqual([]);
    });
  });

  describe("undo route", () => {
    it("needs an id of the i<n> shape and runs jf ignore undo with it", async () => {
      for (const id of ["i1", "i999999"]) {
        expect((await undo({ id })).status).toBe(200);
      }
      expect(writes().map((c) => c.args)).toEqual([["ignore", "undo", "i1"], ["ignore", "undo", "i999999"]]);
      const before = writes().length;
      for (const body of [{}, { id: "" }, { id: "i" }, { id: "I1" }, { id: "i1234567" }, { id: "1" }, { id: "i1 " }, { id: "-i1" }, { id: "i1\n" }, { id: 1 }, { id: "i1", extra: true }, "{no", [], null]) {
        expect((await undo(body)).status, JSON.stringify(body)).toBe(400);
      }
      expect(writes()).toHaveLength(before);
    });

    it("is gated like every other tracker write: csrf, local origin, jf failure text masked", async () => {
      expect((await undo({ id: "i1" }, { "x-jf-csrf": "wrong" })).status).toBe(403);
      expect((await undo({ id: "i1" }, { origin: "http://evil.example" })).status).toBe(403);
      expect(calls).toEqual([]);
      write = () => ({ code: 2, stdout: "", stderr: "error: no ignore entry 'i7'\n" });
      const res = await undo({ id: "i7" });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { lines: string[] }).lines.join(" ")).toContain("no ignore entry");
    });

    it("exposes POST only", async () => {
      const route = await import("../app/api/ignore/undo/route");
      expect(typeof route.POST).toBe("function");
      expect((route as Record<string, unknown>).GET).toBeUndefined();
    });
  });
});
