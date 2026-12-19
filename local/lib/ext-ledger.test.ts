import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as approveRoute from "../app/api/ext/approve/route";
import * as formPlanCancelRoute from "../app/api/ext/form-plan-cancel/route";
import * as formPlanEditRoute from "../app/api/ext/form-plan-edit/route";
import * as formPlanRoute from "../app/api/ext/form-plan/route";
import * as formPlanStatusRoute from "../app/api/ext/form-plan-status/route";
import * as formPlanValuesRoute from "../app/api/ext/form-plan-values/route";
import * as runRoute from "../app/api/ext/run/route";
import * as cancelRoute from "../app/api/ext/run-cancel/route";
import * as statusRoute from "../app/api/ext/run-status/route";
import {
  ANSWERS_ENV, ANSWER_CHECKS_ENV, ANSWER_CHECK_LEDGER, ANSWER_LEDGER, APPROVE_LOG, DEFAULT_ANSWERS_PER_DAY, DEFAULT_ANSWER_CHECKS_PER_DAY, DEFAULT_FORM_PLANS_PER_DAY, EXT_RUN_LEDGER, FORM_PLANS_ENV, FORM_PLAN_LEDGER, MAX_ANSWERS_PER_DAY,
  MAX_ANSWER_CHECKS_PER_DAY, MAX_FORM_PLANS_PER_DAY, PAGE_LEDGER, answerChecksPerDay, answersPerDay, dayKey, formPlansPerDay, lastPanelApprove, pagesPerDay, recordApprove, releaseRun, reserveRun, runsPerDay, setLedgerTestHooks, slotsUsed,
} from "./ext-ledger";
import { handleExtRun } from "./ext-run";
import { EXT_ORIGIN, ctx, headers, post, useExtRunRig } from "./ext-run-support";
import { runLogDir } from "./runner";
import { JOB, resultJson, settled } from "./runner-test-support";

useExtRunRig();
afterEach(() => setLedgerTestHooks());

const today = () => dayKey(new Date());
const ledgerFile = () => path.join(runLogDir(ctx.r.cfg), EXT_RUN_LEDGER);
const seed = (lines: string[]) => {
  mkdirSync(runLogDir(ctx.r.cfg), { recursive: true });
  writeFileSync(ledgerFile(), lines.map((l) => `${l}\n`).join(""));
};
const start = () => handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), ctx.r.cfg);
const CLOSED = "The run counter could not be read, so no run was started. Start it from the manager instead.";

describe("JF_EXT_RUNS_PER_DAY", () => {
  const cases: [string | undefined, { limit: number; invalid: boolean }][] = [
    [undefined, { limit: 8, invalid: false }],
    ["0", { limit: 0, invalid: false }],
    ["-1", { limit: 0, invalid: true }],
    ["10000", { limit: 100, invalid: false }],
    ["1e3", { limit: 0, invalid: true }],
    ["0x10", { limit: 0, invalid: true }],
    ["3.5", { limit: 0, invalid: true }],
    ["+4", { limit: 0, invalid: true }],
    ["", { limit: 0, invalid: true }],
    [" 3 ", { limit: 3, invalid: false }],
    ["9999", { limit: 100, invalid: false }],
    ["100", { limit: 100, invalid: false }],
    ["101", { limit: 100, invalid: false }],
    ["8", { limit: 8, invalid: false }],
    ["nonsense", { limit: 0, invalid: true }],
    ["٣", { limit: 0, invalid: true }],
  ];
  it.each(cases)("%j is read as %j", (raw, expected) => {
    expect(runsPerDay(raw === undefined ? {} : { JF_EXT_RUNS_PER_DAY: raw })).toEqual(expected);
  });

  it("0 turns panel runs off with a plain message; nothing starts and no ledger is made", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "0";
    const res = await start();
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("runs-disabled");
    expect(body.error).toContain("JF_EXT_RUNS_PER_DAY");
    expect(body.error).toMatch(/turned off/);
    expect(ctx.r.started()).toBe(false);
    expect(existsSync(ledgerFile())).toBe(false);
  });

  it.each(["-1", "1e3", "0x10", "3.5", "+4", "", "nonsense"])("%j is a mistake: runs are off and the message names the variable", async (raw) => {
    process.env.JF_EXT_RUNS_PER_DAY = raw;
    const res = await start();
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("runs-invalid");
    expect(body.error).toContain("JF_EXT_RUNS_PER_DAY");
    expect(ctx.r.started()).toBe(false);
    expect(existsSync(ledgerFile())).toBe(false);
  });

  it("a huge value is held to 100 a day", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "9999";
    seed(Array.from({ length: 100 }, today));
    const res = await start();
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toContain("100");
  });
});

