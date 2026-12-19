import { describe, expect, it } from "vitest";
import { bypassNote, changeOptions, nextMove, stageSummary, statusDetail, stageView } from "./stages";
import { ENUMS } from "./stages-fixture";

describe("stageView", () => {
  it("puts every real status under its stage", () => {
    const expected: Record<string, string> = {
      found: "found", scored: "found", pursue: "pursuing", tailored: "pursuing", applied: "applied", ghosted: "applied",
      screen: "interviewing", interview: "interviewing", offer: "interviewing",
      accepted: "closed", declined: "closed", rejected: "closed", withdrawn: "closed", skip: "closed",
    };
    for (const [status, stage] of Object.entries(expected)) {
      const view = stageView(status, ENUMS);
      expect(view.stage?.id, status).toBe(stage);
      expect(view.unknown, status).toBe(false);
    }
  });

  it("shows ghosted as no reply and offer as Offer, and every other status by its raw name", () => {
    expect(statusDetail("ghosted", ENUMS)).toBe("no reply");
    expect(statusDetail("offer", ENUMS)).toBe("Offer");
    expect(statusDetail("tailored", ENUMS)).toBe("tailored");
  });

  it("an unknown status shows its raw name under the first stage and never throws", () => {
    const view = stageView("mystery", ENUMS);
    expect(view).toMatchObject({ unknown: true, index: 0, detail: "mystery" });
    expect(view.stage?.id).toBe("found");
    expect(nextMove("mystery", ENUMS)).toEqual({ kind: "disabled", reason: "This status is not one the manager knows. Use Advanced to change it." });
    expect(changeOptions("mystery", ENUMS)).toEqual([]);
  });

  it("copes with an empty stage map", () => {
    const empty = { ...ENUMS, stages: [] };
    expect(stageView("pursue", empty)).toMatchObject({ unknown: true, stage: null, detail: "pursue" });
    expect(nextMove("pursue", empty).kind).toBe("disabled");
  });
});

describe("stageSummary", () => {
  it("is the stage then the real status", () => {
    expect(stageSummary("tailored", ENUMS)).toBe("Pursuing · tailored");
    expect(stageSummary("ghosted", ENUMS)).toBe("Applied · no reply");
    expect(stageSummary("offer", ENUMS)).toBe("Interviewing · Offer");
    expect(stageSummary("applied", ENUMS)).toBe("applied"); // the status already names the stage
  });

  it("an unknown status is its raw name alone", () => {
    expect(stageSummary("mystery", ENUMS)).toBe("mystery");
  });
});

describe("nextMove", () => {
  it("scored moves to pursue with one press", () => {
    expect(nextMove("scored", ENUMS)).toEqual({ kind: "set", status: "pursue", label: "Move to Pursuing" });
  });

  it("found cannot reach pursue: disabled and says score it first", () => {
    expect(nextMove("found", ENUMS)).toEqual({ kind: "disabled", reason: "Score it first." });
  });

  it("pursuing never offers an applied move, it points at the panel", () => {
    for (const status of ["pursue", "tailored"]) {
      expect(nextMove(status, ENUMS)).toEqual({ kind: "disabled", reason: "Approve the documents first. Once the job is tailored, record the application from the panel after you submit it, or with Record application, which shows here once the job is tailored." });
    }
  });

  it("applied and no reply move to screen", () => {
    for (const status of ["applied", "ghosted"]) expect(nextMove(status, ENUMS)).toEqual({ kind: "set", status: "screen", label: "Move to Interviewing" });
  });

  it("the interviewing stage offers a menu of the allowed closing statuses with no default", () => {
    expect(nextMove("screen", ENUMS)).toEqual({
      kind: "menu", label: "Close this job",
      options: [{ status: "rejected", label: "rejected" }, { status: "withdrawn", label: "withdrawn" }],
    });
    const offer = nextMove("offer", ENUMS);
    expect(offer.kind === "menu" && offer.options.map((o) => o.status)).toEqual(["accepted", "declined", "withdrawn"]);
    const interview = nextMove("interview", ENUMS);
    expect(interview.kind === "menu" && interview.options.map((o) => o.status)).toEqual(["rejected", "withdrawn"]); // not interview (same stage), not offer
  });

  it("a closed job has no next stage", () => {
    for (const status of ["rejected", "withdrawn", "accepted", "declined", "skip"]) expect(nextMove(status, ENUMS)).toEqual({ kind: "end" });
  });

  it("a primary move the transitions do not allow is disabled, not offered", () => {
    const stuck = { ...ENUMS, transitions: { ...ENUMS.transitions, scored: ["skip"] } };
    expect(nextMove("scored", stuck)).toEqual({ kind: "disabled", reason: "Score it first." });
  });
});

