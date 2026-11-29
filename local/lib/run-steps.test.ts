import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { maskOutput } from "./jf";
import { MAX_STEPS, appendSteps, createStepper, isResultEvent, type RunStep, type StepContext } from "./run-steps";
import { KINDS, TAILOR_DRAFT_FILES } from "./runner-config";

const fixtureEvents: unknown[] = readFileSync(path.join(import.meta.dirname, "fixtures", "stream-events.jsonl"), "utf8")
  .split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as unknown);

const ctx: StepContext = {
  kind: "find-jobs", mode: "link", budgetUsd: 4,
  allowedTools: ["Read(//work/repo/tracker/candidates/x/link.txt)", "Write(//work/repo/tracker/candidates/x/link.txt)", "WebSearch", "WebFetch", "TodoWrite", "Bash(uv run jf validate)"],
};

const allSteps = (events: readonly unknown[], context: StepContext): RunStep[] => {
  const stepper = createStepper(context);
  return events.flatMap((event, index) => stepper.push(event, index));
};

const toolUse = (name: string, input: unknown, id = "toolu_1") => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const labelOf = (event: unknown, context: StepContext = ctx): string[] => allSteps([event], context).map((s) => s.label);
const initOf = (over: Partial<StepContext>): string[] => labelOf({ type: "system", subtype: "init" }, { ...ctx, ...over });

describe("the fixture", () => {
  it("holds every event type of the table, so the secret test covers real shapes", () => {
    const types = new Set(fixtureEvents.map((event) => (event as { type: string }).type));
    for (const type of ["system", "assistant", "user", "result", "rate_limit_event"]) expect(types.has(type), type).toBe(true);
    expect(fixtureEvents.length).toBeGreaterThan(20);
  });
});

describe("masking", () => {
  it("no planted secret reaches any label", () => {
    const labels = allSteps(fixtureEvents, ctx).map((s) => s.label);
    expect(labels.length).toBeGreaterThan(15);
    for (const secret of ["Hartwell", "confidential", "Brightwater", "PLANTEDTOKEN", "/Users/", "secret", "412,500", "412500", "sk-ant"]) expect(labels.join("\n")).not.toContain(secret);
    for (const label of labels) {
      expect(label).not.toMatch(/[\/\\~]/);
      expect(maskOutput(label)).toBe(label);
      expect(label.length).toBeLessThanOrEqual(80);
    }
  });

  it("no step carries anything but whole seconds, a kind from the fixed set and a label", () => {
    for (const step of allSteps(fixtureEvents, ctx)) {
      expect(Object.keys(step).sort()).toEqual(["at", "kind", "label"]);
      expect(Number.isInteger(step.at)).toBe(true);
      expect(["start", "tool", "refused", "marker"]).toContain(step.kind);
    }
  });
});

