import { describe, expect, it } from "vitest";
import { casePreviewOpen } from "./draft-links";

describe("the case page preview is open only for a draft job and only with the site on", () => {
  it("pursue and tailored, site on or unknown", () => {
    for (const status of ["pursue", "tailored"]) {
      expect(casePreviewOpen(status, true), status).toBe(true);
      expect(casePreviewOpen(status, undefined), status).toBe(true);
    }
  });

  it("site off: closed for every status, so /jobs/<id>/case-preview is a not-found page", () => {
    for (const status of ["pursue", "tailored", "applied"]) expect(casePreviewOpen(status, false), status).toBe(false);
  });

  it("other statuses stay closed with the site on", () => {
    for (const status of ["found", "scored", "applied", "screen"]) expect(casePreviewOpen(status, true), status).toBe(false);
  });
});
