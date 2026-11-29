import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uiCookieName } from "./auth";
import type { DoctorCheck } from "./doctor";
import { handleDoctor, resetDoctorCache } from "./doctor-route";
import { runLogDir } from "./runner";
import { setJfRunner, type JfResult } from "./jf";
import { resetDataCache } from "./data";
import { resetLinkLiveCache, type FetchLike } from "./link-live";
import { PORT, UI_TOKEN, testConfig } from "./test-support";

const CHECK: DoctorCheck = { id: "uv", label: "uv", status: "ok", detail: "uv 0.9.5", usedFor: "x", hint: null, checkedAt: "2026-10-26T15:00:00.000Z" };
const cfg = testConfig();
let runs: number;
let clock: number;

const run = async () => {
  runs += 1;
  return [{ ...CHECK, detail: `run ${runs}` }];
};
const get = (query = "", headers: Record<string, string> = {}) =>
  new Request(`http://127.0.0.1:${PORT}/api/doctor${query}`, { headers: { host: `127.0.0.1:${PORT}`, cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, ...headers } });
const call = async (req: Request) => handleDoctor(req, cfg, { run, now: () => clock });
const body = async (res: Response) => (await res.json()) as { ok: boolean; checks: DoctorCheck[]; billed: unknown };
const writeLast = (text: string) => {
  mkdirSync(runLogDir(cfg), { recursive: true });
  writeFileSync(path.join(runLogDir(cfg), "doctor-last.json"), text);
};

afterEach(() => {
  setJfRunner(null);
  resetDataCache();
});

beforeEach(() => {
  resetDoctorCache();
  runs = 0;
  clock = 1_000_000;
  rmSync(path.join(runLogDir(cfg), "doctor-last.json"), { force: true });
});

