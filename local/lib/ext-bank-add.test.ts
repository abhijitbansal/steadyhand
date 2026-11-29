import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import * as route from "../app/api/ext/bank-add/route";
import { resetDataCache } from "./data";
import { BANK_ADD_LEDGER, dayKey } from "./ext-ledger";
import { handleExtBankAdd } from "./ext-bank-add";
import { ctx, post, useExtRunRig } from "./ext-run-support";
import { setJfRunner, type JfResult, type JfRunOptions } from "./jf";
import { runLogDir } from "./runner";
import { localData, type Rig } from "./runner-test-support";

useExtRunRig();
let r: Rig;
type Call = { args: string[]; via: JfRunOptions["via"] };
let calls: Call[];
let addResult: JfResult;

const LABELS = JSON.parse(readFileSync(path.join(__dirname, "..", "..", "tests", "fixtures", "bank-add-labels.json"), "utf8")) as { refuse: string[]; allow: string[] };
const LABEL = "What's the name you'd prefer us to use throughout the interview process?";
const VALUE = "PRIVATE-ANSWER-Jordan";
const BODY = { label: LABEL, value: VALUE, confirm: true };

function installJf(bankKeys: string[] = []) {
  calls = [];
  addResult = { code: 0, stdout: "added: panel-x\n", stderr: "" };
  setJfRunner(async (args, opts) => {
    calls.push({ args: [...args], via: opts?.via });
    if (args[0] === "local-data") {
      const data = JSON.parse(localData("pursue"));
      data.bank = bankKeys.map((key) => ({ key, question: key, labels: [], policy: "fill", has_value: true, comp: false }));
      return { code: 0, stdout: JSON.stringify(data), stderr: "" };
    }
    if (args[0] === "bank" && args[1] === "add") return addResult;
    if (args[0] === "validate") return { code: 0, stdout: "0 problem(s)\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  resetDataCache();
}

beforeEach(() => {
  r = ctx.r;
  delete process.env.JF_EXT_BANK_ADDS_PER_DAY;
  installJf();
});

const add = (body: unknown) => handleExtBankAdd(post("/api/ext/bank-add", body), r.cfg);
const bankAdds = () => calls.filter((c) => c.args[0] === "bank");
const ledgerText = () => {
  const file = path.join(runLogDir(r.cfg), BANK_ADD_LEDGER);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};

describe("POST /api/ext/bank-add", () => {
  it("is a POST route with the extension preflight", () => {
    expect(typeof route.POST).toBe("function");
    expect(typeof route.OPTIONS).toBe("function");
  });

  it("adds one fill entry for the label through jf bank add, as the panel, and never echoes the value", async () => {
    const res = await add(BODY);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(VALUE);
    expect(JSON.parse(text)).toEqual({ ok: true, key: "panel-whats-the-name-youd-prefer-us-to-use-throughout-the" });
    expect(bankAdds()).toEqual([{
      args: ["bank", "add", "--key=panel-whats-the-name-youd-prefer-us-to-use-throughout-the", `--question=${LABEL}`, "--policy=fill", `--value=${VALUE}`, `--label-text=${LABEL}`],
      via: "panel",
    }]);
    expect(ledgerText().trim().split("\n")).toEqual([dayKey(new Date())]);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("picks a key no entry has yet", async () => {
    installJf(["panel-time-zone", "panel-time-zone-2"]);
    await add({ label: "Time zone?", value: "x", confirm: true });
    expect(bankAdds()[0].args[2]).toBe("--key=panel-time-zone-3");
  });

  it("gives a label with no latin letters a plain key", async () => {
    await add({ label: "名前は？", value: "x", confirm: true });
    expect(bankAdds()[0].args[2]).toBe("--key=panel-question");
  });

  it("needs confirm and a strict body, and calls nothing otherwise", async () => {
    const bad = [
      { label: LABEL, value: VALUE }, { ...BODY, confirm: false }, { ...BODY, extra: 1 }, { ...BODY, label: "" }, { ...BODY, label: "   " },
      { ...BODY, value: "" }, { ...BODY, value: " " }, { ...BODY, label: "l".repeat(201) }, { ...BODY, value: "v".repeat(2001) },
      { ...BODY, value: "two\nlines" }, { ...BODY, label: "a\u0000b" }, { ...BODY, value: 5 }, "[]", "{nope",
    ];
    for (const body of bad) expect((await add(body)).status, JSON.stringify(body)).toBe(400);
    expect(bankAdds()).toEqual([]);
    expect(ledgerText()).toBe("");
  });

  // The table both sides read (tests/fixtures/bank-add-labels.json): the panel's test checks canSaveToBank against the same lists.
  it.each(LABELS.refuse)("refuses a pay, sensitive or applicant-only question (%s) before jf is asked", async (label) => {
    const res = await add({ label, value: "x", confirm: true });
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain(label);
    expect(bankAdds()).toEqual([]);
    expect(ledgerText()).toBe("");
  });

  it.each(LABELS.allow)("allows an ordinary question (%s)", async (label) => {
    expect((await add({ label, value: "x", confirm: true })).status).toBe(200);
  });

  it("a jf refusal answers a fixed sentence, echoes nothing and gives the day's slot back", async () => {
    addResult = { code: 2, stdout: "STDOUT-ECHO", stderr: `error: value ${VALUE} STDERR-ECHO` };
    const res = await add(BODY);
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(text).not.toContain(VALUE);
    expect(text).not.toMatch(/STDOUT-ECHO|STDERR-ECHO/);
    expect(ledgerText().trim()).toBe("");
  });

  it("stops at the day's limit (JF_EXT_BANK_ADDS_PER_DAY), and 0 or a bad value turns it off", async () => {
    process.env.JF_EXT_BANK_ADDS_PER_DAY = "1";
    expect((await add(BODY)).status).toBe(200);
    expect((await add(BODY)).status).toBe(429);
    for (const value of ["0", "-1", "two"]) {
      process.env.JF_EXT_BANK_ADDS_PER_DAY = value;
      expect((await add(BODY)).status, value).toBe(422);
    }
    expect(bankAdds()).toHaveLength(1);
  });
});
