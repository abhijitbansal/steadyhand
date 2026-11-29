/** `runPython`: the hook tests hand their input to the Python scripts in a file named on the command line, never through stdin (a piped stdin made the child hang about one run in four on macOS). */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runPython } from "./runner-rules-support";

describe("runPython", () => {
  it("gives the script the input as a private file whose path is the last argument, and removes it afterwards", () => {
    const script = `
import json, os, sys
path = sys.argv[-1]
print(json.dumps({"text": open(path).read(), "mode": os.stat(path).st_mode & 0o777, "folder": os.stat(os.path.dirname(path)).st_mode & 0o777, "path": path, "args": sys.argv[1:-1]}))
`;
    const seen = JSON.parse(runPython(script, ["first", "second"], '{"a": [1, 2]}')) as { text: string; mode: number; folder: number; path: string; args: string[] };
    expect(seen.text).toBe('{"a": [1, 2]}');
    expect(seen.mode).toBe(0o600);
    expect(seen.folder & 0o077).toBe(0); // the folder is the owner's alone too
    expect(seen.args).toEqual(["first", "second"]);
    expect(existsSync(seen.path)).toBe(false);
    expect(existsSync(seen.path.replace(/\/[^/]+$/, ""))).toBe(false);
  });

  it("removes the file when the script fails, and the failure is still an error", () => {
    let path = "";
    try {
      runPython("import sys\nsys.stderr.write(sys.argv[-1])\nsys.exit(3)", [], "{}");
      throw new Error("the script's failure was swallowed");
    } catch (error) {
      path = String((error as { stderr?: string }).stderr ?? "");
      expect((error as { status?: number }).status).toBe(3);
    }
    expect(path).toMatch(/input\.json$/);
    expect(existsSync(path)).toBe(false);
  });

  it("does not read stdin: a script that waits on it ends at once, with nothing", () => {
    expect(runPython("import sys\nprint(repr(sys.stdin.read()))", [], "{}")).toBe("''\n");
    expect(runPython("import sys\nprint(repr(sys.stdin.read()))", [])).toBe("''\n");
  });

  it("passes no input file when there is no input, so the arguments are exactly the caller's", () => {
    expect(JSON.parse(runPython("import json, sys\nprint(json.dumps(sys.argv[1:]))", ["one", "two"])) as string[]).toEqual(["one", "two"]);
  });

  it("an empty input is still a file (an empty list of cases is a legal input)", () => {
    expect(runPython("import sys\nprint(len(open(sys.argv[-1]).read()))", [], "")).toBe("0\n");
  });
});
