import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetEnumsCache } from "./actions";
import { handleAction } from "./action-route";
import { csrfToken, uiCookieName } from "./auth";
import { setJfRunner, type JfResult } from "./jf";
import { PORT, UI_TOKEN, testConfig } from "./test-support";

const JOB = "2026-10-21-acme-vp";
const BASE = `http://127.0.0.1:${PORT}`;
const ENUMS = { statuses: ["found", "pursue", "applied"], channels: ["email", "ats-form"], apply_methods: ["ats"] };
const ok = (stdout = "", stderr = ""): JfResult => ({ code: 0, stdout, stderr });

describe("handleAction", () => {
  let cfg: ReturnType<typeof testConfig>;
  beforeEach(() => {
    cfg = testConfig();
    mkdirSync(path.join(cfg.root, "tracker", "jobs", JOB), { recursive: true });
    writeFileSync(path.join(cfg.root, "tracker", "jobs", JOB, "job.md"), "---\n---\n");
    Object.assign(process.env, { JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root });
    resetEnumsCache();
  });
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
  });

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${BASE}/api/action`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: {
        host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json",
        cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg), ...headers,
      },
    });

  const writeVias: (string | undefined)[] = [];
  function runner(over: Record<string, JfResult> = {}) {
    writeVias.length = 0;
    setJfRunner(async (args, opts) => {
      const key = args[0];
      if (["set-status", "dismiss", "snooze", "undo", "followed-up"].includes(key)) writeVias.push(opts?.via);
      return over[key] ?? (key === "local-data" ? ok(JSON.stringify({ enums: ENUMS })) : key === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`));
    });
  }

  it("stops reading a body that has no Content-Length once it passes the cap (a stream of 20 MB is not buffered)", async () => {
    runner();
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(97);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 300) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const headers = { host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg) };
    const req = new Request(`${BASE}/api/action`, { method: "POST", body: stream, headers, duplex: "half" } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    const res = await handleAction(req, cfg);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("request is too large");
    expect(pulled).toBeLessThan(10); // 120 KB cap, 64 KB chunks: reading stopped almost at once
  });

  it("a body at the cap still parses and one byte over is refused (declared or streamed)", async () => {
    runner();
    const pad = (n: number) => JSON.stringify({ action: "nope", pad: "a".repeat(n - JSON.stringify({ action: "nope", pad: "" }).length) }); // exactly n bytes
    expect((await handleAction(post(pad(120_000)), cfg)).status).toBe(400); // parses, then fails validation, not size
    const big = await handleAction(post(pad(120_001)), cfg);
    expect(((await big.json()) as { error: string }).error).toBe("request is too large");
  });

  it("is 403 without credentials, before touching jf", async () => {
    let touched = false;
    setJfRunner(async () => {
      touched = true;
      return ok();
    });
    const bare = new Request(`${BASE}/api/action`, { method: "POST", body: "{}", headers: { host: `127.0.0.1:${PORT}` } });
    const res = await handleAction(bare, cfg);
    expect(res.status).toBe(403);
    expect(touched).toBe(false);
  });

  it("returns { ok, lines, validate } for a good action", async () => {
    runner();
    const res = await handleAction(post({ action: "set-status", job: JOB, status: "pursue" }), cfg);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, lines: [JOB, "0 problem(s)"], validate: 0 });
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("the action route runs every write with via manager (the ext routes pass panel; see ext.test.ts)", async () => {
    runner();
    for (const body of [
      { action: "set-status", job: JOB, status: "pursue" },
      { action: "dismiss", job: JOB, reason: "closed" },
      { action: "snooze", job: JOB, to: "2026-11-02" },
      { action: "undo-history", job: JOB, ref: 0 },
      { action: "mark-followed-up", job: JOB, due: "2026-11-02" },
    ]) {
      expect((await handleAction(post(body), cfg)).status, body.action).toBe(200);
    }
    expect(writeVias).toEqual(["manager", "manager", "manager", "manager", "manager"]);
  });

  it("refuses a link bind that claims source extension: only the extension's own route may, and no jf write runs", async () => {
    let wrote = false;
    setJfRunner(async (args) => {
      if (args[0] === "update") wrote = true;
      return args[0] === "local-data" ? ok(JSON.stringify({ enums: ENUMS })) : ok(`${JOB}\n`);
    });
    const url = "https://boards.greenhouse.io/acme/jobs/1";
    const res = await handleAction(post({ action: "bind-apply-url", job: JOB, url, source: "extension" }), cfg);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("source");
    expect(wrote).toBe(false);
    expect((await handleAction(post({ action: "bind-apply-url", job: JOB, url, source: "owner" }), cfg)).status).toBe(200);
    expect(wrote).toBe(true);
  });

  it("a refused undo (the reminder changed since) comes back as a 502 with jf's masked words, not a success", async () => {
    runner({ undo: { code: 2, stdout: "", stderr: "error: the reminder changed since this entry; edit the reminder instead" } });
    const res = await handleAction(post({ action: "undo-history", job: JOB, ref: 3 }), cfg);
    expect(res.status).toBe(502);
    const body = (await res.json()) as { ok: boolean; lines: string[] };
    expect(body.ok).toBe(false);
    expect(body.lines.join(" ")).toContain("reminder changed");
  });

  it("passes a validate failure through so the UI can warn", async () => {
    runner({ validate: { code: 1, stdout: "2 problem(s)\n", stderr: "" } });
    const body = await (await handleAction(post({ action: "set-status", job: JOB, status: "pursue" }), cfg)).json();
    expect(body).toMatchObject({ ok: true, validate: 1 });
  });

  it("is 400 for a rejected request, naming the field and never the value", async () => {
    runner();
    const res = await handleAction(post({ action: "set-status", job: JOB, status: "nonsense-value" }), cfg);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain("status");
    expect(text).not.toContain("nonsense-value");
  });

  it("is 400 for malformed JSON, a non-object body and an oversized body", async () => {
    runner();
    expect((await handleAction(post("{not json"), cfg)).status).toBe(400);
    expect((await handleAction(post("[1,2]"), cfg)).status).toBe(400);
    expect((await handleAction(post("null"), cfg)).status).toBe(400);
    expect((await handleAction(post({ action: "add-message", job: JOB, body: "x".repeat(200_000) }), cfg)).status).toBe(400);
  });

  it("is 400 for an unknown job folder", async () => {
    runner();
    const res = await handleAction(post({ action: "set-status", job: "2026-10-21-nobody-here", status: "pursue" }), cfg);
    expect(res.status).toBe(400);
  });

  it("is 502 with masked stderr text when jf fails", async () => {
    runner({ "set-status": { code: 2, stdout: "", stderr: "ValueError: bad '100000' at /Users/me/x" } });
    const res = await handleAction(post({ action: "set-status", job: JOB, status: "pursue" }), cfg);
    expect(res.status).toBe(502);
    const body = (await res.json()) as { ok: boolean; lines: string[] };
    expect(body.ok).toBe(false);
    expect(JSON.stringify(body)).not.toContain("100000");
  });

  it("is 502 with a fixed message when jf cannot run at all", async () => {
    setJfRunner(async () => {
      throw new Error("jf could not run (ENOENT /secret/path)");
    });
    const res = await handleAction(post({ action: "set-status", job: JOB, status: "pursue" }), cfg);
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("/secret/path");
  });
});
