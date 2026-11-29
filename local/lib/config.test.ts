import { describe, expect, it } from "vitest";
import { localConfig, sessionBranch } from "./config";

const ENV = {
  JF_ROOT: "/r",
  JF_PYTHON: "/usr/bin/python3",
  JF_LOCAL_PORT: "4827",
  JF_LOCAL_UI_TOKEN: "tok",
  JF_LOCAL_PAIR_TOKEN_FILE: "/c/pair-token",
  JF_LOCAL_REPO: "/repo",
};

describe("localConfig", () => {
  it("reads the launcher environment", () => {
    expect(localConfig(ENV)).toEqual({ root: "/r", python: "/usr/bin/python3", port: 4827, uiToken: "tok", pairTokenFile: "/c/pair-token", repo: "/repo" });
  });

  it("throws naming each missing variable, never a value", () => {
    for (const name of Object.keys(ENV)) {
      const { [name]: _gone, ...rest } = ENV as Record<string, string>;
      expect(() => localConfig(rest)).toThrow(name);
    }
    expect(() => localConfig({ ...ENV, JF_LOCAL_UI_TOKEN: "" })).toThrow("JF_LOCAL_UI_TOKEN");
  });

  it("rejects a bad port", () => {
    for (const port of ["abc", "0", "70000", "-1", "48 27", "4827.5"]) {
      expect(() => localConfig({ ...ENV, JF_LOCAL_PORT: port })).toThrow("JF_LOCAL_PORT");
    }
  });
});

describe("sessionBranch", () => {
  it("returns the launcher's branch name for display", () => {
    expect(sessionBranch({ JF_LOCAL_BRANCH: "jobs/2026-10-25-local" })).toBe("jobs/2026-10-25-local");
  });

  it("is null when unset or empty", () => {
    expect(sessionBranch({})).toBeNull();
    expect(sessionBranch({ JF_LOCAL_BRANCH: "" })).toBeNull();
  });

  it("ignores anything that is not a plain branch name", () => {
    for (const bad of ["a b", "x<script>", "x\ny", "a".repeat(101), "-rf", "a..b", "`id`"]) {
      expect(sessionBranch({ JF_LOCAL_BRANCH: bad })).toBeNull();
    }
  });

  it("does not change what localConfig returns", () => {
    expect(localConfig({ ...ENV, JF_LOCAL_BRANCH: "main" })).toEqual(localConfig(ENV));
  });
});
