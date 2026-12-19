import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BRANCH_FIRST, FIND_SCRATCH_GLOBS, TRUNK_BRANCHES, branchRefusal, chipIsAlert, chipText, countsOf, isFindScratch, isUnsafeBranch, isWriteTemp, parseGitCounts, parseGitStatus, type GitStatus } from "./git-status";
import { runPython } from "./runner-rules-support";

const STATUS: GitStatus = { branch: "jobs/x", detached: false, upstream: "origin/jobs/x", ahead: 1, behind: 2, changed: [{ path: "tracker/a.md", state: "modified", allowed: true }] };

describe("the words the page shares with `jf git`", () => {
  it("BRANCH_FIRST is exactly the constant in jobfinder/gitops.py: one sentence, checked here", () => {
    const source = readFileSync(path.resolve(import.meta.dirname, "..", "..", "jobfinder", "gitops.py"), "utf8");
    const match = /^BRANCH_FIRST = "(.*)"$/m.exec(source);
    expect(match?.[1]).toBe(BRANCH_FIRST);
  });

  it("the refusal reads like `jf git commit`'s own: `Commit will not run on <branch>: ...`", () => {
    expect(branchRefusal({ branch: "main", detached: false })).toBe(`Commit will not run on main: ${BRANCH_FIRST}.`);
    expect(branchRefusal({ branch: "Master", detached: false })).toBe(`Commit will not run on Master: ${BRANCH_FIRST}.`);
    expect(branchRefusal({ branch: null, detached: true })).toBe(`Commit will not run on a detached HEAD: ${BRANCH_FIRST}.`);
    expect(branchRefusal({ branch: "jobs/x", detached: false })).toBeNull();
  });
});

describe("the branch refusal is one rule in Python and in the TypeScript that applies it", () => {
  const REPO = path.resolve(import.meta.dirname, "..", "..");
  // every spelling the rule has to get the same answer for: trunks in any case, HEAD in any case, the ref-prefixed names, near misses, and the characters whose case folding differs between languages
  const NAMES = [
    "main", "Main", "MAIN", "master", "Master", "MASTER", "mAsTeR", "HEAD", "head", "Head", "heads/x", "heads/", "refs/heads/x", "refs/x", "refs/", "Heads/x", "REFS/x",
    "topic/main", "main2", "mainx", "xmain", "main/x", "jobs/2026-10-26", "jobs/2026-10-26-local", "feature", "feat/head", "headx", "worktree-New-Improvements", "origin/main",
    "maſter", "MAİN", "maın", "ß", "masſer", "",
  ];
  const python = JSON.parse(runPython(
    `import json, sys
sys.path.insert(0, sys.argv[1])
from jobfinder import gitops, localbranch
names = json.load(open(sys.argv[-1]))
print(json.dumps({"first": gitops.BRANCH_FIRST, "trunks": [list(gitops.TRUNKS), list(localbranch.TRUNKS)], "unsafe": [gitops._unsafe_name(n) for n in names], "trunk": [gitops._is_trunk(n) for n in names]}))`,
    [REPO], JSON.stringify(NAMES),
  )) as { first: string; trunks: string[][]; unsafe: boolean[]; trunk: boolean[] };

  it("the words and the trunk set are the same in gitops.py, localbranch.py and the TypeScript", () => {
    expect(BRANCH_FIRST).toBe(python.first);
    expect(python.trunks[0]).toEqual(python.trunks[1]);
    expect([...TRUNK_BRANCHES]).toEqual(python.trunks[0]);
  });

  it("every name gets the same verdict from `_unsafe_name` in gitops.py and from isUnsafeBranch", () => {
    NAMES.forEach((name, i) => expect(isUnsafeBranch(name), JSON.stringify(name)).toBe(python.unsafe[i]));
    expect(python.unsafe.filter(Boolean).length).toBeGreaterThan(15); // the table does hold refusals: an all-false answer on both sides would prove nothing
    expect(python.unsafe.filter((value) => !value).length).toBeGreaterThan(8);
  });

  it("branchRefusal says the same thing for exactly the names gitops refuses, with gitops's sentence", () => {
    NAMES.forEach((name, i) => {
      if (name === "") return; // a branch has a name
      const said = branchRefusal({ branch: name, detached: false });
      expect(said === null, JSON.stringify(name)).toBe(!python.unsafe[i]);
      if (said !== null) expect(said).toBe(`Commit will not run on ${name}: ${python.first}.`);
    });
  });

  it("the runner has no copy of its own: it takes the words and the rule from here", () => {
    const runner = readFileSync(path.join(REPO, "local", "lib", "runner-availability.ts"), "utf8"); // `availability` moved here from runner.ts
    expect(runner).not.toMatch(/^const (TRUNKS|BRANCH_FIRST)\b/m);
    expect(runner).toContain("isUnsafeBranch(branch)");
    expect(runner).toMatch(/import \{[^}]*\bBRANCH_FIRST\b[^}]*\bisUnsafeBranch\b[^}]*\} from "\.\/git-status"/);
  });
});

