import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleBankAction, handleBankValue } from "./bank-route";
import { csrfToken, uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { setJfRunner, type JfResult } from "./jf";
import { PAIR_TOKEN, PORT, UI_TOKEN, testConfig } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;
// Synthetic values only: the real bank is never read by a test.
const VALUE = "Grace Synthetic";
const COMP_FIGURE = "7391846";
const COMP_REFUSAL = "The compensation answer is never shown here. It lives in <config>/jf-local/private-answers.yaml (jf bank privatize-comp moves it there).";
const BANK = [
  { key: "full-name", question: "Full name", labels: ["full name"], policy: "fill", comp: false, has_value: true },
  { key: "gender", question: "Gender", labels: ["gender"], policy: "never-fill", comp: false, has_value: true },
  { key: "street", question: "Street", labels: ["street"], policy: "always-ask", comp: false, has_value: false },
  { key: "salary-number", question: "Salary", labels: ["salary"], policy: "fill", comp: true, has_value: true },
];
const ok = (stdout = "", stderr = ""): JfResult => ({ code: 0, stdout, stderr });
const entryJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ key: "full-name", question: "Full name", labels: ["full name"], value: VALUE, policy: "fill", comp: false, note: "kept private", effective_from: "2026-10-19", ...over });
const listing = (bank: unknown[] = BANK) =>
  JSON.stringify({ generated_at: "2026-10-26T00:00:00Z", enums: { statuses: [], channels: [], apply_methods: [] }, jobs: [], contacts: [], bank, candidates: [], ignored: [] });