describe("the label table", () => {
  it("the started label names the kind, the mode and the budget", () => {
    expect(allSteps(fixtureEvents, ctx)[0].label).toBe("started (Find jobs, link, budget $4)");
    expect(allSteps(fixtureEvents, ctx)[0].kind).toBe("start");
  });

  it("the started label uses the fixed kind labels, a mode only when it is a find mode, and the budget to the cent when it is not whole", () => {
    expect(initOf({ kind: "tailor", mode: null, budgetUsd: 5 })).toEqual(["started (Generate documents, budget $5)"]);
    expect(initOf({ kind: "check-email", mode: null, budgetUsd: 3 })).toEqual(["started (Check email, budget $3)"]);
    expect(initOf({ kind: "doctor", mode: null, budgetUsd: 0.5 })).toEqual(["started (Doctor check, budget $0.50)"]);
    expect(initOf({ kind: "find-jobs", mode: "alerts", budgetUsd: 4 })).toEqual(["started (Find jobs, alerts, budget $4)"]);
    expect(initOf({ kind: "find-jobs", mode: "links", budgetUsd: 4 })).toEqual(["started (Find jobs, links, budget $4)"]);
    expect(initOf({ kind: "find-jobs", mode: "Brightwater Robotics", budgetUsd: 4 })).toEqual(["started (Find jobs, budget $4)"]);
    expect(initOf({ budgetUsd: Number.NaN })).toEqual(["started (Find jobs, link, budget $0)"]);
  });

  it("an answer run's steps name the kind, its guard command and its answer files, and never the question", () => {
    const answerCtx: StepContext = { kind: "answer", mode: null, budgetUsd: 1, allowedTools: KINDS.answer.allowedTools("2026-10-21-acme-vp", "/work/repo", [], { answer: 3 }) };
    expect(initOf({ kind: "answer", mode: null, budgetUsd: 1 })).toEqual(["started (Draft an answer, budget $1)"]);
    const base = "/work/repo/tracker/jobs/2026-10-21-acme-vp";
    const labels = [
      labelOf(toolUse("Bash", { command: "uv run jf answer-guard 2026-10-21-acme-vp 3" }), answerCtx),
      labelOf(toolUse("Read", { file_path: `${base}/answers/request-3.json` }), answerCtx),
      labelOf(toolUse("Write", { file_path: `${base}/answers/draft-3.md` }), answerCtx),
      labelOf(toolUse("Write", { file_path: `${base}/answers/draft-3.claims.yaml` }), answerCtx),
      labelOf(toolUse("Read", { file_path: `${base}/jd.md` }), answerCtx),
      labelOf(toolUse("Bash", { command: "uv run jf answer-status 2026-10-21-acme-vp 3" }), answerCtx),
    ].flat();
    expect(labels).toEqual(["ran jf answer-guard", "read request-3.json", "wrote draft-3.md", "wrote draft-3.claims.yaml", "read a file", "ran a command"]);
    const withQuestion = labelOf(toolUse("Bash", { command: "uv run jf answer-guard 2026-10-21-acme-vp 3 Why do you want this role at Brightwater?" }), answerCtx);
    expect(withQuestion).toEqual(["ran a command"]);
  });

  it("each table row gives its fixed label, in event order", () => {
    expect(allSteps(fixtureEvents, ctx).map((s) => s.label)).toEqual([
      "started (Find jobs, link, budget $4)",
      "web search",
      "fetched jobs.example.com",
      "fetched a page",
      "read request.json",
      "read a file",
      "read a file",
      "wrote link.txt",
      "refused: Write",
      "edited resume.md",
      "ran jf validate",
      "ran jf candidates add",
      "ran a command",
      "ran a command",
      "searched mail",
      "read a mail thread",
      "read a message",
      "drafted a reply",
      "asked a reviewer",
      "used TodoWrite",
      "used a tool",
      "step failed: a tool",
      "step failed: a tool",
    ]);
  });

  it("every tool step has kind tool, every refusal kind refused", () => {
    for (const step of allSteps(fixtureEvents, ctx)) {
      if (step.label.startsWith("refused")) expect(step.kind).toBe("refused");
      else if (!step.label.startsWith("started")) expect(step.kind).toBe("tool");
    }
  });

  it("the file names that may be shown are exactly the run's own, by basename", () => {
    const shown = (tool: string, file: string, context = ctx) => labelOf(toolUse(tool, { file_path: file }), context)[0];
    for (const name of ["posting-1.json", "posting-25.json", "mail-1.txt", "mail-10.txt", "link.txt", "links.json", "inbox-1.txt", "inbox-10.txt", "draft-1.txt", "draft-3.txt", "request.json", ...TAILOR_DRAFT_FILES]) {
      expect(shown("Write", `/any/where/${name}`), name).toBe(`wrote ${name}`);
      expect(shown("Read", `/any/where/${name}`), name).toBe(`read ${name}`);
      expect(shown("Edit", `/any/where/${name}`), name).toBe(`edited ${name}`);
    }
    expect(shown("Read", "/r/.claude/commands/jf-find-jobs-headless.md")).toBe("read jf-find-jobs-headless.md");
    expect(shown("Read", "/r/.claude/commands/jf-tailor-headless.md", { ...ctx, kind: "tailor" })).toBe("read jf-tailor-headless.md");
    expect(shown("Read", "/r/.claude/commands/jf-tailor-headless.md")).toBe("read a file"); // another kind's command
    for (const other of ["posting-0.json", "posting-26.json", "mail-11.txt", "inbox-11.txt", "draft-4.txt", "candidates.json", "job.md", "fact-sheet.md", "posting-1.json.bak", "POSTING-1.json", "posting-01.json", ""]) {
      expect(shown("Read", `/any/where/${other}`), other).toBe("read a file");
      expect(shown("Write", `/any/where/${other}`), other).toBe("wrote a file");
      expect(shown("Edit", `/any/where/${other}`), other).toBe("edited a file");
    }
    expect(labelOf(toolUse("Read", {}))).toEqual(["read a file"]);
    expect(labelOf(toolUse("Read", { file_path: 7 }))).toEqual(["read a file"]);
    expect(labelOf(toolUse("Read", null))).toEqual(["read a file"]);
  });

  it("a fetch shows the host only when it is a plain public name, in lower case", () => {
    const fetched = (url: unknown) => labelOf(toolUse("WebFetch", { url }))[0];
    expect(fetched("https://careers.example.com/jobs/1?x=2#y")).toBe("fetched careers.example.com");
    expect(fetched("http://boards.greenhouse.io")).toBe("fetched boards.greenhouse.io");
    expect(fetched("https://a-b.example-site.co.uk/x")).toBe("fetched a-b.example-site.co.uk");
    for (const real of ["https://wd103.myworkdayjobs.com/x", "https://job-boards.eu.greenhouse.io/x", "https://acme-corp.example.com/x", "https://jobs.lever.co/acme"]) {
      expect(fetched(real), real).toBe(`fetched ${new URL(real).host}`);
    }
    for (const bad of [
      "https://Careers.Example.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://example.com:8443/x", "https://user@example.com/x", "https://[::1]/x",
      "https://exa_mple.com/x", "https://-a.example.com/x", "https://example.c0m/x", "https://1234.example.com/x", "https://sk-ant-api03-PLANTEDTOKEN0123456789abcdef.example.com/x",
      `https://${"a".repeat(25)}.example.com/x`, `https://${"a.".repeat(31)}com/x`, "ftp://example.com/x", "example.com/x", "", 7, null,
    ]) expect(fetched(bad), String(bad)).toBe("fetched a page");
    expect(labelOf(toolUse("WebFetch", null))).toEqual(["fetched a page"]);
  });

  it("a host is shown only for a run that has WebFetch: no shape rule can tell a site from a phrase, so the kinds that hold mail text never show one", () => {
    const url = { url: "https://offer.from.hartwell.example.com/x" }; // dot-joined words pass every shape rule
    const without = (kind: StepContext["kind"], mode: string | null, tools: string[]): StepContext => ({ kind, mode, budgetUsd: 3, allowedTools: tools });
    expect(labelOf(toolUse("WebFetch", url), without("check-email", null, ["Read(//r/x)", "Bash(uv run jf validate)"]))).toEqual(["fetched a page"]);
    expect(labelOf(toolUse("WebFetch", url), without("tailor", null, ["Read(//r/x)"]))).toEqual(["fetched a page"]);
    expect(labelOf(toolUse("WebFetch", url), without("find-jobs", "alerts", ["Read(//r/x)", "Write(//r/x)"]))).toEqual(["fetched a page"]);
    expect(labelOf(toolUse("WebFetch", url), without("find-jobs", "score", ["Read(//r/x)"]))).toEqual(["fetched a page"]);
    expect(labelOf(toolUse("WebFetch", { url: "https://careers.example.com/x" }), without("find-jobs", "free", ["WebFetch", "WebSearch"]))).toEqual(["fetched careers.example.com"]);
    // the real rule lists of the kinds decide it (a web-connected mode: a public page, never mail text)
    const kinds = (kind: StepContext["kind"], mode: string | null) => labelOf(toolUse("WebFetch", { url: "https://careers.example.com/x" }), { kind, mode, budgetUsd: 4, allowedTools: KINDS[kind].allowedTools("2026-10-26-find-0a1b2c3d", "/r", [], mode ? { mode: mode as never } : {}) });
    expect(kinds("check-email", null)).toEqual(["fetched a page"]);
    expect(kinds("tailor", null)).toEqual(["fetched a page"]);
    expect(kinds("find-jobs", "alerts")).toEqual(["fetched a page"]);
    expect(kinds("find-jobs", "link")).toEqual(["fetched careers.example.com"]);
  });

  it("a host built from mail-like words, a pay figure or a long phrase is 'fetched a page'", () => {
    const fetched = (host: string) => labelOf(toolUse("WebFetch", { url: `https://${host}/x` }))[0];
    for (const bad of [
      "my-salary-is-250k.example.com", "pay-250000.example.com", "offer-from-hartwell-keep.example.com", "a-b-c-d.example.com", "salary-2m.example.com", "x.salary-250k-base.example.com",
      "please-keep-this-confidential.example.com", `${"a".repeat(30)}.example.com`, "jobs.example.com.".concat("x".repeat(40)), "acme.example.c", "acme.example.123",
    ]) expect(fetched(bad), bad).toBe("fetched a page");
    expect(fetched("my-salary-is-250k.example.com")).not.toContain("salary");
  });

  it("a shell command shows two known jf words at most, and anything else is a command", () => {
    const ran = (command: unknown) => labelOf(toolUse("Bash", { command }))[0];
    for (const word of ["validate", "index", "tailor-guard", "update", "email-seeds", "add-message", "guard", "set-status", "add-contact", "fetch-ats", "gmail-query", "linkedin-ids"]) {
      expect(ran(`uv run jf ${word} some --args here`), word).toBe(`ran jf ${word}`);
    }
    for (const sub of ["add", "score", "suggest-link", "suggest-links"]) expect(ran(`uv run jf candidates ${sub} --run x`), sub).toBe(`ran jf candidates ${sub}`);
    for (const bad of [
      "uv run jf candidates", "uv run jf candidates list", "uv run jf candidates accept --run x", "uv run jf bank resolve", "uv run jf validate; ls", "uv run jf validate && ls", "uv run jf",
      "uv run jf  ", "uv run jf upsert x", "uv run python x.py", "ls", "curl https://example.com", "git push", " uv run jf validate", "UV RUN JF VALIDATE", 7, null, "",
    ]) expect(ran(bad), String(bad)).toBe("ran a command");
    expect(labelOf(toolUse("Bash", null))).toEqual(["ran a command"]);
  });

  it("the Gmail tools, the reviewer and the other allowed tools have fixed labels, an unlisted tool is 'a tool'", () => {
    const g = (name: string) => labelOf(toolUse(`mcp__claude_ai_Gmail__${name}`, { query: "from:someone" }))[0];
    expect(g("search_threads")).toBe("searched mail");
    expect(g("get_thread")).toBe("read a mail thread");
    expect(g("get_message")).toBe("read a message");
    expect(g("create_draft")).toBe("drafted a reply");
    expect(g("send_message")).toBe("used a tool"); // not on the run's allow list
    expect(g("constructor")).toBe("used a tool"); // an object's own property names are no labels
    expect(labelOf(toolUse("constructor", {}))).toEqual(["used a tool"]);
    expect(labelOf(toolUse("Agent", {}))).toEqual(["asked a reviewer"]);
    expect(labelOf(toolUse("TodoWrite", {}))).toEqual(["used TodoWrite"]);
    expect(labelOf(toolUse("NotebookEdit", {}))).toEqual(["used a tool"]);
    expect(labelOf(toolUse("TodoWrite", {}), { ...ctx, allowedTools: [] })).toEqual(["used a tool"]);
    expect(labelOf(toolUse("WebSearch", { query: "Brightwater" }))).toEqual(["web search"]);
  });

  it("an allowed tool whose name would not survive masking is 'a tool'", () => {
    const long = "mcp__some_server__a_very_long_tool_name_x";
    expect(labelOf(toolUse(long, {}), { ...ctx, allowedTools: [long] })).toEqual(["used a tool"]);
    expect(labelOf(toolUse("Weird Name", {}), { ...ctx, allowedTools: ["Weird Name"] })).toEqual(["used a tool"]);
  });

  it("one assistant event with several tool_use blocks gives one step each, text and thinking give none", () => {
    const event = { type: "assistant", message: { content: [
      { type: "text", text: "Hartwell" }, { type: "thinking", thinking: "Brightwater" },
      { type: "tool_use", id: "a", name: "WebSearch", input: {} }, { type: "tool_use", id: "b", name: "Agent", input: {} }, { type: "text", text: "more" },
    ] } };
    expect(labelOf(event)).toEqual(["web search", "asked a reviewer"]);
  });

  it("a refused tool result names the tool by its id, and an unknown id is 'refused: a tool'", () => {
    const stepper = createStepper(ctx);
    stepper.push(toolUse("Write", { file_path: "/x/link.txt" }, "w1"), 1);
    stepper.push(toolUse("mcp__claude_ai_Gmail__create_draft", {}, "g1"), 2);
    const result = (id: unknown, isError: unknown) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: "Permission to use Write has been denied: Hartwell $412,500" }] } });
    expect(stepper.push(result("w1", true), 3)).toEqual([{ at: 3, kind: "refused", label: "refused: Write" }]);
    expect(stepper.push(result("g1", true), 4).map((s) => s.label)).toEqual(["refused: create_draft"]);
    expect(stepper.push(result("nope", true), 5).map((s) => s.label)).toEqual(["refused: a tool"]);
    expect(stepper.push(result(7, true), 6).map((s) => s.label)).toEqual(["refused: a tool"]);
    expect(stepper.push(result("w1", false), 7)).toEqual([]);
    expect(stepper.push(result("w1", undefined), 8)).toEqual([]);
    expect(stepper.push(result("w1", "true"), 9)).toEqual([]); // only the boolean true is an error
  });

  it("'refused' is only for a permission or hook denial; any other tool error is 'step failed'", () => {
    const stepper = createStepper(ctx);
    stepper.push(toolUse("Bash", { command: "uv run jf validate" }, "b1"), 1);
    stepper.push(toolUse("Read", { file_path: "/x/request.json" }, "r1"), 2);
    const err = (id: string, content: unknown) => stepper.push({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content }] } }, 3)[0];
    // a failed command, a missing file and a bare error are failures, whatever the text says
    expect(err("b1", "Exit code 1\nHartwell $412,500")).toEqual({ at: 3, kind: "tool", label: "step failed: Bash" });
    expect(err("r1", "File does not exist: /Users/owner/secret/notes.md")).toEqual({ at: 3, kind: "tool", label: "step failed: Read" });
    expect(err("b1", undefined).label).toBe("step failed: Bash");
    expect(err("b1", { not: "text" }).label).toBe("step failed: Bash");
    expect(err("zzz", "boom").label).toBe("step failed: a tool");
    // the wordings of a denial
    for (const denial of [
      "Permission to use Bash has been denied.", "Claude requested permissions to use Write, but you haven't granted it yet.", "PreToolUse:Write hook blocking error from command: x",
      "Hook PreToolUse:Bash denied this tool", "Tool use was blocked by the PreToolUse hook", "runner_bash_guard: this command is not one of the commands this run may run",
      [{ type: "text", text: "Permission to use Bash has been denied." }],
    ]) expect(err("b1", denial), JSON.stringify(denial)).toEqual({ at: 3, kind: "refused", label: "refused: Bash" });
    // no label ever carries the result text
    expect(JSON.stringify([err("b1", "Exit code 1 Hartwell"), err("b1", "Permission to use Bash has been denied: Hartwell")])).not.toContain("Hartwell");
  });

  it("the id map keeps the last 64 tool uses", () => {
    const stepper = createStepper(ctx);
    for (let i = 0; i < 70; i += 1) stepper.push(toolUse("WebSearch", {}, `id${i}`), i);
    const refused = (id: string) => stepper.push({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "Permission to use WebSearch has been denied" }] } }, 80)[0].label;
    expect(refused("id0")).toBe("refused: a tool");
    expect(refused("id5")).toBe("refused: a tool");
    expect(refused("id69")).toBe("refused: WebSearch");
    expect(refused("id6")).toBe("refused: WebSearch");
  });

  it("a token-shaped host, an unknown file name, an unknown jf word and an unlisted tool fall back to the generic label", () => {
    const labels = allSteps(fixtureEvents, ctx).map((s) => s.label);
    expect(labels).toContain("fetched a page");
    expect(labels).toContain("read a file");
    expect(labels).toContain("ran a command");
    expect(labels).toContain("used a tool");
  });

  it("the time of a step is whole seconds, never negative", () => {
    expect(allSteps([toolUse("WebSearch", {})], ctx).map((s) => s.at)).toEqual([0]);
    expect(createStepper(ctx).push(toolUse("WebSearch", {}), 12.9)[0].at).toBe(12);
    expect(createStepper(ctx).push(toolUse("WebSearch", {}), -4)[0].at).toBe(0);
    expect(createStepper(ctx).push(toolUse("WebSearch", {}), Number.NaN)[0].at).toBe(0);
  });
});