describe("a find run's scratch files", () => {
  it("FIND_SCRATCH_GLOBS is exactly SCRATCH_GLOBS in jobfinder/candidates_schema.py (which `jf validate` and `jf candidates finish` use)", () => {
    const repo = path.resolve(import.meta.dirname, "..", "..");
    const out = execFileSync("uv", ["run", "python", "-c", "import json; from jobfinder.candidates_schema import SCRATCH_GLOBS; print(json.dumps(list(SCRATCH_GLOBS)))"], { cwd: repo, encoding: "utf8" });
    expect([...FIND_SCRATCH_GLOBS]).toEqual(JSON.parse(out));
  });

  it("isFindScratch matches those names directly inside a run folder and nothing else", () => {
    const run = "tracker/candidates/2026-10-26-find-0a1b2c3d";
    for (const name of ["posting-1.json", "posting-25.json", "mail-3.txt", "link.txt", "links.json", "request.json", ".candidates-ab12.tmp"]) expect(isFindScratch(`${run}/${name}`), name).toBe(true); // links.json: the batch link lookup's file starts unticked
    for (const rest of ["candidates.json", "posting.json", "posting-1.txt", "mail-1.json", "notes/link.txt", "link.txt.bak"]) expect(isFindScratch(`${run}/${rest}`), rest).toBe(false);
    for (const elsewhere of ["tracker/jobs/2026-10-21-acme-vp/link.txt", "tracker/candidates/link.txt", "link.txt", "tracker/candidates/2026-10-26-find-0a1b2c3d/x/posting-1.json"]) expect(isFindScratch(elsewhere), elsewhere).toBe(false);
  });
});

describe("the temp file of an atomic write under tracker/", () => {
  it("isWriteTemp matches a dot file ending .tmp anywhere under tracker/ and nothing else", () => {
    for (const temp of ["tracker/.INDEX.md.4242.tmp", "tracker/jobs/2026-10-21-acme-vp/.job.md.4242.ab12cd34.tmp", "tracker/jobs/x/messages/.m.md.1.aa.tmp", "tracker/candidates/2026-10-26-find-0a1b2c3d/.candidates-ab12.tmp"]) {
      expect(isWriteTemp(temp), temp).toBe(true);
    }
    for (const other of ["tracker/INDEX.md", "tracker/jobs/x/job.md", "tracker/jobs/x/notes.tmp", "tracker/jobs/x/.hidden", "profile/.x.tmp", ".x.tmp", "tracker/.tmp", "tracker/jobs/x/.job.md.tmp.bak"]) {
      expect(isWriteTemp(other), other).toBe(false);
    }
  });
});

describe("counts", () => {
  it("are the branch and three numbers, with no path", () => {
    expect(countsOf(STATUS)).toEqual({ branch: "jobs/x", ahead: 1, behind: 2, changed: 1 });
    expect(JSON.stringify(countsOf(STATUS))).not.toContain("tracker");
  });

  it("parse from the known keys only", () => {
    expect(parseGitCounts({ branch: "b", ahead: 0, behind: 0, changed: 0, files: ["x"] })).toEqual({ branch: "b", ahead: 0, behind: 0, changed: 0 });
    for (const bad of [null, [], "x", { branch: 5, ahead: 0, behind: 0, changed: 0 }, { branch: null, ahead: -1, behind: 0, changed: 0 }, { branch: null, ahead: 0, behind: 0.5, changed: 0 }, { branch: null, ahead: 0, behind: 0 }]) {
      expect(parseGitCounts(bad)).toBeNull();
    }
  });

  it("chip text and alert", () => {
    expect(chipText({ branch: null, ahead: 2, behind: 3, changed: 4 })).toBe("4 changed · 2 to push · 3 behind");
    expect(chipIsAlert({ branch: null, ahead: 0, behind: 0, changed: 0 })).toBe(false);
    expect(chipIsAlert({ branch: null, ahead: 0, behind: 1, changed: 0 })).toBe(true);
  });
});

describe("parseGitStatus", () => {
  it("rebuilds from the known keys", () => {
    const parsed = parseGitStatus(JSON.stringify({ ...STATUS, diff: "SECRET" }));
    expect(parsed).toEqual(STATUS);
  });

  it("is null for anything else", () => {
    for (const bad of ["not json", "[]", JSON.stringify({ ...STATUS, ahead: "1" }), JSON.stringify({ ...STATUS, changed: [{ path: "a", state: "weird", allowed: true }] })]) {
      expect(parseGitStatus(bad)).toBeNull();
    }
  });
});
