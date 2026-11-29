import { describe, expect, it } from "vitest";
import { DISMISS_PRESETS, EMAIL_CLAIM_NOTE, EMPTY_DRAFT, finalNote, handoffDraft, pickPreset, saveLabel, stageOffer } from "./dismiss-presets";
import { ENUMS } from "./stages-fixture";

const { transitions: TRANSITIONS, status_labels: LABELS } = ENUMS;
const offer = (preset: Parameters<typeof stageOffer>[0], status: string) => stageOffer(preset, status, TRANSITIONS, LABELS);

describe("dismiss presets", () => {
  it("are No response, Got a rejection and I withdrew, each with its reason and the stage it offers", () => {
    expect(DISMISS_PRESETS.map((p) => [p.id, p.label, p.reason, p.status])).toEqual([
      ["no-response", "No response", "No response", "ghosted"],
      ["rejected", "Got a rejection", "Got a rejection", "rejected"],
      ["withdrawn", "I withdrew", "I withdrew", "withdrawn"],
    ]);
  });

  it("offer a stage only when the job's current status allows that move, labelled the way the manager labels it", () => {
    expect(offer("no-response", "applied")).toEqual({ status: "ghosted", label: "no reply", final: false });
    expect(offer("rejected", "applied")).toEqual({ status: "rejected", label: "rejected", final: true });
    expect(offer("withdrawn", "screen")).toEqual({ status: "withdrawn", label: "withdrawn", final: true });
    // ghosted is not allowed from screen, and nothing moves a pursued job to rejected
    expect(offer("no-response", "screen")).toBeNull();
    expect(offer("rejected", "pursue")).toBeNull();
    // an unknown status, a status with no moves and no preset offer nothing
    expect(offer("rejected", "no-such-status")).toBeNull();
    expect(offer("rejected", "rejected")).toBeNull();
    expect(offer(null, "applied")).toBeNull();
  });

  it("picking a preset fills the reason and ticks the stage box when a move is offered", () => {
    const picked = pickPreset(EMPTY_DRAFT, "rejected", "applied", TRANSITIONS, LABELS);
    expect(picked).toEqual({ reason: "Got a rejection", preset: "rejected", mark: true, claimed: false });
  });

  it("picking a preset whose move is not allowed still fills the reason, with the box unticked", () => {
    expect(pickPreset(EMPTY_DRAFT, "no-response", "screen", TRANSITIONS, LABELS)).toEqual({ reason: "No response", preset: "no-response", mark: false, claimed: false });
  });

  it("picking another preset replaces the reason; picking the same one again clears the choice but keeps the text", () => {
    const first = pickPreset(EMPTY_DRAFT, "no-response", "applied", TRANSITIONS, LABELS);
    const second = pickPreset(first, "withdrawn", "applied", TRANSITIONS, LABELS);
    expect(second).toEqual({ reason: "I withdrew", preset: "withdrawn", mark: true, claimed: false });
    expect(pickPreset(second, "withdrawn", "applied", TRANSITIONS, LABELS)).toEqual({ reason: "I withdrew", preset: null, mark: false, claimed: false });
  });

  it("the Save button says what it also does", () => {
    expect(saveLabel(null, false)).toBe("Save");
    expect(saveLabel({ status: "rejected", label: "rejected", final: true }, false)).toBe("Save");
    expect(saveLabel({ status: "rejected", label: "rejected", final: true }, true)).toBe("Dismiss and mark rejected");
    expect(saveLabel({ status: "ghosted", label: "no reply", final: false }, true)).toBe("Dismiss and mark no reply");
  });

  it("a final move carries one short sentence saying so; a move that can be undone carries none", () => {
    expect(finalNote({ status: "rejected", label: "rejected", final: true })).toBe("Rejected is final: it cannot be changed back.");
    expect(finalNote({ status: "withdrawn", label: "withdrawn", final: true })).toBe("Withdrawn is final: it cannot be changed back.");
    expect(finalNote({ status: "ghosted", label: "no reply", final: false })).toBeNull();
    expect(finalNote(null)).toBeNull();
  });

  it("a chip fills the Reason only when it is empty or still holds another chip's text; typed text is never overwritten", () => {
    const typed = { ...EMPTY_DRAFT, reason: "They said the role was frozen" };
    expect(pickPreset(typed, "no-response", "applied", TRANSITIONS, LABELS)).toEqual({ reason: "They said the role was frozen", preset: "no-response", mark: true, claimed: false });
    expect(pickPreset({ ...EMPTY_DRAFT, reason: "   " }, "rejected", "applied", TRANSITIONS, LABELS).reason).toBe("Got a rejection");
    const edited = pickPreset(pickPreset(EMPTY_DRAFT, "no-response", "applied", TRANSITIONS, LABELS), "withdrawn", "applied", TRANSITIONS, LABELS);
    expect(edited.reason).toBe("I withdrew"); // the first chip's own text is replaced, as before
  });

  it("a handoff from Check email picks the chip but leaves the stage box unticked, and says the claim came from an email", () => {
    const handed = handoffDraft(EMPTY_DRAFT, "rejected", "applied", TRANSITIONS, LABELS);
    expect(handed).toEqual({ reason: "Got a rejection", preset: "rejected", mark: false, claimed: true });
    expect(EMAIL_CLAIM_NOTE).toBe("Claude reported this from an email. Read the message before marking the job rejected.");
    // typed text survives a handoff too
    expect(handoffDraft({ ...EMPTY_DRAFT, reason: "waiting" }, "rejected", "applied", TRANSITIONS, LABELS).reason).toBe("waiting");
    // a chip that Jordan presses afterwards is his own: ticked, and no longer claimed
    expect(pickPreset(handed, "withdrawn", "applied", TRANSITIONS, LABELS)).toMatchObject({ preset: "withdrawn", mark: true, claimed: false });
    // pressing the handed chip again unpicks it and drops the claim
    expect(pickPreset(handed, "rejected", "applied", TRANSITIONS, LABELS)).toMatchObject({ preset: null, mark: false, claimed: false });
  });
});