describe("changeOptions", () => {
  it("lists every allowed next status under its stage", () => {
    expect(changeOptions("interview", ENUMS)).toEqual([
      { status: "offer", stage: "Interviewing", label: "Offer" },
      { status: "rejected", stage: "Closed", label: "rejected" },
      { status: "withdrawn", stage: "Closed", label: "withdrawn" },
    ]);
  });

  it("a pursuing job is offered only skip and withdrawn: tailored, applied and screen skip a procedure", () => {
    expect(changeOptions("pursue", ENUMS).map((o) => o.status)).toEqual(["skip", "withdrawn"]);
    expect(changeOptions("tailored", ENUMS).map((o) => o.status)).toEqual(["withdrawn"]);
    for (const status of ["pursue", "tailored"]) {
      const offered = changeOptions(status, ENUMS).map((o) => o.status);
      for (const skipped of ["tailored", "applied", "screen"]) expect(offered, `${status} -> ${skipped}`).not.toContain(skipped);
    }
    expect(ENUMS.transitions.tailored).toContain("applied"); // the transitions are real; only the quiet menu limits them
  });

  it("a found job cannot be marked scored from the quiet menu: scoring does that", () => {
    expect(changeOptions("found", ENUMS).map((o) => o.status)).toEqual(["skip"]);
    expect(ENUMS.transitions.found).toContain("scored");
  });

  it("no quiet option from any status lands on a status a procedure owns", () => {
    for (const status of Object.keys(ENUMS.transitions)) {
      const offered = changeOptions(status, ENUMS).map((o) => o.status);
      for (const owned of ["scored", "tailored", "applied"]) expect(offered, `${status} -> ${owned}`).not.toContain(owned);
    }
  });

  it("skip can reopen and a finished job has nothing", () => {
    expect(changeOptions("skip", ENUMS).map((o) => o.status)).toEqual(["pursue"]);
    expect(changeOptions("withdrawn", ENUMS)).toEqual([]);
  });

  it("drops the status the job is already in", () => {
    expect(changeOptions("scored", ENUMS).map((o) => o.status)).toEqual(["pursue", "skip"]);
    expect(changeOptions("interview", ENUMS).map((o) => o.status)).toEqual(["offer", "rejected", "withdrawn"]);
  });

  it("uses the display label for ghosted and offer", () => {
    expect(changeOptions("applied", ENUMS).find((o) => o.status === "ghosted")?.label).toBe("no reply");
  });
});

describe("bypassNote", () => {
  it("names what a by-hand move out of Pursuing skips", () => {
    expect(bypassNote("tailored", "applied", ENUMS)).toContain("the application record is skipped");
    expect(bypassNote("pursue", "tailored", ENUMS)).toContain("the application record is skipped");
    expect(bypassNote("pursue", "screen", ENUMS)).not.toBeNull();
  });

  it("says nothing for a quiet move, for staying put, for a move the model forbids, or for a stage without a limit", () => {
    expect(bypassNote("pursue", "skip", ENUMS)).toBeNull();
    expect(bypassNote("pursue", "pursue", ENUMS)).toBeNull();
    expect(bypassNote("pursue", "offer", ENUMS)).toBeNull(); // not allowed from pursue at all: jf refuses it
    expect(bypassNote("applied", "screen", ENUMS)).toBeNull();
    expect(bypassNote("mystery", "applied", ENUMS)).toBeNull();
  });

  it("a found job set to scored by hand is told scoring is skipped", () => {
    expect(bypassNote("found", "scored", ENUMS)).toBe("Setting this by hand means scoring is skipped.");
  });
});