describe("bank routes", () => {
  let cfg: ReturnType<typeof testConfig>;
  let calls: { args: readonly string[]; via?: string }[];
  let bankShow: () => JfResult;
  let writeResult: JfResult;

  beforeEach(() => {
    cfg = testConfig({ root: mkdtempSync(path.join(tmpdir(), "jf-bank-route-")) });
    Object.assign(process.env, { JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root });
    resetDataCache();
    calls = [];
    bankShow = () => ok(entryJson());
    writeResult = ok("set full-name (value); re-rendered profile/application-answers.md\n");
    setJfRunner(async (args, opts) => {
      calls.push({ args, via: opts?.via });
      if (args[0] === "local-data") return ok(listing());
      if (args[0] === "bank" && args[1] === "show") return bankShow();
      if (args[0] === "bank") return writeResult;
      if (args[0] === "validate") return ok("0 problem(s)\n");
      return ok();
    });
  });
  afterEach(() => {
    setJfRunner(null);
    resetDataCache();
  });

  const creds = (): Record<string, string> => ({
    host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json",
    cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg),
  });
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${BASE}${url}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { ...creds(), ...headers } });
  const value = (body: unknown, headers: Record<string, string> = {}) => handleBankValue(post("/api/bank/value", body, headers), cfg);
  const action = (body: unknown, headers: Record<string, string> = {}) => handleBankAction(post("/api/bank/action", body, headers), cfg);
  const bankCalls = () => calls.filter((c) => c.args[0] === "bank");
  const everything = async (res: Response) => `${await res.clone().text()}${JSON.stringify([...res.headers])}`;

  describe("value route", () => {
    it("refuses without the cookie, the csrf header or a local origin, and runs no jf", async () => {
      const without = (drop: string) => {
        const headers = creds();
        delete headers[drop];
        return new Request(`${BASE}/api/bank/value`, { method: "POST", body: JSON.stringify({ key: "full-name" }), headers });
      };
      for (const req of [
        without("cookie"), without("x-jf-csrf"), without("origin"),
        post("/api/bank/value", { key: "full-name" }, { origin: "http://evil.example" }),
        post("/api/bank/value", { key: "full-name" }, { host: "evil.example" }),
        post("/api/bank/value", { key: "full-name" }, { "x-jf-csrf": "wrong" }),
      ]) {
        const res = await handleBankValue(req, cfg);
        expect(res.status).toBe(403);
        expect(await everything(res)).not.toContain(VALUE);
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
      expect(calls).toEqual([]);
    });

    it("answers 403 for the comp key and never runs jf bank show", async () => {
      const res = await value({ key: "salary-number" });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ ok: false, error: COMP_REFUSAL });
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(bankCalls()).toEqual([]);
    });

    it("answers 403 and drops the value when jf's own entry says comp, whatever the cached listing said", async () => {
      bankShow = () => ok(entryJson({ key: "full-name", comp: true, value: COMP_FIGURE }));
      const res = await value({ key: "full-name" });
      expect(res.status).toBe(403);
      expect(await everything(res)).not.toContain(COMP_FIGURE);
    });

    it("returns key and value only, with no-store, whatever else the entry holds", async () => {
      const res = await value({ key: "full-name" });
      expect(res.status).toBe(200);
      const seen = await everything(res);
      const body = await res.json();
      expect(body).toEqual({ ok: true, key: "full-name", value: VALUE });
      expect(Object.keys(body)).toHaveLength(3);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(bankCalls().map((c) => c.args)).toEqual([["bank", "show", "--key=full-name", "--value-only"]]);
      expect(seen).not.toContain("kept private");
    });

    it("shows withheld-policy answers too (always-ask and never-fill), and a null value as null", async () => {
      bankShow = () => ok(entryJson({ key: "gender", policy: "never-fill", value: "Withheld Synthetic" }));
      expect(await (await value({ key: "gender" })).json()).toEqual({ ok: true, key: "gender", value: "Withheld Synthetic" });
      bankShow = () => ok(entryJson({ key: "street", policy: "always-ask", value: null }));
      expect(await (await value({ key: "street" })).json()).toEqual({ ok: true, key: "street", value: null });
    });

    it("turns a number value into text and refuses any other shape without echoing it", async () => {
      bankShow = () => ok(entryJson({ value: 42 }));
      expect(await (await value({ key: "full-name" })).json()).toEqual({ ok: true, key: "full-name", value: "42" });
      bankShow = () => ok(entryJson({ value: { secret: VALUE } }));
      const res = await value({ key: "full-name" });
      expect(res.status).toBe(502);
      expect(await everything(res)).not.toContain(VALUE);
    });

    it("rejects a malformed request with 400 and runs no jf", async () => {
      const bad: unknown[] = [{}, { key: 5 }, { key: "" }, { key: "Full-Name" }, { key: "a_b" }, { key: "../x" }, { key: "a".repeat(81) }, { key: "full-name", extra: 1 }, [], "nope", "{bad json"];
      for (const body of bad) {
        const res = await value(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
      expect(calls).toEqual([]);
    });

    it("answers 404 for a key the bank does not list, before jf bank show", async () => {
      const res = await value({ key: "no-such-key" });
      expect(res.status).toBe(404);
      expect(bankCalls()).toEqual([]);
    });

    it("never echoes a value in an error: jf failures, garbage output and a key mismatch all answer fixed text", async () => {
      const results: JfResult[] = [
        { code: 2, stdout: "", stderr: `error: ${VALUE}` },
        { code: 1, stdout: VALUE, stderr: VALUE },
        ok(`not json ${VALUE}`),
        ok(entryJson({ key: "someone-else" })),
        ok(JSON.stringify([{ value: VALUE }])),
      ];
      for (const result of results) {
        bankShow = () => result;
        const res = await value({ key: "full-name" });
        expect([404, 502]).toContain(res.status);
        expect(await everything(res)).not.toContain(VALUE);
      }
    });

    it("answers 502 with fixed text when jf cannot run", async () => {
      setJfRunner(async () => {
        throw new Error(`could not run ${VALUE}`);
      });
      const res = await value({ key: "full-name" });
      expect(res.status).toBe(502);
      expect(await everything(res)).not.toContain(VALUE);
    });

    it("answers 403 when jf prints a non-comp entry as comp (the figure was planted in it) and the cached listing says it is not", async () => {
      bankShow = () => ok(JSON.stringify({ key: "full-name", comp: true, value: null }));
      const res = await value({ key: "full-name" });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ ok: false, error: COMP_REFUSAL });
    });

    it("accepts the minimal jf output (key, comp, value) and nothing more", async () => {
      bankShow = () => ok(JSON.stringify({ key: "full-name", comp: false, value: VALUE }));
      expect(await (await value({ key: "full-name" })).json()).toEqual({ ok: true, key: "full-name", value: VALUE });
    });

    it("exposes POST only: a value is never one GET away", async () => {
      const route = await import("../app/api/bank/value/route");
      expect(typeof route.POST).toBe("function");
      expect((route as Record<string, unknown>).GET).toBeUndefined();
    });
  });

  describe("both routes: who may call", () => {
    const routes = [
      ["value", "/api/bank/value", { key: "full-name" }, handleBankValue],
      ["action", "/api/bank/action", { action: "remove", key: "street" }, handleBankAction],
    ] as const;

    it.each(routes)("%s: the extension's pair token with a chrome-extension origin is refused and runs no jf", async (_name, url, body, handler) => {
      const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
      const req = new Request(`${BASE}${url}`, {
        method: "POST", body: JSON.stringify(body),
        headers: { host: `127.0.0.1:${PORT}`, origin, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json" },
      });
      const res = await handler(req, cfg);
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(calls).toEqual([]);
    });

    it.each(routes)("%s: the pair token beside the UI cookie and csrf header changes nothing, and alone with a local origin is refused", async (_name, url, body, handler) => {
      const alone = new Request(`${BASE}${url}`, {
        method: "POST", body: JSON.stringify(body),
        headers: { host: `127.0.0.1:${PORT}`, origin: BASE, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json" },
      });
      expect((await handler(alone, cfg)).status).toBe(403);
      expect(calls).toEqual([]);
    });

    it.each(routes)("%s: the x-jf-ui-token header (scripts) is accepted with a local origin, and refused with a wrong token or origin", async (_name, url, body, handler) => {
      const withHeader = (token: string, origin: string) =>
        new Request(`${BASE}${url}`, { method: "POST", body: JSON.stringify(body), headers: { host: `127.0.0.1:${PORT}`, origin, "x-jf-ui-token": token, "content-type": "application/json" } });
      expect((await handler(withHeader(UI_TOKEN, BASE), cfg)).status).toBe(200);
      expect((await handler(withHeader("wrong-token", BASE), cfg)).status).toBe(403);
      expect((await handler(withHeader(UI_TOKEN, "http://evil.example"), cfg)).status).toBe(403);
    });

    it.each([["value", "../app/api/bank/value/route"], ["action", "../app/api/bank/action/route"]])("%s route file: an unconfigured server answers a bare 403 that is no-store", async (_name, file) => {
      const route = await import(file);
      const saved = process.env.JF_LOCAL_UI_TOKEN;
      delete process.env.JF_LOCAL_UI_TOKEN;
      try {
        const res = await route.POST(post("/api/bank/value", { key: "full-name" }));
        expect(res.status).toBe(403);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(await res.text()).toBe("forbidden");
      } finally {
        process.env.JF_LOCAL_UI_TOKEN = saved;
      }
      expect(calls).toEqual([]);
    });
  });

  describe("action route", () => {
    const set = { action: "set", key: "full-name", value: "Ada Lovelace" };
    const add = { action: "add", key: "pronouns", question: "Pronouns", policy: "fill", labelTexts: ["Pronouns"] };

    it("refuses without the csrf header or a local origin, and runs no jf", async () => {
      const attempts: Record<string, string>[] = [{ "x-jf-csrf": "wrong" }, { origin: "http://evil.example" }, { host: "evil.example" }];
      for (const headers of attempts) {
        expect((await action(set, headers)).status).toBe(403);
      }
      expect(calls).toEqual([]);
    });

    it("refuses set and remove on the comp key before jf", async () => {
      for (const body of [{ action: "set", key: "salary-number", value: "1" }, { action: "remove", key: "salary-number" }, { action: "set", key: "salary-number", policy: "fill" }]) {
        const res = await action(body);
        expect(res.status, JSON.stringify(body)).toBe(403);
        expect(((await res.json()) as { error: string }).error).toBe(COMP_REFUSAL);
      }
      expect(bankCalls()).toEqual([]);
    });

    it("maps set to jf bank set with --flag=value arguments and the key after --, then validates and does not index", async () => {
      const res = await action({ action: "set", key: "full-name", value: "-Ada", question: "Full name", policy: "never-fill", labelTexts: ["Full name", "Your name"] });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, lines: ["set full-name (value); re-rendered profile/application-answers.md", "0 problem(s)"], validate: 0 });
      const write = bankCalls()[0];
      expect(write.args).toEqual(["bank", "set", "--value=-Ada", "--question=Full name", "--policy=never-fill", "--label-text=Full name", "--label-text=Your name", "--", "full-name"]);
      expect(write.via).toBe("manager");
      expect(calls.map((c) => c.args[0]).filter((a) => a !== "local-data")).toEqual(["bank", "validate"]);
    });

    it("passes label texts as repeated --label-text and never a regex from the page", async () => {
      await action({ ...add, value: "they/them", labelTexts: ["Pronouns", "(a|b)+"] });
      const args = bankCalls()[0].args;
      expect(args).toEqual(["bank", "add", "--key=pronouns", "--question=Pronouns", "--policy=fill", "--value=they/them", "--label-text=Pronouns", "--label-text=(a|b)+"]);
      expect(args.some((a) => a === "--label" || a.startsWith("--label="))).toBe(false);
      for (const regexField of [{ label: "x" }, { labels: ["x"] }, { labelRegex: "x" }]) {
        expect((await action({ ...set, ...regexField })).status).toBe(400);
      }
      expect(bankCalls()).toHaveLength(1);
    });

    it("maps remove, and a set that clears the value with an empty string", async () => {
      await action({ action: "remove", key: "street" });
      expect(bankCalls()[0].args).toEqual(["bank", "remove", "--", "street"]);
      await action({ action: "set", key: "full-name", value: "" });
      expect(bankCalls()[1].args).toEqual(["bank", "set", "--value=", "--", "full-name"]);
    });

    it("rejects a malformed request with 400 and runs no jf bank command", async () => {
      const bad: unknown[] = [
        {}, { action: "nuke", key: "full-name" }, { ...set, key: "Full Name" }, { ...set, key: "a".repeat(81) }, { ...set, key: "" },
        { ...set, policy: "sometimes" }, { ...set, value: "two\nlines" }, { ...set, value: "tab\there" }, { ...set, value: "x".repeat(2001) }, { ...set, value: 5 },
        { ...set, question: "two\nlines" }, { ...set, question: "" },
        { ...set, labelTexts: [] }, { ...set, labelTexts: "Name" }, { ...set, labelTexts: Array.from({ length: 11 }, (_, i) => `l${i}`) },
        { ...set, labelTexts: ["x".repeat(201)] }, { ...set, labelTexts: [" "] }, { ...set, labelTexts: [5] }, { ...set, labelTexts: ["a\nb"] },
        { action: "set", key: "full-name" }, { ...set, extra: true },
        { ...add, question: undefined }, { ...add, policy: undefined }, { ...add, labelTexts: undefined }, { ...add, labelTexts: [] },
        { action: "remove", key: "street", value: "x" }, { action: "remove" },
        "{not json", [], null,
      ];
      for (const body of bad) {
        const res = await action(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
      expect(bankCalls()).toEqual([]);
    });

    it("accepts the limits: a 2000 character value and 10 labels of 200 characters", async () => {
      const labelTexts = Array.from({ length: 10 }, (_, i) => String(i).repeat(200));
      const res = await action({ ...set, value: "x".repeat(2000), labelTexts });
      expect(res.status).toBe(200);
    });

    it("answers 404 for set or remove on a key the bank does not list, before jf bank", async () => {
      expect((await action({ action: "set", key: "no-such-key", value: "x" })).status).toBe(404);
      expect((await action({ action: "remove", key: "no-such-key" })).status).toBe(404);
      expect(bankCalls()).toEqual([]);
    });

    it("answers 422 with masked jf lines when jf refuses, never the raw stderr, and does not validate", async () => {
      writeResult = { code: 2, stdout: "", stderr: `error: --label-text 1 holds a money amount; also 123456789 ${"x".repeat(40)}` };
      const res = await action({ ...set, labelTexts: ["pay $250,000"] });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { ok: boolean; lines: string[]; validate: number };
      expect(body).toMatchObject({ ok: false, validate: -1 });
      expect(body.lines.join(" ")).toContain("--label-text 1");
      expect(body.lines.join(" ")).not.toMatch(/123456789|x{20}/);
      expect(calls.some((c) => c.args[0] === "validate")).toBe(false);
    });

    it("answers 502 with fixed text when jf cannot run", async () => {
      setJfRunner(async (args) => {
        if (args[0] === "local-data") return ok(listing());
        throw new Error(`could not run ${VALUE}`);
      });
      const res = await action(set);
      expect(res.status).toBe(502);
      expect(await everything(res)).not.toContain(VALUE);
    });

    it("never carries a request value into its answer", async () => {
      writeResult = ok("set full-name (value)\n");
      const res = await action({ ...set, value: VALUE });
      expect(await everything(res)).not.toContain(VALUE);
    });

    it("drops the cached listing after a write so the next lookup sees it", async () => {
      await action(set);
      calls.length = 0;
      await action({ action: "remove", key: "street" });
      expect(calls.some((c) => c.args[0] === "local-data")).toBe(true);
    });
  });
});
