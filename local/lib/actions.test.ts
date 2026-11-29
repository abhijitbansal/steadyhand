import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ActionError, buildArgs, loadEnums, resetEnumsCache, runAction, runJfWrite, type ActionRequest, type Enums } from "./actions";
import { getData, resetDataCache } from "./data";
import { loadGitStatus, resetGitStatusCache } from "./git-route";
import { setJfRunner, type JfResult } from "./jf";
import { outcomeFor } from "./outcome";

const ENUMS: Enums = {
  statuses: ["discovered", "pursue", "tailored", "applied", "interviewing", "rejected"],
  channels: ["email", "linkedin", "ats-form", "phone"],
  apply_methods: ["easy-apply", "ats", "referral", "recruiter", "email"],
};
const JOB = "2026-10-21-acme-vp-engineering";

const reject = (req: ActionRequest | Record<string, unknown>) =>
  expect(() => buildArgs(req as ActionRequest, ENUMS)).toThrow(ActionError);

describe("buildArgs", () => {
  it("buildArgs rejects traversal in job ref", () => {
    for (const job of ["../etc/passwd", "2026-10-21-a/../b", "2026-10-21-", "x", "-2026-10-21-a", "2026-10-21-A", "2026-10-21-a b", `${JOB}\n`, `2026-10-21-${"a".repeat(121)}`, ""]) {
      reject({ action: "set-status", job, status: "pursue" });
    }
  });

  it("rejects unknown status", () => {
    reject({ action: "set-status", job: JOB, status: "hired" });
    reject({ action: "set-status", job: JOB, status: "--field" });
  });

  it("rejects unknown apply method, channel and direction", () => {
    reject({ action: "set-status", job: JOB, status: "applied", applyMethod: "carrier-pigeon" });
    const msg = { action: "add-message", job: JOB, direction: "out", channel: "email", counterpart: "A", subject: "s", body: "b", date: "2026-10-21" };
    reject({ ...msg, channel: "fax" });
    reject({ ...msg, direction: "sideways" });
  });

  it("rejects NUL and oversize text", () => {
    const msg = { action: "add-message", job: JOB, direction: "out", channel: "email", counterpart: "A", subject: "s", body: "b", date: "2026-10-21" };
    reject({ ...msg, body: "a\0b" });
    reject({ ...msg, subject: "a\0b" });
    reject({ ...msg, counterpart: "a\0b" });
    reject({ ...msg, body: "x".repeat(20_001) });
    expect(() => buildArgs({ ...msg, body: "x".repeat(20_000) } as ActionRequest, ENUMS)).not.toThrow();
    reject({ action: "update-next-action", job: JOB, nextAction: "x".repeat(20_001), due: "2026-10-30" });
    reject({ action: "update-next-action", job: JOB, nextAction: "a\0b", due: "2026-10-30" });
  });

  it("rejects line breaks in single-line fields", () => {
    reject({ action: "update-next-action", job: JOB, nextAction: "a\nb", due: "2026-10-30" });
    reject({ action: "add-message", job: JOB, direction: "in", channel: "email", counterpart: "A\nB", subject: "s", body: "b", date: "2026-10-21" });
    reject({ action: "add-message", job: JOB, direction: "in", channel: "email", counterpart: "A", subject: "s\r", body: "b", date: "2026-10-21" });
  });

  it("rejects Unicode line separators and control characters in single-line fields", () => {
    for (const bad of ["a\u2028b", "a\u2029b", "a\u0085b", "a\u000bb", "a\u000cb", "a\u001bb[31m", "a\u007fb", "a\u202eb", "a\u2066b", "a\tb"]) {
      reject({ action: "update-next-action", job: JOB, nextAction: bad, due: "2026-10-30" });
      reject({ action: "add-message", job: JOB, direction: "in", channel: "email", counterpart: bad, subject: "s", body: "b", date: "2026-10-21" });
      reject({ action: "add-message", job: JOB, direction: "in", channel: "email", counterpart: "A", subject: bad, body: "b", date: "2026-10-21" });
    }
  });

  it("still allows multi-line text in the message body", () => {
    const msg = { action: "add-message", job: JOB, direction: "in", channel: "email", counterpart: "A", subject: "s", date: "2026-10-21" };
    expect(() => buildArgs({ ...msg, body: "line1\r\nline2\n\ttabbed\u2028sep" } as ActionRequest, ENUMS)).not.toThrow();
  });

  it("rejects empty required text and non-string values", () => {
    reject({ action: "update-next-action", job: JOB, nextAction: "", due: "2026-10-30" });
    reject({ action: "update-next-action", job: JOB, nextAction: 5, due: "2026-10-30" });
    reject({ action: "add-message", job: JOB, direction: "in", channel: "email", counterpart: "", subject: "s", body: "b", date: "2026-10-21" });
  });

  it("rejects bad dates", () => {
    for (const due of ["2026-13-01", "2026-02-30", "26-10-21", "2026-10-21T00:00", "tomorrow", ""]) {
      reject({ action: "update-next-action", job: JOB, nextAction: "x", due });
    }
    reject({ action: "add-message", job: JOB, direction: "in", channel: "email", counterpart: "A", subject: "s", body: "b", date: "2026-02-30" });
  });

  it("rejects non-http(s) and malformed urls", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,x", "ftp://x.test/a", "//x.test", "/relative", "https://", "https://a b.test", "https://x.test/\0"]) {
      reject({ action: "bind-apply-url", job: JOB, url });
    }
    reject({ action: "bind-apply-url", job: JOB, url: "https://x.test/" + "a".repeat(3000) });
  });

  it("rejects urls with userinfo and normalises the rest", () => {
    reject({ action: "bind-apply-url", job: JOB, url: "https://user:pass@ats.example/jobs/1" });
    reject({ action: "bind-apply-url", job: JOB, url: "https://user@ats.example/jobs/1" });
    expect(buildArgs({ action: "bind-apply-url", job: JOB, url: "HTTPS://Ats.Example/jobs/1?a=b=c" }, ENUMS).args).toEqual([
      "update", JOB, "--field", "apply_url=https://ats.example/jobs/1?a=b=c",
    ]);
  });

  it("rejects unknown actions and extra shapes", () => {
    reject({ action: "delete-everything", job: JOB });
    reject({ action: "__proto__", job: JOB });
    reject({ job: JOB });
    reject(null as never);
  });

  it("maps set-status to argv", () => {
    expect(buildArgs({ action: "set-status", job: JOB, status: "pursue" }, ENUMS)).toEqual({ args: ["set-status", JOB, "pursue"] });
    expect(buildArgs({ action: "set-status", job: JOB, status: "applied", applyMethod: "ats" }, ENUMS)).toEqual({
      args: ["set-status", JOB, "applied", "--field", "apply_method=ats"],
    });
  });

  it("set-status carries an optional one-line note", () => {
    expect(buildArgs({ action: "set-status", job: JOB, status: "pursue", note: "Spoke with Dana" }, ENUMS).args).toEqual(["set-status", JOB, "pursue", "--note=Spoke with Dana"]);
    // a value that starts with "--" stays one argv item
    expect(buildArgs({ action: "set-status", job: JOB, status: "pursue", note: "--field x" }, ENUMS).args).toEqual(["set-status", JOB, "pursue", "--note=--field x"]);
    expect(buildArgs({ action: "set-status", job: JOB, status: "applied", applyMethod: "ats", note: "n" }, ENUMS).args).toEqual([
      "set-status", JOB, "applied", "--field", "apply_method=ats", "--note=n",
    ]);
    // blank is left out; two lines, too long, or not text is refused
    expect(buildArgs({ action: "set-status", job: JOB, status: "pursue", note: "   " }, ENUMS).args).toEqual(["set-status", JOB, "pursue"]);
    reject({ action: "set-status", job: JOB, status: "pursue", note: "two\nlines" });
    reject({ action: "set-status", job: JOB, status: "pursue", note: "x".repeat(301) });
    reject({ action: "set-status", job: JOB, status: "pursue", note: 5 });
  });

  it("maps update-next-action to update --next-action --due", () => {
    expect(buildArgs({ action: "update-next-action", job: JOB, nextAction: "Email recruiter", due: "2026-10-30" }, ENUMS)).toEqual({
      args: ["update", JOB, "--next-action=Email recruiter", "--due=2026-10-30"],
    });
  });

  it("mark-followed-up builds the followed-up command, not update", () => {
    // regression: both buttons of the reminder form built the same `update` argv, so Mark followed up only saved the text
    expect(buildArgs({ action: "mark-followed-up", job: JOB, due: "2026-11-05" }, ENUMS)).toEqual({
      args: ["followed-up", JOB, "--next-due", "2026-11-05"],
    });
    expect(buildArgs({ action: "mark-followed-up", job: JOB, due: "2026-11-05", note: "Emailed Dana" }, ENUMS).args).toEqual([
      "followed-up", JOB, "--next-due", "2026-11-05", "--note=Emailed Dana",
    ]);
    // an old client still sending the reminder text changes nothing: followed-up keeps the stored text
    expect(buildArgs({ action: "mark-followed-up", job: JOB, nextAction: "ignored", due: "2026-11-05" } as ActionRequest, ENUMS).args).toEqual(["followed-up", JOB, "--next-due", "2026-11-05"]);
  });

  it("mark-followed-up needs a real ISO date and a one-line note of at most 300 characters; a blank note is left out", () => {
    reject({ action: "mark-followed-up", job: JOB, due: "next week" });
    reject({ action: "mark-followed-up", job: JOB, due: "2026-02-30" });
    reject({ action: "mark-followed-up", job: JOB });
    reject({ action: "mark-followed-up", job: JOB, due: "2026-11-05", note: "two\nlines" });
    reject({ action: "mark-followed-up", job: JOB, due: "2026-11-05", note: "x".repeat(301) });
    reject({ action: "mark-followed-up", job: JOB, due: "2026-11-05", note: 5 });
    expect(buildArgs({ action: "mark-followed-up", job: JOB, due: "2026-11-05", note: "   " }, ENUMS).args).toEqual(["followed-up", JOB, "--next-due", "2026-11-05"]);
  });

  it("dismiss requires a one-line reason and builds jf dismiss", () => {
    expect(buildArgs({ action: "dismiss", job: JOB, reason: "Recruiter told me it is closed" }, ENUMS)).toEqual({
      args: ["dismiss", JOB, "--reason=Recruiter told me it is closed"],
    });
    reject({ action: "dismiss", job: JOB });
    reject({ action: "dismiss", job: JOB, reason: "" });
    reject({ action: "dismiss", job: JOB, reason: "   " });
    reject({ action: "dismiss", job: JOB, reason: "two\nlines" });
    reject({ action: "dismiss", job: JOB, reason: "x".repeat(301) });
    reject({ action: "dismiss", job: JOB, reason: 7 });
    // a reason that starts with a dash stays one value of the flag, never a second flag
    const { args } = buildArgs({ action: "dismiss", job: JOB, reason: "--note x" }, ENUMS);
    expect(args).toEqual(["dismiss", JOB, "--reason=--note x"]);
  });

  it("snooze needs an ISO date and builds jf snooze --to", () => {
    expect(buildArgs({ action: "snooze", job: JOB, to: "2026-11-02" }, ENUMS)).toEqual({ args: ["snooze", JOB, "--to", "2026-11-02"] });
    expect(buildArgs({ action: "snooze", job: JOB, to: "2026-11-02", reason: "After the holiday" }, ENUMS).args).toEqual([
      "snooze", JOB, "--to", "2026-11-02", "--reason=After the holiday",
    ]);
    reject({ action: "snooze", job: JOB });
    reject({ action: "snooze", job: JOB, to: "tomorrow" });
    reject({ action: "snooze", job: JOB, to: "2026-13-01" });
    reject({ action: "snooze", job: JOB, to: "2026-11-02", reason: "a\u2028b" });
    reject({ action: "snooze", job: JOB, to: "2026-11-02", reason: "x".repeat(301) });
    expect(buildArgs({ action: "snooze", job: JOB, to: "2026-11-02", reason: "" }, ENUMS).args).toEqual(["snooze", JOB, "--to", "2026-11-02"]);
  });

  it("undo-history needs a non-negative integer ref and builds jf undo <job> <index>", () => {
    expect(buildArgs({ action: "undo-history", job: JOB, ref: 0 }, ENUMS)).toEqual({ args: ["undo", JOB, "0"] });
    expect(buildArgs({ action: "undo-history", job: JOB, ref: 12 }, ENUMS)).toEqual({ args: ["undo", JOB, "12"] });
    for (const ref of [-1, 1.5, NaN, Infinity, "3", "-1", null, undefined, 2 ** 53, [1], {}]) reject({ action: "undo-history", job: JOB, ref });
  });

  it("keeps a leading dash in user text from being parsed as a flag", () => {
    const { args } = buildArgs({ action: "update-next-action", job: JOB, nextAction: "--field x=y", due: "2026-10-30" }, ENUMS);
    expect(args).toContain("--next-action=--field x=y");
    expect(args.filter((a) => a === "--field")).toEqual([]);
  });

  it("maps add-message with the body on stdin, never in argv", () => {
    const body = "Hello\nsecond line with `backticks` and $(x)";
    const built = buildArgs(
      { action: "add-message", job: JOB, direction: "out", channel: "email", counterpart: "Dana Recruiter", subject: "Thanks", body, date: "2026-10-21" },
      ENUMS,
    );
    expect(built.stdin).toBe(body);
    expect(built.args).toEqual([
      "add-message", JOB, "--direction", "out", "--channel", "email", "--date", "2026-10-21",
      "--counterpart=Dana Recruiter", "--subject=Thanks", "--body-file", "-",
    ]);
    expect(built.args.join("\n")).not.toContain("backticks");
  });

  it("maps bind-apply-url to update --field apply_url", () => {
    expect(buildArgs({ action: "bind-apply-url", job: JOB, url: "https://boards.greenhouse.io/acme/jobs/1" }, ENUMS)).toEqual({
      args: ["update", JOB, "--field", "apply_url=https://boards.greenhouse.io/acme/jobs/1"],
    });
  });

  it("bind-apply-url carries the source: the panel's door may say extension, the manager's door only owner", () => {
    const url = "https://boards.greenhouse.io/acme/jobs/1";
    expect(buildArgs({ action: "bind-apply-url", job: JOB, url, source: "extension" }, ENUMS, "panel").args).toEqual([
      "update", JOB, "--field", `apply_url=${url}`, "--field", "apply_url_source=extension",
    ]);
    expect(buildArgs({ action: "bind-apply-url", job: JOB, url, source: "owner" }, ENUMS).args.at(-1)).toBe("apply_url_source=owner");
    expect(buildArgs({ action: "bind-apply-url", job: JOB, url, source: "owner" }, ENUMS, "panel").args.at(-1)).toBe("apply_url_source=owner");
    for (const via of ["manager", "panel"] as const) {
      for (const source of ["posting", "search", "submission", "guess", "", "owner\n", 5, null]) {
        expect(() => buildArgs({ action: "bind-apply-url", job: JOB, url, source } as unknown as ActionRequest, ENUMS, via)).toThrow(ActionError);
      }
    }
  });

  it("the manager's own door (the UI action route) refuses source extension: only the panel's door may claim it", () => {
    const url = "https://boards.greenhouse.io/acme/jobs/1";
    reject({ action: "bind-apply-url", job: JOB, url, source: "extension" });
    expect(() => buildArgs({ action: "bind-apply-url", job: JOB, url, source: "extension" }, ENUMS, "manager")).toThrow(ActionError);
  });

  it("every bind through the panel's door drops token-like query items and keeps job ids, whatever source it names; the manager's own door keeps the url as typed", () => {
    const secret = "abcdefghijklmnopqrstuvwxyz0123456789";
    const uuid = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";
    const url = `https://boards.example.test/acme/jobs/1?gh_jid=101&token=${secret}&jid=${uuid}&team=eng&sig=${secret}&jobId=JR-0012345678901234567#/apply?code=${secret}`;
    const clean = `apply_url=https://boards.example.test/acme/jobs/1?gh_jid=101&jid=${uuid}&team=eng&jobId=JR-0012345678901234567#/apply`;
    const saved = (source: string | undefined, via: "panel" | "manager") =>
      buildArgs({ action: "bind-apply-url", job: JOB, url, ...(source === undefined ? {} : { source }) } as ActionRequest, ENUMS, via).args[3];
    for (const source of ["extension", "owner", undefined]) { // undefined: the manual pick in the panel sends no source
      expect(saved(source, "panel"), String(source)).toBe(clean);
      expect(saved(source, "panel")).not.toContain(secret);
    }
    expect(saved("owner", "manager")).toBe(`apply_url=${url}`);
    expect(saved(undefined, "manager")).toBe(`apply_url=${url}`);
    expect(buildArgs({ action: "bind-apply-url", job: JOB, url: `https://boards.example.test/a?${secret}`, source: "extension" } as ActionRequest, ENUMS, "panel").args[3])
      .toBe("apply_url=https://boards.example.test/a");
  });

  it("never returns a shell string", () => {
    const built = buildArgs({ action: "set-status", job: JOB, status: "pursue" }, ENUMS);
    expect(Array.isArray(built.args)).toBe(true);
    for (const arg of built.args) expect(typeof arg).toBe("string");
    expect(typeof built).toBe("object");
  });
});

