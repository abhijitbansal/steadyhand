import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runAction } from "./actions";
import { resetDataCache } from "./data";
import { DRAFT_COMPLETE } from "./documents-copy";
import { APPROVE_LOG } from "./ext-ledger";
import { handleExtApprove, handleExtRun } from "./ext-run";
import { ctx, drafted, fakeJf, FINALIZE_OUT, post, useExtRunRig } from "./ext-run-support";
import { setJfRunner } from "./jf";
import { runLogDir } from "./runner";
import { JOB, localData, resultJson, settled } from "./runner-test-support";

useExtRunRig();

const approve = () => handleExtApprove(post("/api/ext/approve", { job: JOB, confirm: true }), ctx.r.cfg);
const approveLog = () => path.join(runLogDir(ctx.r.cfg), APPROVE_LOG);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A jf whose finalize takes a while and then moves the job to tailored, like the real one. */
function slowFinalize(ms: number) {
  let status = "pursue";
  setJfRunner(async (args) => {
    if (args[0] === "tailor-finalize") {
      ctx.finalizeCalls.push([...args]);
      await sleep(ms);
      status = "tailored";
      resetDataCache();
      return { code: 0, stdout: FINALIZE_OUT, stderr: "" };
    }
    if (args[0] === "local-data") return { code: 0, stdout: localData(status, { materials: ["jd.md", ...DRAFT_COMPLETE] }), stderr: "" };
    return { code: 0, stdout: args[0] === "validate" ? "0 problem(s)\n" : `${JOB}\n`, stderr: "" };
  });
}

describe("two Approve clicks at once run tailor-finalize once", () => {
  it("the second request is a 409 'Approve is already running' and finalize ran once", async () => {
    slowFinalize(150);
    const [a, b] = await Promise.all([approve(), approve()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const refused = await (a.status === 409 ? a : b).json();
    expect(refused).toMatchObject({ ok: false, code: "approve-running", error: "Approve is already running" });
    expect(ctx.finalizeCalls).toHaveLength(1);
  });

  it("the flag is released afterwards: a later Approve after a failed one runs again", async () => {
    fakeJf(drafted(), { code: 1, stdout: "", stderr: "guard" });
    expect((await approve()).status).toBe(422);
    expect((await approve()).status).toBe(422);
    expect(ctx.finalizeCalls).toHaveLength(2);
  });

  it("an Approve and the manager's own Approve queued behind it: the second re-checks inside the queue and does not run finalize again", async () => {
    slowFinalize(150);
    const manager = runAction({ action: "tailor-finalize", job: JOB });
    await sleep(20); // the manager's finalize is running; the panel's request passes its first check on the old status
    const panel = await approve();
    await manager;
    expect(panel.status).toBe(422);
    expect(await panel.json()).toMatchObject({ ok: false, code: "not-pursue" });
    expect(ctx.finalizeCalls).toHaveLength(1);
  });
});

describe("the door", () => {
  it("the panel's Approve runs jf as the panel, not the manager", async () => {
    fakeJf(drafted());
    expect((await approve()).status).toBe(200);
    expect(ctx.finalizeVia).toEqual(["panel"]);
  });
});

describe("a draft with an empty file is not complete", () => {
  it("is refused with the draft-incomplete code and a message that names empty files; finalize never runs", async () => {
    // jf local-data leaves a 0-byte draft out of materials, so the list is five files long
    fakeJf(localData("pursue", { materials: ["jd.md", ...DRAFT_COMPLETE.filter((n) => n !== "claims.md")] }));
    const res = await approve();
    expect(res.status).toBe(422);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("draft-incomplete");
    expect(body.error).toMatch(/missing or empty/);
    expect(ctx.finalizeCalls).toEqual([]);
    expect(existsSync(approveLog())).toBe(false);
  });
});

describe("with the case-study site off the draft is four files", () => {
  const FOUR = ["jd.md", "resume.html", "resume.md", "cover.md", "claims.md"];
  const siteOff = () => JSON.stringify({ ...JSON.parse(localData("pursue", { materials: FOUR })), site_on: false });

  it("Approve runs without case.yaml and link-intro.txt", async () => {
    fakeJf(siteOff());
    expect((await approve()).status).toBe(200);
    expect(ctx.finalizeCalls).toHaveLength(1);
  });

  it("a draft missing one of the four is still refused", async () => {
    fakeJf(JSON.stringify({ ...JSON.parse(localData("pursue", { materials: FOUR.filter((n) => n !== "claims.md") })), site_on: false }));
    const res = await approve();
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "draft-incomplete" });
  });

  it("with the site on (or site_on absent) the same four files are not enough", async () => {
    for (const siteOn of [true, undefined]) {
      fakeJf(JSON.stringify({ ...JSON.parse(localData("pursue", { materials: FOUR })), site_on: siteOn }));
      const res = await approve();
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "draft-incomplete" });
    }
    expect(ctx.finalizeCalls).toEqual([]);
  });
});

describe("only the index step failed", () => {
  it("is reported as approved, with its own code and the command to run, and the finalize ran once", async () => {
    fakeJf(drafted());
    ctx.indexCode = 1;
    const res = await approve();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ ok: true, code: "index-failed", notice: "Approved. The index did not update; run `uv run jf index`.", validate: 0 });
    expect(ctx.finalizeCalls).toHaveLength(1);
    expect(text).not.toContain("TOKEN-SECRET");
  });

  it("a finalize that fails is still a failure (nothing was approved)", async () => {
    fakeJf(drafted(), { code: 1, stdout: "", stderr: "guard" });
    ctx.indexCode = 1;
    const res = await approve();
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ ok: false });
  });
});

describe("a panel Approve leaves a record", () => {
  it("one line in approve-ext.log with the time, the job and 'via: extension', and no link, token or file name", async () => {
    fakeJf(drafted());
    expect((await approve()).status).toBe(200);
    const text = readFileSync(approveLog(), "utf8");
    expect(text).toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z ${JOB} via: extension\\n$`));
    expect(text).not.toMatch(/http|TOKEN-SECRET|\/c\/|\.pdf|Acme/);
  });

  it("also when only the index step failed; not when finalize failed or the request was refused", async () => {
    fakeJf(drafted(), { code: 1, stdout: "", stderr: "guard" });
    await approve();
    await handleExtApprove(post("/api/ext/approve", { job: JOB }), ctx.r.cfg);
    expect(existsSync(approveLog())).toBe(false);
    fakeJf(drafted());
    ctx.indexCode = 1;
    await approve();
    expect(readFileSync(approveLog(), "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("an Approve from the manager's own action route writes no panel line (runAction alone)", async () => {
    fakeJf(drafted());
    await runAction({ action: "tailor-finalize", job: JOB });
    expect(existsSync(approveLog())).toBe(false);
  });
});

describe("Approve while a run is going", () => {
  it("is a 409 and writes nothing", async () => {
    fakeJf(drafted());
    ctx.r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), ctx.r.cfg)).status).toBe(202);
    expect((await approve()).status).toBe(409);
    expect(ctx.finalizeCalls).toEqual([]);
    expect(existsSync(approveLog())).toBe(false);
    await settled();
  });
});