describe("events that give no step", () => {
  it("an event that is not an object, has no type, or is of an unknown type gives no step and does not throw", () => {
    const stepper = createStepper(ctx);
    for (const odd of [null, undefined, 7, "text", true, [], [1, 2], {}, { type: 7 }, { type: "wat" }, { type: "result", result: "Hartwell" }, { type: "rate_limit_event" }, { type: "system" }, { type: "system", subtype: "other" },
      { type: "assistant" }, { type: "assistant", message: null }, { type: "assistant", message: { content: "text" } }, { type: "assistant", message: { content: [null, 3, "x", {}, { type: "tool_use" }, { type: "tool_use", name: 5 }] } },
      { type: "user" }, { type: "user", message: { content: "x" } }, { type: "user", message: { content: [null, { type: "tool_result" }] } }]) {
      expect(() => stepper.push(odd, 1), JSON.stringify(odd)).not.toThrow();
    }
    expect(stepper.push({ type: "result", result: "Hartwell" }, 1)).toEqual([]);
  });

  it("a tool_use with no usable name is still a step of 'a tool' only when it has a string name", () => {
    expect(labelOf({ type: "assistant", message: { content: [{ type: "tool_use", id: "x", input: {} }] } })).toEqual([]);
    expect(labelOf({ type: "assistant", message: { content: [{ type: "tool_use", id: "x", name: 5, input: {} }] } })).toEqual([]);
  });
});

