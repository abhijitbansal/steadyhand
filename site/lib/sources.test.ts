import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SOURCE_LABELS, sourceLabel, sourcesChip, sourcesFor } from "./sources";

describe("sourceLabel", () => {
  it("words every source and falls back to the raw word", () => {
    expect(sourceLabel("ats")).toBe("Auto search (company job board)");
    expect(sourceLabel("linkedin-alert")).toBe("LinkedIn job alert");
    expect(sourceLabel("linkedin-browse")).toBe("LinkedIn search");
    expect(sourceLabel("recruiter-email")).toBe("Recruiter email");
    expect(sourceLabel("manual")).toBe("Added by hand");
    expect(sourceLabel("referral")).toBe("Referral");
    expect(sourceLabel("web-search")).toBe("Web search");
    expect(sourceLabel("carrier-pigeon")).toBe("carrier-pigeon");
    expect(Object.keys(SOURCE_LABELS)).toHaveLength(7);
  });

  it("sourcesChip is the first label, +N for the rest, and null with none", () => {
    expect(sourcesChip(["linkedin-alert"])).toBe("LinkedIn job alert");
    expect(sourcesChip(["ats", "linkedin-alert", "referral"])).toBe("Auto search (company job board) +2");
    expect(sourcesChip([])).toBeNull();
    expect(sourcesChip(undefined)).toBeNull();
  });

  it("sourcesFor maps job id to sources for the owner tier and never reads the rows for the shared tier", () => {
    const rows = [{ id: "a", sources: ["ats"] }, { id: "b", sources: [] }, { id: "c" }];
    expect(sourcesFor("owner", () => rows)).toEqual({ a: ["ats"] });
    const load = vi.fn(() => rows);
    expect(sourcesFor("shared", load)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("the hosted mission-control page hands the owner bundle's sources to the view, through sourcesFor", () => {
    const page = readFileSync(path.join(__dirname, "..", "app", "mc", "page.tsx"), "utf8");
    expect(page).toMatch(/sourcesFor\(tier, \(\) => loadBundle\("owner"\)\.jobs\)/);
    expect(page).toMatch(/<MissionControlView[^]*\bsources=\{sources\}/);
  });

  it("does not read inherited object keys as sources", () => {
    expect(sourceLabel("constructor")).toBe("constructor");
    expect(sourceLabel("toString")).toBe("toString");
  });
});
