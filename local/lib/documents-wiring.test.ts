import { describe, expect, it } from "vitest";
import { documentsSiteView } from "./documents-wiring";

const FOUR = ["jd.md", "resume.html", "resume.md", "cover.md", "claims.md"];
const SIX = [...FOUR, "case.yaml", "link-intro.txt"];
const TOKEN = "tok-0123456789abcdefghijklmnopqrstuv";
const job = (over: Partial<{ status: string; materials: string[]; link_token: string | null }> = {}) => ({ status: "tailored", materials: FOUR, link_token: TOKEN, ...over });

describe("what the job page hands the Documents step", () => {
  it("site off: four files are a draft, a leftover link token is no link, and no live check is wanted", () => {
    const view = documentsSiteView(job(), { site_on: false, site_url: null });
    expect(view).toEqual({ siteOn: false, draftReady: true, draftFiles: ["resume.html", "resume.md", "cover.md", "claims.md"], hasLink: false, checkLive: false });
  });

  it("site off: an old case.yaml still counts as a file of the folder, so it stays reachable", () => {
    expect(documentsSiteView(job({ materials: [...FOUR, "case.yaml"] }), { site_on: false, site_url: null }).draftFiles).toContain("case.yaml");
  });

  it("site off: a draft with a missing file is not ready", () => {
    expect(documentsSiteView(job({ materials: FOUR.filter((n) => n !== "claims.md") }), { site_on: false, site_url: null }).draftReady).toBe(false);
  });

  it("site on: all six files are needed, the link is the job's token, and a tailored job with a token is checked", () => {
    const on = documentsSiteView(job({ materials: SIX }), { site_on: true, site_url: "https://site.example" });
    expect(on).toMatchObject({ siteOn: true, draftReady: true, hasLink: true, checkLive: true });
    expect(documentsSiteView(job(), { site_on: true, site_url: "https://site.example" }).draftReady).toBe(false);
  });

  it("an older bundle with no site_on reads as on; no token means no link and no check; a pursue job is not checked", () => {
    expect(documentsSiteView(job({ materials: SIX }), { site_url: null })).toMatchObject({ siteOn: true, hasLink: true, checkLive: true });
    expect(documentsSiteView(job({ link_token: null }), { site_on: true, site_url: null })).toMatchObject({ hasLink: false, checkLive: false });
    expect(documentsSiteView(job({ status: "pursue" }), { site_on: true, site_url: null }).checkLive).toBe(false);
  });
});