describe("the step log", () => {
  const step = (n: number): RunStep => ({ at: n, kind: "tool", label: `s${n}` });

  it("appendSteps keeps the newest 200 and counts the rest as dropped", () => {
    expect(MAX_STEPS).toBe(200);
    const first = appendSteps({ steps: [], dropped: 0 }, Array.from({ length: 150 }, (_, i) => step(i)));
    expect(first.steps).toHaveLength(150);
    expect(first.dropped).toBe(0);
    const second = appendSteps(first, Array.from({ length: 100 }, (_, i) => step(150 + i)));
    expect(second.steps).toHaveLength(200);
    expect(second.dropped).toBe(50);
    expect(second.steps[0].label).toBe("s50");
    expect(second.steps[199].label).toBe("s249");
    const third = appendSteps(second, [step(250)]);
    expect(third.dropped).toBe(51);
    expect(third.steps[0].label).toBe("s51");
  });

  it("appendSteps returns a new log and leaves the old one alone", () => {
    const before = { steps: [step(1)], dropped: 0 };
    const after = appendSteps(before, [step(2)]);
    expect(after).not.toBe(before);
    expect(before.steps).toHaveLength(1);
    expect(appendSteps(before, [])).toEqual(before);
  });

  it("appendSteps drops the oldest of a single batch larger than the cap", () => {
    const log = appendSteps({ steps: [], dropped: 0 }, Array.from({ length: 450 }, (_, i) => step(i)));
    expect(log.steps).toHaveLength(200);
    expect(log.dropped).toBe(250);
    expect(log.steps[0].label).toBe("s250");
  });

  it("isResultEvent is true for an object of type result only", () => {
    expect(isResultEvent({ type: "result", total_cost_usd: 1 })).toBe(true);
    for (const no of [null, undefined, 3, "result", [], {}, { type: "assistant" }, { type: "RESULT" }]) expect(isResultEvent(no), JSON.stringify(no)).toBe(false);
  });
});
