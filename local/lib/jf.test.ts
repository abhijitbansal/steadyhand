import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { childEnv, maskOutput, runJf, safeStderr, setJfRunner } from "./jf";

// A stand-in interpreter: argv is `-m jobfinder.cli --root <root> <args...>`, so $5 is the first jf arg.
function fakePython(body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "jf-fake-py-"));
  const file = path.join(dir, "python");
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

const SAVED = { ...process.env };
let repo: string;

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "jf-repo-"));
  Object.assign(process.env, {
    JF_ROOT: repo,
    JF_LOCAL_REPO: repo,
    JF_LOCAL_PORT: "4827",
    JF_LOCAL_UI_TOKEN: "ui-token-0123456789abcdefghijklmnop",
    JF_LOCAL_PAIR_TOKEN_FILE: path.join(repo, "pair-token"),
  });
});

afterEach(() => {
  setJfRunner(null);
  for (const key of Object.keys(process.env)) if (!(key in SAVED)) delete process.env[key];
  Object.assign(process.env, SAVED);
});

describe("childEnv and the door a change came through", () => {
  it("childEnv carries JF_VIA only when asked and never from the process env", () => {
    process.env.JF_VIA = "cli"; // a stray value in the manager's own environment must not reach `jf`
    expect(childEnv("/root").JF_VIA).toBeUndefined();
    expect(childEnv("/root", "manager").JF_VIA).toBe("manager");
    expect(childEnv("/root", "panel").JF_VIA).toBe("panel");
    expect(Object.keys(childEnv("/root", "panel")).filter((k) => k.startsWith("JF_")).sort()).toEqual(["JF_ROOT", "JF_VIA"]);
  });

  it("childEnv passes on where the private answers file is (paths only), so the manager's jf finds the file a terminal's jf wrote", () => {
    for (const name of ["JF_PRIVATE_ANSWERS", "JF_CONFIG_DIR", "XDG_CONFIG_HOME"]) delete process.env[name];
    expect(Object.keys(childEnv("/root"))).not.toContain("JF_PRIVATE_ANSWERS");
    Object.assign(process.env, { JF_PRIVATE_ANSWERS: "/p/answers.yaml", JF_CONFIG_DIR: "/c", XDG_CONFIG_HOME: "/x" });
    expect(childEnv("/root")).toMatchObject({ JF_PRIVATE_ANSWERS: "/p/answers.yaml", JF_CONFIG_DIR: "/c", XDG_CONFIG_HOME: "/x" });
  });

  it("runJf hands the door to the child as JF_VIA, and only when the caller names one", async () => {
    process.env.JF_PYTHON = fakePython('echo "via=${JF_VIA:-none}"');
    expect((await runJf(["x"])).stdout.trim()).toBe("via=none");
    expect((await runJf(["x"], { via: "manager" })).stdout.trim()).toBe("via=manager");
    expect((await runJf(["x"], { via: "panel" })).stdout.trim()).toBe("via=panel");
  });
});

describe("runJf", () => {
  it("runJf passes exit code 1 and 2 through", async () => {
    process.env.JF_PYTHON = fakePython('echo "out:$5"; echo "err:$5" >&2; exit "$5"');
    expect(await runJf(["0"])).toEqual({ code: 0, stdout: "out:0\n", stderr: "err:0\n" });
    expect((await runJf(["1"])).code).toBe(1);
    expect((await runJf(["2"])).code).toBe(2);
  });

  it("runJf rejects when the interpreter is missing", async () => {
    process.env.JF_PYTHON = path.join(repo, "no-such-python");
    await expect(runJf(["validate"])).rejects.toThrow();
  });

  it("builds `-m jobfinder.cli --root <root>` and runs in the repo", async () => {
    process.env.JF_PYTHON = fakePython('echo "$1 $2 $3 $4"; pwd -P');
    const { stdout } = await runJf(["validate"]);
    const [argv, cwd] = stdout.trim().split("\n");
    expect(argv).toBe(`-m jobfinder.cli --root ${repo}`);
    expect(cwd).toBe(await import("node:fs").then((fs) => fs.realpathSync(repo)));
  });

  it("feeds opts.stdin to the child", async () => {
    process.env.JF_PYTHON = fakePython("cat");
    expect((await runJf(["add-message"], { stdin: "body text\nline 2" })).stdout).toBe("body text\nline 2");
  });

  it("never goes through a shell: metacharacters stay literal argv", async () => {
    process.env.JF_PYTHON = fakePython('printf "%s" "$5"');
    const arg = "$(touch pwned); `id` | x && y";
    expect((await runJf([arg])).stdout).toBe(arg);
  });

  it("passes a minimal environment (no inherited secrets)", async () => {
    process.env.JF_PYTHON = fakePython('echo "SECRET=${SECRET:-}"; echo "JF_LOCAL_UI_TOKEN=${JF_LOCAL_UI_TOKEN:-}"; echo "JF_ROOT=$JF_ROOT"');
    process.env.SECRET = "do-not-leak";
    const { stdout } = await runJf(["x"]);
    expect(stdout).toContain("SECRET=\n");
    expect(stdout).toContain("JF_LOCAL_UI_TOKEN=\n");
    expect(stdout).toContain(`JF_ROOT=${repo}`);
  });

  it("passes the owner's own mail domains to jf (email-seeds never searches them) and nothing is invented when they are not set", async () => {
    process.env.JF_PYTHON = fakePython('echo "OWNER=${JF_OWNER_DOMAINS-unset}"');
    process.env.JF_OWNER_DOMAINS = "owner-example.com,other.example";
    expect((await runJf(["x"])).stdout).toBe("OWNER=owner-example.com,other.example\n");
    delete process.env.JF_OWNER_DOMAINS;
    expect((await runJf(["x"])).stdout).toBe("OWNER=unset\n");
  });

  it("does not throw synchronously when the environment is missing: it rejects with a fixed message", async () => {
    delete process.env.JF_ROOT;
    let pending: Promise<unknown> | undefined;
    expect(() => {
      pending = runJf(["validate"]);
    }).not.toThrow();
    await expect(pending).rejects.toThrow("jf bridge is not configured");
    await expect(pending).rejects.not.toThrow("JF_ROOT");
  });

  it("uses the injected runner when one is set", async () => {
    setJfRunner(async (args) => ({ code: 0, stdout: args.join(","), stderr: "" }));
    expect((await runJf(["a", "b"])).stdout).toBe("a,b");
  });
});

