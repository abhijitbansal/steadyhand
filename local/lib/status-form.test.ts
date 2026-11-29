import { describe, expect, it } from "vitest";
import { statusPayload } from "./status-form";

describe("statusPayload", () => {
  it("sends the apply method only when one was chosen", () => {
    expect(statusPayload("job-1", "screen", "referral")).toEqual({ action: "set-status", job: "job-1", status: "screen", applyMethod: "referral" });
    expect(statusPayload("job-1", "screen", "")).toEqual({ action: "set-status", job: "job-1", status: "screen" });
    expect("applyMethod" in statusPayload("job-1", "screen", "")).toBe(false);
  });
});