describe("runAction", () => {
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
  });
  let root: string;
  const PREFIX_OF_JOB = "2026-10-21-acme";
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "jf-actions-"));
    mkdirSync(path.join(root, "tracker", "jobs", JOB), { recursive: true });
    writeFileSync(path.join(root, "tracker", "jobs", JOB, "job.md"), "---\n---\n");
    // a folder without job.md is not a job
    mkdirSync(path.join(root, "tracker", "jobs", "2026-10-21-empty-folder"), { recursive: true });
    Object.assign(process.env, { JF_ROOT: root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: "t", JF_LOCAL_PAIR_TOKEN_FILE: "/x", JF_LOCAL_REPO: root });
  });

  const ok = (stdout = "", stderr = ""): JfResult => ({ code: 0, stdout, stderr });
  const enumsJson = JSON.stringify({ generated_at: "2026-10-21T00:00:00Z", enums: ENUMS, contacts: [], bank: [], candidates: [], ignored: [], jobs: [{ id: JOB, company: "Acme", apply_url_suggested: null }] });

  function recorder(overrides: Record<string, JfResult> = {}) {
    const calls: { args: readonly string[]; stdin?: string; via?: string }[] = [];
    setJfRunner(async (args, opts) => {
      calls.push({ args, stdin: opts?.stdin, via: opts?.via });
      const key = args[0];
      return overrides[key] ?? (key === "local-data" ? ok(enumsJson) : key === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`));
    });
    return calls;
  }

  it("runs the write, then validate, then index", async () => {
    const calls = recorder();
    const res = await runAction({ action: "set-status", job: JOB, status: "pursue" });
    expect(res).toEqual({ ok: true, lines: [JOB, "0 problem(s)"], validate: 0 });
    expect(calls.map((c) => c.args[0]).filter((a) => a !== "local-data")).toEqual(["set-status", "validate", "index"]);
  });

  it("a successful write drops the cached git status and the cached job data, so the next read sees the change; a failed write leaves them", async () => {
    const reads = { git: 0, data: 0 };
    const status = JSON.stringify({ branch: "jobs/x", detached: false, upstream: null, ahead: 0, behind: 0, changed: [] });
    let writeCode = 0;
    setJfRunner(async (args) => {
      if (args[0] === "git") { reads.git += 1; return ok(status); }
      if (args[0] === "local-data") { reads.data += 1; return ok(enumsJson); }
      if (args[0] === "set-status") return { code: writeCode, stdout: `${JOB}\n`, stderr: writeCode === 0 ? "" : "error: refused" };
      return args[0] === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`);
    });
    resetDataCache();
    resetGitStatusCache();
    await loadEnums();
    await loadGitStatus();
    await getData();
    await loadGitStatus();
    await getData();
    expect(reads).toEqual({ git: 1, data: 2 }); // data: the enums load and one cached getData
    writeCode = 2;
    await runAction({ action: "set-status", job: JOB, status: "pursue" });
    await loadGitStatus();
    await getData();
    expect(reads).toEqual({ git: 1, data: 2 }); // a failed write changed nothing: both still cached
    writeCode = 0;
    await runAction({ action: "set-status", job: JOB, status: "pursue" });
    await loadGitStatus();
    await getData();
    expect(reads).toEqual({ git: 2, data: 3 });
  });

  it("runs the write as the manager by default and as the caller's door when asked; reads carry no door", async () => {
    const calls = recorder();
    await runAction({ action: "dismiss", job: JOB, reason: "closed" });
    await runAction({ action: "dismiss", job: JOB, reason: "closed" }, undefined, "panel");
    const writes = calls.filter((c) => c.args[0] === "dismiss");
    expect(writes.map((c) => c.via)).toEqual(["manager", "panel"]);
    expect(calls.filter((c) => ["validate", "index", "local-data"].includes(String(c.args[0]))).every((c) => c.via === undefined)).toBe(true);
  });

  it("a reason that holds a money amount is saved as typed, never echoed back, and masked if jf's error repeats it", async () => {
    const calls = recorder();
    const res = await runAction({ action: "dismiss", job: JOB, reason: "they asked for 1,000,000 and offered 180k" });
    expect(calls.find((c) => c.args[0] === "dismiss")?.args).toContain("--reason=they asked for 1,000,000 and offered 180k");
    expect(res.ok).toBe(true);
    expect(res.lines.join("\n")).not.toContain("1,000,000");
    recorder({ dismiss: { code: 2, stdout: "", stderr: "error: reason 'they asked for 1,000,000' refused" } });
    const bad = await runAction({ action: "dismiss", job: JOB, reason: "they asked for 1,000,000" });
    expect(bad.ok).toBe(false);
    expect(bad.lines.join("\n")).not.toContain("1,000,000");
  });

  it("confirm-suggested-link copies the stored suggestion and clears it; the request carries no url", async () => {
    const stored = "https://careers.example.com/apply/3?gh_jid=7";
    const calls: { args: readonly string[]; via?: string }[] = [];
    setJfRunner(async (args, opts) => {
      calls.push({ args, via: opts?.via });
      if (args[0] === "local-data") return ok(JSON.stringify({ generated_at: "2026-10-21T00:00:00Z", enums: ENUMS, contacts: [], bank: [], candidates: [], ignored: [], jobs: [{ id: JOB, company: "Acme", apply_url_suggested: stored }] }));
      return args[0] === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`);
    });
    resetDataCache();
    // a url the page tries to send is ignored: the value comes from the stored suggestion
    const res = await runAction({ action: "confirm-suggested-link", job: JOB, url: "https://evil.example/x", suggested: "https://evil.example/y" } as ActionRequest);
    expect(res.ok).toBe(true);
    expect(calls.find((c) => c.args[0] === "update")?.args).toEqual([
      "update", JOB, "--field", `apply_url=${stored}`, "--field", "apply_url_source=search", "--field", "apply_url_suggested=",
    ]);
    expect(JSON.stringify(calls.map((c) => c.args))).not.toContain("evil.example");
  });

  it("confirm-suggested-link refuses when the job has no stored suggestion, and writes nothing", async () => {
    const calls = recorder();
    resetDataCache();
    await expect(runAction({ action: "confirm-suggested-link", job: JOB })).rejects.toThrow("no suggested link");
    expect(calls.map((c) => c.args[0])).not.toContain("update");
  });

  it("buildArgs on confirm-suggested-link without a server-read suggestion is refused", () => {
    reject({ action: "confirm-suggested-link", job: JOB });
    reject({ action: "confirm-suggested-link", job: JOB, suggested: "javascript:alert(1)" });
  });

  it("confirm-suggested-link takes an https suggestion only, like `jf candidates accept`: an old http one is refused and writes nothing", async () => {
    reject({ action: "confirm-suggested-link", job: JOB, suggested: "http://careers.example.com/apply/3" });
    const calls: { args: readonly string[] }[] = [];
    setJfRunner(async (args) => {
      calls.push({ args });
      if (args[0] === "local-data") return ok(JSON.stringify({ generated_at: "2026-10-21T00:00:00Z", enums: ENUMS, contacts: [], bank: [], candidates: [], ignored: [], jobs: [{ id: JOB, company: "Acme", apply_url_suggested: "http://careers.example.com/apply/3" }] }));
      return ok(`${JOB}\n`);
    });
    resetDataCache();
    await expect(runAction({ action: "confirm-suggested-link", job: JOB })).rejects.toThrow("https");
    expect(calls.map((c) => c.args[0])).not.toContain("update");
  });

  it("passes the add-message body on stdin", async () => {
    const calls = recorder();
    await runAction({ action: "add-message", job: JOB, direction: "in", channel: "email", counterpart: "A", subject: "s", body: "secret body", date: "2026-10-21" });
    const write = calls.find((c) => c.args[0] === "add-message");
    expect(write?.stdin).toBe("secret body");
    expect(JSON.stringify(calls.map((c) => c.args))).not.toContain("secret body");
  });

  it("does not run validate or index when the write fails, and never forwards raw stderr", async () => {
    const calls = recorder({ "set-status": { code: 2, stdout: "", stderr: "ValueError: bad value: '100000' in /Users/x/profile/private-comp.md" } });
    const res = await runAction({ action: "set-status", job: JOB, status: "pursue" });
    expect(res.ok).toBe(false);
    expect(res.validate).toBe(-1);
    expect(res.lines.join("\n")).not.toContain("100000");
    expect(calls.map((c) => c.args[0])).not.toContain("validate");
    expect(calls.map((c) => c.args[0])).not.toContain("index");
  });

  it("reports validate findings without failing the write", async () => {
    recorder({ validate: { code: 1, stdout: "tracker/jobs/x: needs thing\n1 problem(s)\n", stderr: "" } });
    const res = await runAction({ action: "set-status", job: JOB, status: "pursue" });
    expect(res.ok).toBe(true);
    expect(res.validate).toBe(1);
    expect(res.lines).toEqual([JOB, "tracker/jobs/x: details withheld here; run `uv run jf validate`", "1 problem(s)"]);
  });

  it("runJfWrite with index false runs jf and validate but not index; with index left on it runs all three", async () => {
    const calls = recorder();
    const res = await runJfWrite(["bank", "remove", "--", "street"], "manager", { index: false });
    expect(res).toEqual({ ok: true, lines: [JOB, "0 problem(s)"], validate: 0 });
    expect(calls.map((c) => c.args[0])).toEqual(["bank", "validate"]);
    expect(calls[0].via).toBe("manager");
    calls.length = 0;
    await runJfWrite(["set-status", JOB, "pursue"], "panel");
    expect(calls.map((c) => c.args[0])).toEqual(["set-status", "validate", "index"]);
    expect(calls[0].via).toBe("panel");
  });

  it("runJfWrite waits its turn behind runAction and never validates after a failed write", async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setJfRunner(async (args) => {
      order.push(`start:${args[0]}`);
      if (args[0] === "bank") await gate;
      order.push(`end:${args[0]}`);
      return args[0] === "validate" ? ok("0 problem(s)\n") : ok(args[0] === "local-data" ? enumsJson : `${JOB}\n`);
    });
    await loadEnums();
    order.length = 0;
    const first = runJfWrite(["bank", "remove", "--", "street"], "manager", { index: false });
    const second = runAction({ action: "set-status", job: JOB, status: "pursue" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(["start:bank"]); // the second write waits for the first
    release();
    await Promise.all([first, second]);
    expect(order.indexOf("start:set-status")).toBeGreaterThan(order.indexOf("end:validate"));
    const failing = recorder({ bank: { code: 2, stdout: "", stderr: "error: nope" } });
    const failed = await runJfWrite(["bank", "remove", "--", "street"], "manager", { index: false });
    expect(failed).toEqual({ ok: false, lines: ["error: nope"], validate: -1 });
    expect(failing.map((c) => c.args[0])).toEqual(["bank"]);
  });

  it("is not ok when index fails", async () => {
    recorder({ index: { code: 2, stdout: "", stderr: "boom" } });
    expect((await runAction({ action: "set-status", job: JOB, status: "pursue" })).ok).toBe(false);
  });

  it("rejects an invalid request before running any write", async () => {
    const calls = recorder();
    await expect(runAction({ action: "set-status", job: "../x", status: "pursue" })).rejects.toThrow(ActionError);
    expect(calls.map((c) => c.args[0])).not.toContain("set-status");
  });

  it("requires an exact job folder: a strict prefix of a real job id is rejected and nothing is written", async () => {
    const calls = recorder();
    expect(JOB.startsWith(PREFIX_OF_JOB)).toBe(true);
    for (const job of [PREFIX_OF_JOB, "2026-10-21-acme-vp", "2026-10-21-empty-folder", "2026-10-21-nonexistent"]) {
      await expect(runAction({ action: "set-status", job, status: "pursue" })).rejects.toThrow("job not found");
      await expect(
        runAction({ action: "add-message", job, direction: "in", channel: "email", counterpart: "A", subject: "s", body: "b", date: "2026-10-21" }),
      ).rejects.toThrow(ActionError);
    }
    expect(calls.map((c) => c.args[0]).filter((a) => a !== "local-data")).toEqual([]);
  });

  it("masks long numbers and tokens in jf stdout lines before returning them", async () => {
    recorder({ "set-status": ok(`${JOB}\nset base 185000 token Zm9vYmFyYmF6cXV4X3Rva2VuLWFiYw\n`) });
    const res = await runAction({ action: "set-status", job: JOB, status: "pursue" });
    expect(res.lines.join("\n")).not.toContain("185000");
    expect(res.lines.join("\n")).not.toContain("Zm9vYmFy");
    expect(res.lines[0]).toBe(JOB);
  });

  it("still reports the write as saved when validate rejects", async () => {
    setJfRunner(async (args) => {
      if (args[0] === "local-data") return ok(enumsJson);
      if (args[0] === "validate") throw new Error("jf timed out");
      return ok(`${JOB}\n`);
    });
    const res = await runAction({ action: "set-status", job: JOB, status: "pursue" });
    expect(res.ok).toBe(true);
    expect(res.validate).toBe(-1);
    expect(res.lines.at(-1)).toMatch(/write saved/i);
  });

  it("still reports the write as saved when index rejects", async () => {
    setJfRunner(async (args) => {
      if (args[0] === "local-data") return ok(enumsJson);
      if (args[0] === "index") throw new Error("spawn failed");
      return args[0] === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`);
    });
    const res = await runAction({ action: "set-status", job: JOB, status: "pursue" });
    expect(res.ok).toBe(true);
    expect(res.lines.at(-1)).toMatch(/write saved/i);
  });

  it("fails closed when the enums cannot be loaded", async () => {
    setJfRunner(async () => ({ code: 2, stdout: "", stderr: "x" }));
    await expect(runAction({ action: "set-status", job: JOB, status: "pursue" })).rejects.toThrow(ActionError);
  });
});