describe("safeStderr", () => {
  it("drops a quoted PyYAML-style value", () => {
    const msg = "yaml.scanner.ScannerError: while scanning\n  in \"profile/private-comp.md\", line 3\n  value: '100000'\n";
    const out = safeStderr(msg);
    expect(out).not.toContain("100000");
    expect(out).toContain("value: '[…]'");
  });

  it("drops digit runs of four or more, including thousands separators", () => {
    expect(safeStderr("base 185000 and 1,850,000 and 12.345 and 1234")).toBe("base […] and […] and […] and […]");
    expect(safeStderr("ids 12 123")).toBe("ids 12 123");
  });

  it("drops token-like runs of 20+ base64url characters", () => {
    const token = "Zm9vYmFyYmF6cXV4X3Rva2VuLWFiYw";
    expect(safeStderr(`bad ${token} here`)).toBe("bad […] here");
    expect(safeStderr("short_token-ok")).toBe("short_token-ok");
  });

  it("truncates to 300 characters", () => {
    const out = safeStderr("x ".repeat(500));
    expect(out.length).toBeLessThanOrEqual(300);
  });

  it("does not leave a half token when truncating", () => {
    const out = safeStderr("a".repeat(250) + " " + "b".repeat(40));
    expect(out).not.toMatch(/[A-Za-z0-9_-]{20,}/);
  });

  it("is safe on empty input", () => {
    expect(safeStderr("")).toBe("");
  });
});

describe("maskOutput", () => {
  it("keeps job ids and message file names readable", () => {
    const line = "created: tracker/jobs/2026-10-01-acme-ai-vp-engineering/messages/2026-10-21-out-email-weird-subject.md";
    expect(maskOutput(line)).toBe(line);
    expect(maskOutput("2026-10-01-acme-ai-vp-engineering")).toBe("2026-10-01-acme-ai-vp-engineering");
  });

  it("masks long numbers and token-like runs around them", () => {
    expect(maskOutput("2026-10-01-acme set base 185000")).toBe("2026-10-01-acme set base […]");
    expect(maskOutput("bad Zm9vYmFyYmF6cXV4X3Rva2VuLWFiYw here")).toBe("bad […] here");
    expect(maskOutput("value: '100,000'")).toBe("value: '[…]'");
  });

  it("clips to 300 characters", () => {
    expect(maskOutput("x ".repeat(400)).length).toBeLessThanOrEqual(300);
  });
});

describe("case-study link tokens in error text", () => {
  const token = "Tk3-_abcdefghijklmnopqr"; // the shape `jf link create` mints (22 url-safe characters)

  it("safeStderr masks a link token inside a URL or a bare run", () => {
    expect(safeStderr(`bad https://build.example.com/c/${token}?preview=1`)).not.toContain(token);
    expect(safeStderr(`token ${token} rejected`)).toBe("token […] rejected");
  });

  it("maskOutput masks a link token on a streamed line", () => {
    expect(maskOutput(`opened /c/${token}`)).not.toContain(token);
  });
});
