/** Test helpers that evaluate permission rules the way a person reads them: path globs for Read, Write and Edit, and prefix wildcards for Bash. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Kill a stuck child after this long, so a hung hook process fails the test instead of hanging the run. */
const HOOK_CHILD_TIMEOUT_MS = 20_000;

/**
 * `python3 -c script args...`; a child that outlives the timeout is killed and the call throws. The child's stdin is closed: input never goes
 * through it (a piped stdin made the child hang about one run in four on macOS). When there is `input`, it is written to a private file
 * (a 0700 folder from `mkdtemp`, the file 0600) whose path is added as the LAST argument, for the script to read as `open(sys.argv[-1])`;
 * the folder is removed afterwards, whether the script ends well or not.
 */
export function runPython(script: string, args: readonly string[], input?: string): string {
  const folder = input === undefined ? null : mkdtempSync(path.join(tmpdir(), "jf-python-input-"));
  try {
    const argv = ["-c", script, ...args];
    if (folder !== null) {
      const file = path.join(folder, "input.json");
      writeFileSync(file, input ?? "", { mode: 0o600 });
      argv.push(file);
    }
    return execFileSync("python3", argv, { encoding: "utf8", timeout: HOOK_CHILD_TIMEOUT_MS, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] });
  } finally {
    if (folder !== null) rmSync(folder, { recursive: true, force: true }); // the folder mkdtemp made for this call, nothing else
  }
}

/** A gitignore-style glob as a permission rule uses it, as a regular expression over a path. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const rest = glob.slice(i);
    if (rest.startsWith("**/")) { out += "(?:.*/)?"; i += 2; }
    else if (rest.startsWith("/**")) { out += "(?:/.*)?"; i += 2; }
    else if (rest.startsWith("**")) { out += ".*"; i += 1; }
    else if (glob[i] === "*") out += "[^/]*";
    else if (glob[i] === "?") out += "[^/]";
    else out += glob[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

/** Does this `Tool(...)` path rule (Read, Write, Edit) name this file? `//x` is absolute, `~` the home folder, the rest relative to the repository. */
export function pathRuleNames(tool: string, rule: string, repo: string, absolute: string): boolean {
  if (!rule.startsWith(`${tool}(`)) return false;
  const body = rule.slice(tool.length + 1, -1);
  if (body.startsWith("~")) return false;
  if (body.startsWith("//")) return globToRegExp(body.slice(1)).test(absolute);
  return globToRegExp(body).test(path.relative(repo, absolute).split(path.sep).join("/"));
}

/**
 * Does this rule apply to a call of this tool on this file, the way the CLI reads path rules? Its permissions page (code.claude.com/docs/en/permissions)
 * says file permissions are checked against `Edit(path)` and `Read(path)` rules only: "It accepts a rule with a path other than `*` for one of the
 * tools below but doesn't match a read, search, or edit against it", and "`Edit` rules apply to all built-in tools that edit files". So a Write
 * or Edit call on a file is judged by `Edit(path)` rules, and a `Write(path)` rule never matches anything.
 */
export function cliPathRuleNames(tool: "Read" | "Write" | "Edit", rule: string, repo: string, absolute: string): boolean {
  return pathRuleNames(tool === "Read" ? "Read" : "Edit", rule, repo, absolute);
}

export const ruleNames =(rule: string, repo: string, absolute: string): boolean => pathRuleNames("Read", rule, repo, absolute);

/** Does this `Bash(...)` rule match this command? `*` matches anything, including spaces; there are no other wildcards. */
export function bashRuleMatches(rule: string, command: string): boolean {
  if (!rule.startsWith("Bash(") || !rule.endsWith(")")) return false;
  const body = rule.slice("Bash(".length, -1);
  const pattern = body.split("*").map((part) => part.replace(/[.+^${}()|[\]\\?]/g, "\\$&")).join(".*");
  return new RegExp(`^${pattern}$`).test(command);
}

/** Brace expansion for one level, as a command text writes it: `tracker/jobs/<job>/{resume.md,cover.md}`. */
export function braceExpand(token: string): string[] {
  const match = /^(.*)\{([^{}]*)\}(.*)$/.exec(token);
  return match ? match[2].split(",").flatMap((part) => braceExpand(`${match[1]}${part}${match[3]}`)) : [token];
}

/** Items after a flag, up to the next flag. */
export const valuesAfter = (argv: string[], flag: string): string[] => {
  const rest = argv.slice(argv.indexOf(flag) + 1);
  const end = rest.findIndex((item) => item.startsWith("--"));
  return end < 0 ? rest : rest.slice(0, end);
};