describe("the cap fails closed when the ledger cannot be used", () => {
  const refused = async () => {
    for (let i = 0; i < 4; i += 1) {
      const res = await start();
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe(CLOSED);
    }
    expect(ctx.r.started()).toBe(false);
  };

  it("a read-only ledger: no run starts, however many times it is asked, and the file is unchanged", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "2";
    seed([today()]);
    chmodSync(ledgerFile(), 0o444);
    await refused();
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n`);
  });

  it("a disk that will not take the write (the append throws): no run starts", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "2";
    seed([today()]);
    setLedgerTestHooks({ append: () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); } });
    await refused();
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n`);
  });

  it("a directory where the ledger should be: no run starts", async () => {
    mkdirSync(ledgerFile(), { recursive: true });
    await refused();
  });

  it("a symlinked ledger: no run starts and the file it points at is neither written nor re-moded", async () => {
    const victim = path.join(tmpdir(), `jf-victim-${process.pid}-${Date.now()}`);
    writeFileSync(victim, "precious\n", { mode: 0o644 });
    mkdirSync(runLogDir(ctx.r.cfg), { recursive: true });
    symlinkSync(victim, ledgerFile());
    await refused();
    expect(readFileSync(victim, "utf8")).toBe("precious\n");
    expect(statSync(victim).mode & 0o777).toBe(0o644);
  });

  it("a ledger that is a second name for another file (hard link): no run starts and that file is untouched", async () => {
    const victim = path.join(tmpdir(), `jf-victim-hl-${process.pid}-${Date.now()}`);
    writeFileSync(victim, "precious\n", { mode: 0o644 });
    mkdirSync(runLogDir(ctx.r.cfg), { recursive: true });
    linkSync(victim, ledgerFile());
    await refused();
    expect(readFileSync(victim, "utf8")).toBe("precious\n");
    expect(statSync(victim).mode & 0o777).toBe(0o644);
  });

  it("the failed attempts do not eat the day's slots: a good ledger afterwards still gives the whole cap", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "2";
    seed([today()]);
    setLedgerTestHooks({ append: () => { throw new Error("disk"); } });
    await refused();
    setLedgerTestHooks();
    ctx.r.configure({ stdout: resultJson() });
    expect((await start()).status).toBe(202);
    await settled();
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n${today()}\n`);
  });
});

describe("the slot is reserved before the run starts", () => {
  it("the ledger already holds the line while Claude is starting", async () => {
    ctx.r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await start()).status).toBe(202);
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n`);
  });

  it("six requests at once with a cap of 2: only the free slots can start a run, and the ledger never passes the cap", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "2";
    ctx.r.configure({ stdout: resultJson(), sleepMs: 5000 });
    const statuses = (await Promise.all(Array.from({ length: 6 }, start))).map((res) => res.status).sort();
    expect(statuses.filter((s) => s === 202)).toHaveLength(1); // one run at a time
    expect(statuses.filter((s) => s !== 202).every((s) => s === 409 || s === 429)).toBe(true);
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n`); // the refused ones gave their slot back
  });

  it("a refused start (another run is active) gives the slot back, so refusals never burn the cap", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "3";
    ctx.r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await start()).status).toBe(202);
    for (let i = 0; i < 5; i += 1) expect((await start()).status).toBe(409);
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n`);
  });

  it("releaseRun removes exactly one line for today and keeps the others", () => {
    seed(["2026-01-01", today(), today()]);
    releaseRun(ctx.r.cfg, today());
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`2026-01-01\n${today()}\n`);
  });

  it("a symlinked ledger is not rewritten by a release either", () => {
    const victim = path.join(tmpdir(), `jf-victim-rel-${process.pid}-${Date.now()}`);
    writeFileSync(victim, `${today()}\n`);
    mkdirSync(runLogDir(ctx.r.cfg), { recursive: true });
    symlinkSync(victim, ledgerFile());
    releaseRun(ctx.r.cfg, today());
    expect(readFileSync(victim, "utf8")).toBe(`${today()}\n`);
  });

  it("creates the ledger private (0600)", async () => {
    ctx.r.configure({ stdout: resultJson() });
    expect((await start()).status).toBe(202);
    await settled();
    expect(statSync(ledgerFile()).mode & 0o777).toBe(0o600);
  });
});

