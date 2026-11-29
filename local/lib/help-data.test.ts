import { describe, expect, it } from "vitest";
import type { DoctorCheck } from "./doctor";
import { agentsText, groupCommands, helpCommands, onboardSteps, parseCommands, parseOnboard, problemsFirst } from "./help-data";

const row = (id: string, status: DoctorCheck["status"]): DoctorCheck => ({ id, label: id, status, detail: "d", usedFor: "u", hint: status === "ok" ? null : "h", checkedAt: "2026-11-05T00:00:00.000Z" });
const COMMAND = { name: "jf-local", kind: "skill", agents: "any agent", summary: "Start…", sentence: "Start it.", group: "start", typed_only: true };

describe("problemsFirst", () => {
  it("lists failing, then warning, then not checked, and counts the OK rows without listing them", () => {
    const out = problemsFirst([row("a", "not-checked"), row("b", "ok"), row("c", "warning"), row("d", "failing"), row("e", "warning")]);
    expect(out.problems.map((check) => check.id)).toEqual(["d", "c", "e", "a"]);
    expect(out).toMatchObject({ okCount: 1, total: 5 });
  });

  it("shows dead links by job, not also their summary, and counts all the links as one check", () => {
    const out = problemsFirst([row("links", "failing"), row("links:a", "failing"), row("links:b", "ok"), row("links:general", "not-checked"), row("c", "ok")]);
    expect(out.problems.map((check) => check.id)).toEqual(["links:a"]);
    expect(out).toMatchObject({ okCount: 1, total: 2 });
  });

  it("still shows the links summary when no job row explains it", () => {
    expect(problemsFirst([row("links", "not-checked"), row("links:general", "not-checked")]).problems.map((check) => check.id)).toEqual(["links"]);
  });

  it("leaves out the general link's note, which is never a gap", () => {
    const out = problemsFirst([row("links:general", "not-checked"), row("b", "ok")]);
    expect(out.problems).toEqual([]);
    expect(out).toMatchObject({ okCount: 1, total: 1 });
  });
});

describe("parseCommands", () => {
  it("reads the fields it knows and drops the rest", () => {
    expect(parseCommands(JSON.stringify([{ ...COMMAND, extra: "x" }]))).toEqual([{ name: "jf-local", agents: "any agent", summary: "Start it.", group: "start", typedOnly: true }]);
  });

  it.each(["not json", "{}", JSON.stringify([{ name: "jf-a" }]), JSON.stringify([{ ...COMMAND, typed_only: "yes" }]), JSON.stringify([{ ...COMMAND, name: "../etc" }])])("refuses %s", (text) => {
    expect(parseCommands(text)).toBeNull();
  });
});

describe("who runs it", () => {
  it("says a skill's tool needs in plain words and leaves the others alone", () => {
    expect(agentsText("any agent with the tools in its compatibility line")).toBe("Any agent with the tools it needs");
    expect(agentsText("any agent")).toBe("Any agent");
    expect(agentsText("Claude Code only (the manager runs it)")).toBe("Claude Code only (the manager runs it)");
  });
});

describe("helpCommands", () => {
  it("asks jf for the JSON list", async () => {
    const calls: readonly string[][] = [];
    const out = await helpCommands(async (args) => {
      (calls as string[][]).push([...args]);
      return { code: 0, stdout: JSON.stringify([COMMAND]), stderr: "" };
    });
    expect(calls).toEqual([["skills", "list", "--json"]]);
    expect(out).toHaveLength(1);
  });

  it("does not wait on jf as long as a run may", async () => {
    let limit: number | undefined;
    await helpCommands(async (_args, opts) => {
      limit = opts?.timeoutMs;
      return { code: 0, stdout: "[]", stderr: "" };
    });
    expect(limit).toBe(20_000);
  });

  it("is null when jf fails or cannot run", async () => {
    expect(await helpCommands(async () => ({ code: 2, stdout: "", stderr: "boom" }))).toBeNull();
    expect(await helpCommands(async () => Promise.reject(new Error("no")))).toBeNull();
  });
});

describe("groupCommands", () => {
  it("keeps the page's group order, shows an unknown group under Other, and drops empty groups", () => {
    const base = { agents: "a", summary: "s", typedOnly: false };
    const groups = groupCommands([{ ...base, name: "jf-z", group: "headless" }, { ...base, name: "jf-x", group: "surprise" }, { ...base, name: "jf-a", group: "start" }]);
    expect(groups.map((group) => group.id)).toEqual(["start", "headless", "other"]);
    expect(groups[2].commands.map((command) => command.name)).toEqual(["jf-x"]);
  });
});

const ONBOARD = {
  steps: [
    { id: "machine", title: "Machine ready", state: "done", detail: "tools ready", command: null },
    { id: "owner", title: "Who you are", state: "todo", detail: "starter name", command: "/jf-start" },
    { id: "employer", title: "Current-employer block", state: "optional", detail: "none", command: null },
  ],
  next: "owner",
};

describe("parseOnboard", () => {
  it("reads the steps jf onboard status --json writes", () => {
    const steps = parseOnboard(JSON.stringify(ONBOARD));
    expect(steps?.map((step) => step.state)).toEqual(["done", "todo", "optional"]);
    expect(steps?.[1]).toEqual({ id: "owner", title: "Who you are", state: "todo", detail: "starter name", command: "/jf-start" });
  });

  it("is null for anything else", () => {
    expect(parseOnboard("not json")).toBeNull();
    expect(parseOnboard(JSON.stringify({ steps: [{ id: "x", title: "t", state: "weird", detail: "d", command: null }] }))).toBeNull();
    expect(parseOnboard(JSON.stringify({ steps: "no" }))).toBeNull();
  });

  it("clips long text", () => {
    const long = { steps: [{ ...ONBOARD.steps[1], detail: "x".repeat(5000) }], next: "owner" };
    expect(parseOnboard(JSON.stringify(long))?.[0].detail.length).toBeLessThanOrEqual(300);
  });
});

describe("onboardSteps", () => {
  it("asks jf for the JSON checklist and is null when jf fails", async () => {
    const calls: string[][] = [];
    const steps = await onboardSteps(async (args) => {
      calls.push([...args]);
      return { code: 0, stdout: JSON.stringify(ONBOARD), stderr: "" };
    });
    expect(calls).toEqual([["onboard", "status", "--json"]]);
    expect(steps).toHaveLength(3);
    expect(await onboardSteps(async () => ({ code: 2, stdout: "", stderr: "boom" }))).toBeNull();
    expect(await onboardSteps(async () => Promise.reject(new Error("no")))).toBeNull();
  });
});