describe("GET /api/doctor", () => {
  it("the route needs the ui cookie and caches for 60 s unless refresh=1", async () => {
    expect((await call(new Request(`http://127.0.0.1:${PORT}/api/doctor`, { headers: { host: `127.0.0.1:${PORT}` } }))).status).toBe(403);
    expect((await call(get("", { cookie: `${uiCookieName(PORT)}=wrong` }))).status).toBe(403);
    expect((await call(get("", { host: "evil.example" }))).status).toBe(403);
    expect(runs).toBe(0);

    const first = await body(await call(get()));
    expect(first.ok).toBe(true);
    expect(first.checks[0].detail).toBe("run 1");
    clock += 59_000;
    expect((await body(await call(get()))).checks[0].detail).toBe("run 1");
    expect(runs).toBe(1);
    clock += 2_000;
    expect((await body(await call(get()))).checks[0].detail).toBe("run 2");
    expect((await body(await call(get("?refresh=1")))).checks[0].detail).toBe("run 3");
    expect(runs).toBe(3);
    expect((await body(await call(get("?refresh=0")))).checks[0].detail).toBe("run 3");
  });

  it("two requests at once share one run of the checks", async () => {
    const [a, b] = await Promise.all([call(get()), call(get())]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(runs).toBe(1);
  });

  it("is never cached by the browser and carries the security headers", async () => {
    const res = await call(get());
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("billed is null before any run and carries at, claude and gmail after one", async () => {
    expect((await body(await call(get("?refresh=1")))).billed).toBeNull();
    writeLast(JSON.stringify({ at: "2026-10-26T14:00:00.000Z", claude: true, gmail: "ok" }));
    expect((await body(await call(get()))).billed).toEqual({ at: "2026-10-26T14:00:00.000Z", claude: true, gmail: "ok" });
  });

  it("billed needs exactly the three known keys and only known values: a file with one more key, or one fewer, is not ours", async () => {
    writeLast(JSON.stringify({ at: "2026-10-26T14:00:00.000Z", claude: true, gmail: "unavailable" }));
    expect((await body(await call(get("?refresh=1")))).billed).toEqual({ at: "2026-10-26T14:00:00.000Z", claude: true, gmail: "unavailable" });
    writeLast(JSON.stringify({ at: "2026-10-26T14:00:00.000Z", claude: true, gmail: "unavailable", subject: "SYNTHETIC-MAIL-SUBJECT" }));
    const answer = await body(await call(get("?refresh=1")));
    expect(answer.billed).toBeNull();
    expect(JSON.stringify(answer)).not.toContain("SYNTHETIC-MAIL-SUBJECT");
    for (const partial of [{ at: "2026-10-26T14:00:00.000Z", claude: true }, { at: "2026-10-26T14:00:00.000Z", gmail: "ok" }, { claude: true, gmail: "ok" }, { at: "2026-10-26T14:00:00.000Z", claude: true, gmail: "ok", count: 3 }]) {
      writeLast(JSON.stringify(partial));
      expect((await body(await call(get("?refresh=1")))).billed, JSON.stringify(partial)).toBeNull();
    }
    for (const bad of [{ at: "Oct 26 2026 (SECRET-TEXT-HERE)", claude: true, gmail: "ok" }, { at: "2026-10-26T14:00:00+02:00", claude: true, gmail: "ok" }, { at: "2026-10-26", claude: true, gmail: "ok" }, { at: "yesterday", claude: true, gmail: "ok" }, { at: "2026-10-26T14:00:00.000Z", claude: "yes", gmail: "ok" }, { at: "2026-10-26T14:00:00.000Z", claude: true, gmail: "SYNTHETIC" }, [1], "text"]) {
      writeLast(JSON.stringify(bad));
      expect((await body(await call(get("?refresh=1")))).billed).toBeNull();
    }
    writeLast(JSON.stringify({ at: "2026-10-26T14:00:00Z", claude: true, gmail: "ok" }));
    expect((await body(await call(get("?refresh=1")))).billed).toEqual({ at: "2026-10-26T14:00:00Z", claude: true, gmail: "ok" });
    writeLast("{not json");
    expect((await body(await call(get("?refresh=1")))).billed).toBeNull();
  });

  it("a last-result file that is a link is not followed", async () => {
    mkdirSync(runLogDir(cfg), { recursive: true });
    const target = path.join(runLogDir(cfg), "elsewhere.json");
    writeFileSync(target, JSON.stringify({ at: "2026-10-26T14:00:00.000Z", claude: true, gmail: "ok" }));
    const file = path.join(runLogDir(cfg), "doctor-last.json");
    symlinkSync(target, file);
    expect((await body(await call(get("?refresh=1")))).billed).toBeNull();
  });

  it("a failing run answers with a fixed message, never the error text", async () => {
    const res = await handleDoctor(get("?refresh=1"), cfg, {
      run: async () => {
        throw new Error("SYNTHETIC-ERROR-TEXT");
      },
      now: () => clock,
    });
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("SYNTHETIC-ERROR-TEXT");
  });

  it("the production run path passes refresh=1 on as force, so Check again re-probes the links", async () => {
    const TOKEN = "TOKEN-SECRET-0123456789abcdefghijkl";
    const ok = (stdout: string): JfResult => ({ code: 0, stdout, stderr: "" });
    Object.assign(process.env, { JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.repo });
    resetDataCache();
    resetLinkLiveCache();
    setJfRunner(async (args) =>
      ok(args[0] === "local-data"
        ? JSON.stringify({ generated_at: "2026-10-26T00:00:00+00:00", enums: { statuses: [], channels: [], apply_methods: [] }, site_url: "https://site.example", jobs: [{ id: "2026-10-21-acme-vp", status: "tailored", company: "Acme", title: "VP", link_token: TOKEN }], contacts: [], bank: [], candidates: [], ignored: [] })
        : ""),
    );
    let probes = 0;
    const fetchLike: FetchLike = async () => {
      probes += 1;
      return { status: 200, headers: { get: () => "application/pdf" } };
    };
    const deps = { fetchLike, exec: async () => ({ code: 1, stdout: "", stderr: "" }), env: { PATH: "/nonexistent" }, now: () => new Date(clock) };
    const prod = (query: string) => handleDoctor(get(query), cfg, { now: () => clock, deps });
    await prod("");
    const first = probes;
    expect(first).toBeGreaterThan(0);
    resetDoctorCache(); // the route's own cache is gone; the link check's 60 s cache is not
    await prod("");
    expect(probes).toBe(first);
    await prod("?refresh=1");
    expect(probes).toBeGreaterThan(first);
  });
});