describe("ledger lines are read tolerantly", () => {
  it("lines with CRLF endings or trailing spaces still count", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "3";
    writeLedgerRaw(`${today()}\r\n${today()}  \r\n  ${today()}\t\n`);
    const res = await start();
    expect(res.status).toBe(429);
    expect(ctx.r.started()).toBe(false);
  });

  it("reserveRun counts the same way", () => {
    writeLedgerRaw(`${today()}\r\n${today()} \n`);
    expect(reserveRun(ctx.r.cfg, today(), 2)).toBe("cap");
    expect(reserveRun(ctx.r.cfg, today(), 3)).toBe("reserved");
  });

  function writeLedgerRaw(text: string) {
    mkdirSync(runLogDir(ctx.r.cfg), { recursive: true });
    writeFileSync(ledgerFile(), text);
  }
});

describe("every route answers the extension's preflight and nobody else's", () => {
  const routes = [
    ["run", runRoute], ["run-status", statusRoute], ["run-cancel", cancelRoute], ["approve", approveRoute], ["form-plan", formPlanRoute], ["form-plan-status", formPlanStatusRoute],
    ["form-plan-edit", formPlanEditRoute], ["form-plan-values", formPlanValuesRoute], ["form-plan-cancel", formPlanCancelRoute],
  ] as const;
  const options = (route: { OPTIONS: (req: Request) => Promise<Response> }, over: Record<string, string>) =>
    route.OPTIONS(new Request("http://127.0.0.1:4827/api/ext/x", { method: "OPTIONS", headers: { ...headers(), ...over, "access-control-request-method": "POST" } }));

  it.each(routes)("%s: 204 with the extension origin, 403 for a foreign origin, a foreign host and no origin", async (_name, route) => {
    const ok = await options(route, {});
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
    for (const over of [{ origin: "http://evil.example" }, { host: "evil.example:4827" }, { origin: "" }] as Record<string, string>[]) {
      const res = await options(route, over);
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
  });
});

describe("the Approve log (approve-ext.log)", () => {
  const logFile = () => path.join(runLogDir(ctx.r.cfg), APPROVE_LOG);
  const at = new Date("2026-10-25T16:42:53.369Z");

  it("holds the time, the job and where it came from, and nothing else", () => {
    recordApprove(ctx.r.cfg, JOB, at);
    expect(readFileSync(logFile(), "utf8")).toBe(`2026-10-25T16:42:53.369Z ${JOB} via: extension\n`);
    expect(statSync(logFile()).mode & 0o777).toBe(0o600);
  });

  it("lastPanelApprove finds the newest line of that job only", () => {
    recordApprove(ctx.r.cfg, JOB, new Date("2026-10-24T08:00:00.000Z"));
    recordApprove(ctx.r.cfg, "2026-10-22-other-job", new Date("2026-10-25T09:00:00.000Z"));
    recordApprove(ctx.r.cfg, JOB, at);
    expect(lastPanelApprove(ctx.r.cfg, JOB)).toBe("2026-10-25T16:42:53.369Z");
    expect(lastPanelApprove(ctx.r.cfg, "2026-10-22-nobody-here")).toBeNull();
  });

  it("ignores a line that does not have the exact shape (a planted line cannot show text in the manager)", () => {
    mkdirSync(runLogDir(ctx.r.cfg), { recursive: true });
    writeFileSync(logFile(), `<b>x</b> ${JOB} via: extension\n2026-10-25T16:42:53.369Z ${JOB} via: extension https://evil.example\n`);
    expect(lastPanelApprove(ctx.r.cfg, JOB)).toBeNull();
  });

  it("a symlinked log is not written through, and a hard-linked one is not either", () => {
    const victim = path.join(tmpdir(), `jf-victim-log-${process.pid}-${Date.now()}`);
    writeFileSync(victim, "precious\n", { mode: 0o644 });
    mkdirSync(runLogDir(ctx.r.cfg), { recursive: true });
    symlinkSync(victim, logFile());
    recordApprove(ctx.r.cfg, JOB, at);
    expect(readFileSync(victim, "utf8")).toBe("precious\n");
    expect(statSync(victim).mode & 0o777).toBe(0o644);
    rmSync(logFile());
    linkSync(victim, logFile());
    recordApprove(ctx.r.cfg, JOB, at);
    expect(readFileSync(victim, "utf8")).toBe("precious\n");
    expect(statSync(victim).mode & 0o777).toBe(0o644);
  });

  it("an unwritable log never throws into the approval", () => {
    mkdirSync(logFile(), { recursive: true });
    expect(() => recordApprove(ctx.r.cfg, JOB, at)).not.toThrow();
  });
});

describe("the ledger keeps only today's lines (it never grows past the read cap)", () => {
  const OLD = ["2026-01-01", "2026-01-02", "2026-01-02"];

  it("a reservation rewrites the file with today's lines and the new one", () => {
    seed([...OLD, today()]);
    expect(reserveRun(ctx.r.cfg, today(), 8)).toBe("reserved");
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n${today()}\n`);
    expect(statSync(ledgerFile()).mode & 0o777).toBe(0o600);
  });

  it("past days never count against today's cap, before or after the rewrite", () => {
    seed([...OLD, today()]);
    expect(reserveRun(ctx.r.cfg, today(), 2)).toBe("reserved");
    expect(reserveRun(ctx.r.cfg, today(), 2)).toBe("cap");
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n${today()}\n`);
  });

  it("a ledger of a year of past days is cut to one line, and stays far under the read cap", () => {
    const year = Array.from({ length: 365 * 8 }, (_, n) => `2025-${String((n % 12) + 1).padStart(2, "0")}-${String((n % 28) + 1).padStart(2, "0")}`);
    seed(year);
    expect(reserveRun(ctx.r.cfg, today(), 8)).toBe("reserved");
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${today()}\n`);
  });

  it("a disk that takes no write still fails closed, and the old lines stay", () => {
    seed([...OLD]);
    setLedgerTestHooks({ append: () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); } });
    expect(reserveRun(ctx.r.cfg, today(), 8)).toBe("unavailable");
    expect(readFileSync(ledgerFile(), "utf8")).toBe(OLD.map((l) => `${l}\n`).join(""));
  });

  it("a read-only ledger with old lines in it still fails closed (the rewrite never replaces a file the cap could not append to)", () => {
    seed([...OLD]);
    chmodSync(ledgerFile(), 0o444);
    expect(reserveRun(ctx.r.cfg, today(), 8)).toBe("unavailable");
    expect(readFileSync(ledgerFile(), "utf8")).toBe(OLD.map((l) => `${l}\n`).join(""));
  });

  it("the page ledger is a file of its own and prunes the same way", () => {
    mkdirSync(runLogDir(ctx.r.cfg), { recursive: true });
    const pages = path.join(runLogDir(ctx.r.cfg), PAGE_LEDGER);
    writeFileSync(pages, `${OLD.join("\n")}\n${today()}\n`);
    expect(reserveRun(ctx.r.cfg, today(), 5, PAGE_LEDGER)).toBe("reserved");
    expect(readFileSync(pages, "utf8")).toBe(`${today()}\n${today()}\n`);
    releaseRun(ctx.r.cfg, today(), PAGE_LEDGER);
    expect(readFileSync(pages, "utf8")).toBe(`${today()}\n`);
    expect(existsSync(ledgerFile())).toBe(false);
  });
});

describe("JF_EXT_ANSWERS_PER_DAY", () => {
  const cases: [string | undefined, { limit: number; invalid: boolean }][] = [
    [undefined, { limit: 20, invalid: false }],
    ["0", { limit: 0, invalid: false }],
    ["5", { limit: 5, invalid: false }],
    [" 5 ", { limit: 5, invalid: false }],
    ["500", { limit: 100, invalid: false }],
    ["-1", { limit: 0, invalid: true }],
    ["1e3", { limit: 0, invalid: true }],
    ["2.5", { limit: 0, invalid: true }],
    ["", { limit: 0, invalid: true }],
    ["x", { limit: 0, invalid: true }],
  ];
  it.each(cases)("%j is read as %j", (raw, expected) => {
    expect(answersPerDay(raw === undefined ? {} : { JF_EXT_ANSWERS_PER_DAY: raw })).toEqual(expected);
  });

  it("names its variable, default, maximum and ledger file", () => {
    expect([ANSWERS_ENV, DEFAULT_ANSWERS_PER_DAY, MAX_ANSWERS_PER_DAY, ANSWER_LEDGER]).toEqual(["JF_EXT_ANSWERS_PER_DAY", 20, 100, "ext-answers.log"]);
  });

  it("a slot taken in the answers ledger leaves the run ledger alone, and the other way round", () => {
    expect(reserveRun(ctx.r.cfg, today(), 5, ANSWER_LEDGER)).toBe("reserved");
    expect(slotsUsed(ctx.r.cfg, today(), ANSWER_LEDGER)).toBe(1);
    expect(slotsUsed(ctx.r.cfg, today(), EXT_RUN_LEDGER)).toBe(0);
    expect(existsSync(ledgerFile())).toBe(false);
    expect(reserveRun(ctx.r.cfg, today(), 5)).toBe("reserved");
    releaseRun(ctx.r.cfg, today(), ANSWER_LEDGER);
    expect(slotsUsed(ctx.r.cfg, today(), ANSWER_LEDGER)).toBe(0);
    expect(slotsUsed(ctx.r.cfg, today(), EXT_RUN_LEDGER)).toBe(1);
  });
});

describe("JF_EXT_FORM_PLANS_PER_DAY", () => {
  const cases: [string | undefined, { limit: number; invalid: boolean }][] = [
    [undefined, { limit: 20, invalid: false }],
    ["0", { limit: 0, invalid: false }],
    ["5", { limit: 5, invalid: false }],
    [" 5 ", { limit: 5, invalid: false }],
    ["500", { limit: 100, invalid: false }],
    ["-1", { limit: 0, invalid: true }],
    ["1e3", { limit: 0, invalid: true }],
    ["2.5", { limit: 0, invalid: true }],
    ["", { limit: 0, invalid: true }],
    ["x", { limit: 0, invalid: true }],
  ];
  it.each(cases)("%j is read as %j", (raw, expected) => {
    expect(formPlansPerDay(raw === undefined ? {} : { JF_EXT_FORM_PLANS_PER_DAY: raw })).toEqual(expected);
  });

  it("names its variable, default, maximum and ledger file", () => {
    expect([FORM_PLANS_ENV, DEFAULT_FORM_PLANS_PER_DAY, MAX_FORM_PLANS_PER_DAY, FORM_PLAN_LEDGER]).toEqual(["JF_EXT_FORM_PLANS_PER_DAY", 20, 100, "ext-form-plans.log"]);
  });

  it("a slot taken in the form-plan ledger leaves the run, answer and check ledgers alone", () => {
    expect(reserveRun(ctx.r.cfg, today(), 5, FORM_PLAN_LEDGER)).toBe("reserved");
    expect(slotsUsed(ctx.r.cfg, today(), FORM_PLAN_LEDGER)).toBe(1);
    for (const other of [EXT_RUN_LEDGER, ANSWER_LEDGER, ANSWER_CHECK_LEDGER]) expect(slotsUsed(ctx.r.cfg, today(), other)).toBe(0);
    releaseRun(ctx.r.cfg, today(), FORM_PLAN_LEDGER);
    expect(slotsUsed(ctx.r.cfg, today(), FORM_PLAN_LEDGER)).toBe(0);
  });
});

describe("JF_EXT_ANSWER_CHECKS_PER_DAY", () => {
  const cases: [string | undefined, { limit: number; invalid: boolean }][] = [
    [undefined, { limit: 60, invalid: false }],
    ["0", { limit: 0, invalid: false }],
    ["5", { limit: 5, invalid: false }],
    [" 5 ", { limit: 5, invalid: false }],
    ["500", { limit: 500, invalid: false }],
    ["5000", { limit: 500, invalid: false }],
    ["-1", { limit: 0, invalid: true }],
    ["1e3", { limit: 0, invalid: true }],
    ["2.5", { limit: 0, invalid: true }],
    ["", { limit: 0, invalid: true }],
    ["x", { limit: 0, invalid: true }],
  ];
  it.each(cases)("%j is read as %j", (raw, expected) => {
    expect(answerChecksPerDay(raw === undefined ? {} : { JF_EXT_ANSWER_CHECKS_PER_DAY: raw })).toEqual(expected);
  });

  it("names its variable, default, maximum and ledger file", () => {
    expect([ANSWER_CHECKS_ENV, DEFAULT_ANSWER_CHECKS_PER_DAY, MAX_ANSWER_CHECKS_PER_DAY, ANSWER_CHECK_LEDGER]).toEqual(["JF_EXT_ANSWER_CHECKS_PER_DAY", 60, 500, "ext-answer-checks.log"]);
  });

  it("a slot taken in the check ledger leaves the answers and run ledgers alone", () => {
    expect(reserveRun(ctx.r.cfg, today(), 5, ANSWER_CHECK_LEDGER)).toBe("reserved");
    expect(slotsUsed(ctx.r.cfg, today(), ANSWER_CHECK_LEDGER)).toBe(1);
    expect(slotsUsed(ctx.r.cfg, today(), ANSWER_LEDGER)).toBe(0);
    expect(slotsUsed(ctx.r.cfg, today(), EXT_RUN_LEDGER)).toBe(0);
  });
});

describe("JF_EXT_PAGES_PER_DAY", () => {
  const cases: [string | undefined, { limit: number; invalid: boolean }][] = [
    [undefined, { limit: 50, invalid: false }],
    ["0", { limit: 0, invalid: false }],
    ["7", { limit: 7, invalid: false }],
    [" 7 ", { limit: 7, invalid: false }],
    ["5000", { limit: 500, invalid: false }],
    ["-1", { limit: 0, invalid: true }],
    ["1e3", { limit: 0, invalid: true }],
    ["3.5", { limit: 0, invalid: true }],
    ["", { limit: 0, invalid: true }],
    ["nonsense", { limit: 0, invalid: true }],
  ];
  it.each(cases)("%j is read as %j", (raw, expected) => {
    expect(pagesPerDay(raw === undefined ? {} : { JF_EXT_PAGES_PER_DAY: raw })).toEqual(expected);
  });
});
