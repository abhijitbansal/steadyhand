/** Shared rig for the panel run-route tests (ext-run*.test.ts): requests, a fake jf, and the per-test setup and teardown. */
import { afterEach, beforeEach, vi } from "vitest";
import { resetEnumsCache } from "./actions";
import { resetDataCache } from "./data";
import { DRAFT_COMPLETE } from "./documents-copy";
import { EXTENSION_ID } from "./extension-id";
import { setJfRunner, type JfResult } from "./jf";
import { cancelRun, resetRunnerForTests, setRunnerTestHooks } from "./runner";
import { JOB, localData, rig, type Rig } from "./runner-test-support";
import { PAIR_TOKEN, PORT, UI_TOKEN } from "./test-support";

export const BASE = `http://127.0.0.1:${PORT}`;
export const EXT_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
export const FINALIZE_OUT = "link https://site.example/c/TOKEN-SECRET-0123456789abcdefghijkl\nPDF rendered\n";

export const headers = (over: Record<string, string> = {}) => ({
  host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json", ...over,
});
export const post = (urlPath: string, body: unknown, over: Record<string, string> = {}) =>
  new Request(`${BASE}${urlPath}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: headers(over) });

/** What a test shares with its helpers: the rig, the `tailor-finalize` calls the fake jf saw, and the exit code its `index` returns (all reset before each test). */
export const ctx: { r: Rig; finalizeCalls: string[][]; finalizeVia: (string | undefined)[]; indexCode: number } = { r: undefined as unknown as Rig, finalizeCalls: [], finalizeVia: [], indexCode: 0 };

export function fakeJf(data: string, finalize: JfResult = { code: 0, stdout: FINALIZE_OUT, stderr: "" }) {
  setJfRunner(async (args, opts) => {
    if (args[0] === "tailor-finalize") {
      ctx.finalizeCalls.push([...args]);
      ctx.finalizeVia.push(opts?.via);
      return finalize;
    }
    if (args[0] === "index") return { code: ctx.indexCode, stdout: "", stderr: ctx.indexCode === 0 ? "" : "index failed" };
    return { code: 0, stdout: args[0] === "local-data" ? data : args[0] === "validate" ? "0 problem(s)\n" : `${JOB}\n`, stderr: "" };
  });
}
export const drafted = () => localData("pursue", { materials: ["jd.md", ...DRAFT_COMPLETE] });

/** Registers the standard setup and teardown. Call once at the top of a test file. */
export function useExtRunRig(): void {
  const originalPath = process.env.PATH;
  beforeEach(() => {
    resetRunnerForTests();
    resetDataCache();
    resetEnumsCache();
    ctx.finalizeCalls = [];
    ctx.finalizeVia = [];
    ctx.indexCode = 0;
    ctx.r = rig();
    fakeJf(localData());
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
    delete process.env.JF_EXT_RUNS_PER_DAY;
    delete process.env.JF_EXT_PAGES_PER_DAY;
    const { cfg } = ctx.r;
    Object.assign(process.env, { JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.repo });
  });
  afterEach(() => {
    cancelRun();
    resetRunnerForTests();
    setJfRunner(null);
    resetDataCache();
    resetEnumsCache();
    vi.unstubAllGlobals();
    delete process.env.JF_CLAUDE_BIN;
    delete process.env.JF_EXT_RUNS_PER_DAY;
    process.env.PATH = originalPath;
  });
}
