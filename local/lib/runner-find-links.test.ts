/**
 * The link lookup after an alerts search: when the chain (the search, its scoring run) ends and a LinkedIn result still needs an application link,
 * the runner starts one `links` run in the same entry. A fake `claude` and a fake `jf`, never the real CLI.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import { cancelRun, getRunStatus, listRuns, resetRunnerForTests, setRunnerTestHooks, startRun } from "./runner";
import { countLinkable, countSuggested } from "./runner-find";
import { JOB, localData, resultJson, rig, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

const SEARCH = "2026-11-27-find-0a1b2c3d";
const SCORING = "2026-11-27-find-0a1b2c3e";
const LINKS = "2026-11-27-find-0a1b2c3f";
const IDS = { alerts: SEARCH, boards: SEARCH, free: SEARCH, score: SCORING, links: LINKS } as const;
const RESULT = 'Done.\nFIND_JOBS_RESULT: {"candidates": 0, "skipped": 0, "gmail_unavailable": false, "notes": []}';
const QUERY = "from:(jobalerts-noreply@linkedin.com OR jobs-listings@linkedin.com OR jobs-noreply@linkedin.com) newer_than:30d";
let r: Rig;
let newRuns: string[][];
let items: Record<string, unknown>[];
let onLinksFinish: () => void;
let jfCalls: string[][];
let leaveLinksFile: boolean;

const linkedin = (n: number, over: Record<string, unknown> = {}) => ({ id: `c${n}`, status: "new", filtered: null, source_id: `linkedin:${1000 + n}`, subscores: null, ...over });
const modeOf = (args: readonly string[]) => args[args.indexOf("--mode") + 1];
const modes = () => newRuns.map(modeOf);
const folder = (run: string) => path.join(r.cfg.root, "tracker", "candidates", run);
const docOf = (run: string) => JSON.parse(readFileSync(path.join(folder(run), "candidates.json"), "utf8")) as { items: Record<string, unknown>[] };
const quiet = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  newRuns = [];
  jfCalls = [];
  leaveLinksFile = false;
  items = [linkedin(1), linkedin(2)];
  onLinksFinish = () => undefined;
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-find-jobs-headless.md"), "# stub\n");
  mkdirSync(path.join(r.cfg.root, "profile"), { recursive: true });
  writeFileSync(path.join(r.cfg.root, "profile", "search-criteria.public.md"), "## Titles\nDirector\n");
  setJfRunner(async (args) => {
    if (args[0] === "gmail-query") return { code: 0, stdout: `${QUERY}\n`, stderr: "" };
    if (args[0] === "candidates") jfCalls.push([...args]);
    if (args[0] === "candidates" && args[1] === "new-run") {
      newRuns.push([...args]);
      const mode = modeOf(args) as keyof typeof IDS;
      const id = IDS[mode];
      mkdirSync(folder(id), { recursive: true });
      if (mode === "links" && leaveLinksFile) writeFileSync(path.join(folder(id), "links.json"), "[]"); // what a links run saved before it ended
      writeFileSync(path.join(folder(id), "candidates.json"), JSON.stringify({ run: id, mode, via: "manager", started: null, received: 1, items: id === SEARCH ? items : [] }));
      return { code: 0, stdout: `${id}\n`, stderr: "" };
    }
    if (args[0] === "candidates" && args[1] === "finish" && args[2] === LINKS) onLinksFinish();
    if (args[0] === "candidates") return { code: 0, stdout: "", stderr: "" };
    return { code: 0, stdout: localData(), stderr: "" };
  });
  r.configure({ stdout: resultJson({ result: RESULT }), sleepMs: 150 });
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local", autoScore: true, autoLinks: true });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
  delete process.env.JF_EXT_RUNS_PER_DAY;
});

const search = (via: "manager" | "extension" = "manager") => startRun(r.cfg, "find-jobs", undefined, via, { mode: "alerts" });
const finishedLinks = () => listRuns().find((s) => s.find_mode === "links" && s.state !== "running");

describe("the counts the runner takes from the candidate file", () => {
  it("countLinkable is the TypeScript twin of linkable_items, uncapped: undecided, not filtered, LinkedIn, no link yet", () => {
    items = [linkedin(1), linkedin(2, { status: "ignored" }), linkedin(3, { filtered: "title filter" }), linkedin(4, { source_id: "greenhouse:co:4" }), linkedin(5, { apply_url_suggested: "https://a.example/1" }), linkedin(6, { apply_url_suggested: null }),
      ...Array.from({ length: 20 }, (_, n) => linkedin(10 + n))];
    mkdirSync(folder(SEARCH), { recursive: true });
    writeFileSync(path.join(folder(SEARCH), "candidates.json"), JSON.stringify({ run: SEARCH, mode: "alerts", via: "manager", started: null, received: items.length, items }));
    expect(countLinkable(r.cfg.root, SEARCH)).toBe(22); // c1, c6 and the twenty: not capped at the 10 a links run takes
    expect(countSuggested(r.cfg.root, SEARCH)).toBe(1);
  });

  it("an unreadable or missing file counts as none to look up and null suggested", () => {
    expect(countLinkable(r.cfg.root, SEARCH)).toBe(0);
    expect(countSuggested(r.cfg.root, SEARCH)).toBe(0);
    mkdirSync(folder(SEARCH), { recursive: true });
    writeFileSync(path.join(folder(SEARCH), "candidates.json"), "{ not json");
    expect(countLinkable(r.cfg.root, SEARCH)).toBe(0);
    expect(countSuggested(r.cfg.root, SEARCH)).toBeNull();
  });
});

describe("the links run after an alerts search", () => {
  it("an alerts search with LinkedIn results ends with a links run after scoring, in the same entry", async () => {
    expect(await search()).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 8000 });
    expect(modes()).toEqual(["alerts", "score", "links"]);
    expect(newRuns[2]).toEqual(["candidates", "new-run", "--mode", "links", "--target-run", SEARCH]);
    const sections = listRuns().filter((s) => s.kind === "find-jobs");
    expect(sections.map((s) => s.find_mode).sort()).toEqual(["alerts", "links", "score"].sort());
    expect(new Set(sections.map((s) => s.entry_id)).size).toBe(1); // one entry for the panel: Search, Scoring, Application links
    expect(finishedLinks()).toMatchObject({ job: LINKS, via: "manager", find_mode: "links" });
  }, 15_000);

  it("with nothing to score, the links run follows the search directly", async () => {
    items = [linkedin(1, { subscores: { function: 1 } })];
    await search();
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 8000 });
    expect(modes()).toEqual(["alerts", "links"]);
  }, 15_000);

  it("a boards or web search starts no links run", async () => {
    await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" });
    await vi.waitFor(() => expect(modes()).toContain("score"), { timeout: 6000 });
    await vi.waitFor(() => expect(listRuns().every((s) => s.state !== "running")).toBe(true), { timeout: 6000 });
    await quiet();
    expect(modes()).toEqual(["boards", "score"]);
  }, 15_000);

  it("no links run starts when no result needs a link, or when autoLinks is off", async () => {
    items = [linkedin(1, { subscores: { function: 1 }, apply_url_suggested: "https://a.example/1" }), linkedin(2, { source_id: "greenhouse:co:2", subscores: { function: 1 } }), linkedin(3, { subscores: { function: 1 }, status: "ignored" })];
    await search();
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", job: SEARCH }), { timeout: 6000 });
    await quiet(300);
    expect(modes()).toEqual(["alerts"]);
    newRuns = [];
    items = [linkedin(1, { subscores: { function: 1 } })];
    setRunnerTestHooks({ autoLinks: false });
    await search();
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", job: SEARCH }), { timeout: 6000 });
    await quiet(300);
    expect(modes()).toEqual(["alerts"]);
  }, 20_000);

  it("a links run starts no follow-on of its own, and a hand-started scoring run starts none either", async () => {
    await search();
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 8000 });
    await quiet(300);
    expect(modes()).toEqual(["alerts", "score", "links"]);
    newRuns = [];
    await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "score", target: SEARCH });
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", find_mode: "score" }), { timeout: 6000 });
    await quiet(300);
    expect(modes()).toEqual(["score"]);
  }, 25_000);

  it("a cancelled scoring run stops the chain: no links run follows an owner's Cancel", async () => {
    r.configure({ stdout: resultJson({ result: RESULT }), sleepMs: 2500 });
    await search();
    await vi.waitFor(() => expect(modes()).toEqual(["alerts"]), { timeout: 6000 });
    const searchRun = listRuns().find((s) => s.job === SEARCH);
    expect(searchRun?.state).toBe("running");
    cancelRun({ run_id: searchRun?.run_id as string }); // the search itself is cancelled: nothing chains
    await vi.waitFor(() => expect(listRuns().every((s) => s.state !== "running")).toBe(true), { timeout: 6000 });
    await quiet(300);
    expect(modes()).toEqual(["alerts"]);
  }, 20_000);

  it("a search the panel started takes a slot for the links run, and with no slot none starts", async () => {
    process.env.JF_EXT_RUNS_PER_DAY = "1"; // the scoring run takes it
    await search("extension");
    await vi.waitFor(() => expect(modes()).toContain("score"), { timeout: 8000 });
    await vi.waitFor(() => expect(listRuns().every((s) => s.state !== "running")).toBe(true), { timeout: 8000 });
    await quiet(400);
    expect(modes()).toEqual(["alerts", "score"]);
    newRuns = [];
    resetRunnerForTests();
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local", autoScore: true, autoLinks: true });
    process.env.JF_EXT_RUNS_PER_DAY = "5"; // two more slots are left today: the scoring run and the links run
    await search("extension");
    await vi.waitFor(() => expect(modes()).toEqual(["alerts", "score", "links"]), { timeout: 10_000 });
  }, 30_000);

  it("the links run's summary counts the rows that gained a suggested link", async () => {
    onLinksFinish = () => {
      const doc = docOf(SEARCH);
      doc.items[0].apply_url_suggested = "https://co1.example/careers/1"; // what suggest-links stored while the run was going
      writeFileSync(path.join(folder(SEARCH), "candidates.json"), JSON.stringify({ run: SEARCH, mode: "alerts", via: "manager", started: null, received: 2, items: doc.items }));
    };
    await search();
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 8000 });
    expect(finishedLinks()?.find).toMatchObject({ candidates: 1, skipped: 0 });
  }, 15_000);

  it("no poll can see the entry idle between the search, its scoring run and the links run", async () => {
    r.configure({ stdout: resultJson({ result: RESULT }), sleepMs: 120 });
    const samples: boolean[] = [];
    const idleSeen: string[] = [];
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      await search();
      timer = setInterval(() => {
        if (finishedLinks()?.state === "done") return; // the chain is over: idle is right from here on
        const live = listRuns().some((s) => s.state === "running" || s.state === "queued");
        samples.push(live);
        if (!live) idleSeen.push(listRuns().map((s) => `${s.find_mode}:${s.state}`).join(","));
      }, 1); // from the moment the search runs
      await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 10_000 });
    } finally {
      clearInterval(timer);
    }
    await quiet(100);
    expect(modes()).toEqual(["alerts", "score", "links"]);
    expect(samples.length).toBeGreaterThan(50);
    expect(idleSeen, "a poll saw nothing running: these were the statuses then").toEqual([]);
  }, 20_000);
});

describe("the runner hands links.json over itself when a links run ends", () => {
  const handOvers = () => jfCalls.filter((a) => a[1] === "suggest-links");

  it("runs suggest-links for the run once it ended, before the folder is closed", async () => {
    leaveLinksFile = true;
    await search();
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 8000 });
    expect(handOvers()).toEqual([["candidates", "suggest-links", "--run", LINKS]]);
    const order = jfCalls.map((a) => a[1]);
    expect(order.indexOf("suggest-links")).toBeGreaterThan(-1);
    expect(order.indexOf("suggest-links")).toBeLessThan(order.lastIndexOf("finish"));
  }, 15_000);

  it("does nothing when the run saved no links.json, and for no other mode", async () => {
    await search();
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 8000 });
    expect(handOvers()).toEqual([]);
  }, 15_000);

  it("also hands over after an outcome that is not a clean finish (the owner cancelled the links run)", async () => {
    leaveLinksFile = true;
    r.configure({ stdout: resultJson({ result: RESULT }), sleepMs: 1200 });
    await search();
    await vi.waitFor(() => expect(listRuns().some((s) => s.find_mode === "links" && s.state === "running")).toBe(true), { timeout: 12_000 });
    cancelRun({ run_id: listRuns().find((s) => s.find_mode === "links" && s.state === "running")?.run_id as string });
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("cancelled"), { timeout: 8000 });
    expect(handOvers()).toEqual([["candidates", "suggest-links", "--run", LINKS]]);
  }, 30_000);

  it("a failing suggest-links does not stop the run from ending", async () => {
    leaveLinksFile = true;
    const base = jfCalls;
    setJfRunner(async (args) => {
      if (args[0] === "gmail-query") return { code: 0, stdout: `${QUERY}\n`, stderr: "" };
      if (args[0] === "candidates" && args[1] === "new-run") {
        newRuns.push([...args]);
        const id = IDS[modeOf(args) as keyof typeof IDS];
        mkdirSync(folder(id), { recursive: true });
        writeFileSync(path.join(folder(id), "candidates.json"), JSON.stringify({ run: id, mode: modeOf(args), via: "manager", started: null, received: 1, items: id === SEARCH ? items : [] }));
        if (id === LINKS) writeFileSync(path.join(folder(id), "links.json"), "[]");
        return { code: 0, stdout: `${id}\n`, stderr: "" };
      }
      if (args[0] === "candidates" && args[1] === "suggest-links") {
        base.push([...args]);
        throw new Error("jf cannot run");
      }
      if (args[0] === "candidates") return { code: 0, stdout: "", stderr: "" };
      return { code: 0, stdout: localData(), stderr: "" };
    });
    await search();
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 8000 });
    expect(handOvers()).toHaveLength(1);
  }, 15_000);
});

describe("the queue and the links run", () => {
  it("a queued tailor run waits for the links run, and starts at once when no links run is needed", async () => {
    r.configure({ stdout: resultJson({ result: RESULT }), sleepMs: 500 });
    await search();
    const queued = await startRun(r.cfg, "tailor", JOB);
    expect(queued, JSON.stringify(queued)).toMatchObject({ ok: true, status: { state: "queued" } });
    await vi.waitFor(() => expect(modes()).toContain("links"), { timeout: 10_000 });
    expect(getRunStatus(JOB).state).toBe("queued"); // the chain goes first
    await vi.waitFor(() => expect(finishedLinks()?.state).toBe("done"), { timeout: 10_000 });
    await vi.waitFor(() => expect(getRunStatus(JOB).state).toMatch(/running|done|failed/), { timeout: 10_000 });

    resetRunnerForTests();
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local", autoScore: true, autoLinks: true });
    newRuns = [];
    items = [linkedin(1, { subscores: { function: 1 }, apply_url_suggested: "https://a.example/1" })]; // nothing to score, nothing to look up
    await search();
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true, status: { state: "queued" } });
    await vi.waitFor(() => expect(getRunStatus(JOB).state).toMatch(/running|done|failed/), { timeout: 10_000 });
    expect(modes()).toEqual(["alerts"]);
  }, 40_000);
});