describe("tailor-finalize (Approve documents)", () => {
  const BUNDLE = JSON.stringify({
    generated_at: "2026-10-25T00:00:00+00:00", enums: ENUMS, site_url: null, contacts: [], bank: [], candidates: [], ignored: [],
    jobs: [{ id: JOB, company: "Acme AI", status: "pursue", link_token: null }],
  });
  let root: string;
  beforeEach(() => {
    resetDataCache();
    root = mkdtempSync(path.join(tmpdir(), "jf-finalize-"));
    mkdirSync(path.join(root, "tracker", "jobs", JOB), { recursive: true });
    writeFileSync(path.join(root, "tracker", "jobs", JOB, "job.md"), "---\n---\n");
    Object.assign(process.env, { JF_ROOT: root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: "t", JF_LOCAL_PAIR_TOKEN_FILE: "/x", JF_LOCAL_REPO: root });
  });
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
    resetDataCache();
  });

  it("maps to jf tailor-finalize with the alias as a single --alias=value argument", () => {
    expect(buildArgs({ action: "tailor-finalize", job: JOB, alias: "Acme AI" }, ENUMS).args).toEqual(["tailor-finalize", JOB, "--alias=Acme AI"]);
  });

  it("rejects a missing, multi-line or non-text alias", () => {
    reject({ action: "tailor-finalize", job: JOB });
    reject({ action: "tailor-finalize", job: JOB, alias: "A\nB" });
    reject({ action: "tailor-finalize", job: JOB, alias: 5 });
    reject({ action: "tailor-finalize", job: "../x", alias: "A" });
  });

  it("uses the job's own company as the alias whatever the page sent, and allows a long render", async () => {
    const calls: { args: readonly string[]; timeoutMs?: number }[] = [];
    setJfRunner(async (args, opts) => {
      calls.push({ args, timeoutMs: opts?.timeoutMs });
      const key = args[0];
      return { code: 0, stdout: key === "local-data" ? BUNDLE : key === "validate" ? "0 problem(s)\n" : `tailored: ${JOB}\n`, stderr: "" };
    });
    const result = await runAction({ action: "tailor-finalize", job: JOB, alias: "Evil Corp" });
    expect(result.ok).toBe(true);
    const write = calls.find((c) => c.args[0] === "tailor-finalize");
    expect(write?.args).toEqual(["tailor-finalize", JOB, "--alias=Acme AI"]);
    expect(write?.timeoutMs).toBeGreaterThan(60_000);
    expect(calls.map((c) => c.args[0]).filter((a) => a !== "local-data")).toEqual(["tailor-finalize", "validate", "index"]);
  });

  it("never puts the case-study token on a line that reaches the page", async () => {
    setJfRunner(async (args) => ({
      code: 0,
      stdout: args[0] === "local-data" ? BUNDLE : args[0] === "validate" ? "0 problem(s)\n" : "tailored: x\nlink: https://build.example/c/abcdefghijklmnopqrstuvwx\n",
      stderr: "",
    }));
    const result = await runAction({ action: "tailor-finalize", job: JOB });
    expect(JSON.stringify(result)).not.toContain("abcdefghijklmnopqrstuvwx");
  });

  // What `jf tailor-finalize` prints when a guard or comp hit appears only after the link was minted: exit 0, notes first on stdout.
  const FINALIZE_STDOUT = [
    "note: after the link was added, resume.md: line 3: dollar amount not in fact sheet",
    "note: after the link was added, compensation value found in cover.md",
    `tailored: ${JOB}`, "link: https://build.example/c/abcdefghijklmnopqrstuvwx", "pdf: Jordan-Example-Resume-AcmeAI.pdf",
    "cover: Jordan-Example-Cover-Letter-AcmeAI.txt", `git add tracker/jobs/${JOB} tracker/links.yaml tracker/INDEX.md`, "0 problem(s)",
  ].join("\n") + "\n";

  it("surfaces the post-mint note lines to the page, masked, ahead of the result lines, and the page shows a warning", async () => {
    setJfRunner(async (args) => ({
      code: 0, stdout: args[0] === "local-data" ? BUNDLE : args[0] === "validate" ? "0 problem(s)\n" : args[0] === "index" ? "" : FINALIZE_STDOUT, stderr: "",
    }));
    const result = await runAction({ action: "tailor-finalize", job: JOB });
    expect(result.ok).toBe(true);
    expect(result.lines[0]).toMatch(/^note: after the link was added, resume\.md: line .*dollar amount not in fact sheet$/);
    expect(result.lines[1]).toBe("note: after the link was added, compensation value found in cover.md");
    expect(result.lines.join("\n")).toContain("compensation value found in cover.md");
    expect(result.lines.join("\n")).toContain("tailored:");
    expect(result.lines.join("\n")).toContain("cover:"); // the sixth line: two notes must not push the result lines off the page
    expect(JSON.stringify(result)).not.toContain("abcdefghijklmnopqrstuvwx");
    expect(outcomeFor(200, result).tone).toBe("warn");
  });

  it("keeps the five-line cap for every other action", async () => {
    setJfRunner(async (args) => ({
      code: 0, stdout: args[0] === "local-data" ? JSON.stringify({ enums: ENUMS, jobs: [], contacts: [], bank: [], candidates: [], ignored: [] }) : args[0] === "validate" ? "0 problem(s)\n" : "a\nb\nc\nd\ne\nf\ng\n", stderr: "",
    }));
    const result = await runAction({ action: "set-status", job: JOB, status: "pursue" });
    expect(result.lines.filter((line) => /^[a-g]$/.test(line))).toHaveLength(5);
  });

  it("is a not-found error for a job the data does not list", async () => {
    setJfRunner(async () => ({ code: 0, stdout: BUNDLE.replace(JOB, "2026-10-21-other-job"), stderr: "" }));
    await expect(runAction({ action: "tailor-finalize", job: JOB })).rejects.toThrow("job not found");
  });
});

describe("add-comment", () => {
  it("sends the comment on stdin, never in argv, keeping its lines", () => {
    expect(buildArgs({ action: "add-comment", job: JOB, note: "Call went well.\nNext: send deck." } as ActionRequest, ENUMS))
      .toEqual({ args: ["comment", JOB, "--note-file", "-"], stdin: "Call went well.\nNext: send deck." });
  });

  it("refuses a blank, oversize or non-text comment", () => {
    expect(() => buildArgs({ action: "add-comment", job: JOB, note: "  \n " } as ActionRequest, ENUMS)).toThrow("note is required");
    expect(() => buildArgs({ action: "add-comment", job: JOB, note: "x".repeat(2001) } as ActionRequest, ENUMS)).toThrow("note is too long");
    reject({ action: "add-comment", job: JOB, note: 5 });
    reject({ action: "add-comment", job: JOB, note: "a\0b" });
  });
});
