// @vitest-environment jsdom
// The Documents step with the case-study site off (`site_on: false` in /api/ext/jobs): a draft is four files, Approve and its
// confirmation say nothing about a case-study link, a merge or a deploy, and a leftover link has no state to show.
import { describe, expect, it, vi } from "vitest";
import { docsState } from "../src/view-docs.js";
import { HOW_TO_APPROVE, HOW_TO_APPROVE_SITE_OFF, approveConfirmSiteOff, draftNamesFor } from "../src/docs-copy.js";
import { JOBS, click, json, makeEnv } from "./panel-env.js";

const ID = "2026-10-13-northwind-principal-ai-transformation";
const FOUR = ["resume.html", "resume.md", "cover.md", "claims.md"];
const SIX = [...FOUR, "link-intro.txt", "case.yaml"];
const RESUME = "Jordan-Example-Resume-Northwind.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Northwind.pdf";
const ODE = {
  ...JOBS[0], id: ID, company: "Ode", title: "Principal, AI Transformation", status: "pursue", materials: ["jd.md", ...FOUR],
  record_missing: [], record_missing_no_cover: [],
};
const IDLE = { state: "idle", kind: null, job: null, available: true, unavailable_reason: null };
const SITE_WORDS = /case[- ]study|case page|merge|deploy|Check again|stand-in|link intro/i;

const docs = (env) => env.q("[data-role=docs-section]");

function setup(job, { siteOn, extra = {} } = {}) {
  const live = { job };
  const env = makeEnv({
    jobs: [job],
    handlers: {
      "POST /api/ext/jobs": () => json({ jobs: [live.job], run: IDLE, ...(siteOn === undefined ? {} : { site_on: siteOn }) }),
      ...extra,
    },
  });
  return { env, live };
}

describe("the draft rule", () => {
  it("draftNamesFor drops the two site-only drafts with the site off and keeps all six otherwise", () => {
    expect(draftNamesFor(false).sort()).toEqual([...FOUR].sort());
    expect(draftNamesFor(true).sort()).toEqual([...SIX].sort());
    expect(draftNamesFor(undefined).sort()).toEqual([...SIX].sort());
  });

  it("four files are a draft with the site off, an incomplete one with the site on", () => {
    expect(docsState(ODE, false).kind).toBe("draft");
    expect(docsState(ODE, true).kind).toBe("draft-incomplete");
    expect(docsState(ODE).kind).toBe("draft-incomplete");
    expect(docsState({ ...ODE, materials: ["jd.md", "resume.md", "cover.md"] }, false).kind).toBe("draft-incomplete");
  });
});

describe("the panel with the site off", () => {
  it("shows a four-file draft as drafted, with the site-off How to approve steps, one Approve button, and no case-study word", async () => {
    const { env } = setup(ODE, { siteOn: false });
    await env.mount();
    expect(docs(env).dataset.state).toBe("draft");
    expect(env.qa("[data-role=draft-files] [data-role=material]").map((li) => li.dataset.name)).toEqual(["resume.md", "cover.md", "claims.md", "resume.html"]);
    expect(env.qa("[data-role=how-to-approve] li").map((li) => li.textContent)).toEqual(HOW_TO_APPROVE_SITE_OFF);
    expect(HOW_TO_APPROVE_SITE_OFF[2]).toBe("Press Approve documents. It checks the drafts and renders the resume and cover letter PDFs.");
    expect(HOW_TO_APPROVE_SITE_OFF).toHaveLength(HOW_TO_APPROVE.length);
    expect(docs(env).textContent).not.toMatch(SITE_WORDS);
    expect(env.q("button[data-action=approve-docs]")).not.toBeNull();
  });

  it("the confirmation says it renders the PDFs and publishes nothing; approving ends in a plain notice with no merge reminder", async () => {
    const { env, live } = setup(ODE, { siteOn: false, extra: { "POST /api/ext/approve": () => json({ ok: true, validate: 0 }) } });
    await env.mount();
    click(env.q("button[data-action=approve-docs]"));
    expect(env.q("[data-role=docs-confirm]").textContent).toContain(approveConfirmSiteOff("Ode"));
    expect(approveConfirmSiteOff("Ode")).toBe("This checks the drafts and renders the resume and cover letter PDFs for Ode. Nothing is published.");
    expect(env.q("[data-role=docs-confirm]").textContent).not.toMatch(SITE_WORDS);
    live.job = { ...ODE, status: "tailored", materials: [RESUME, COVER_PDF, ...ODE.materials], link_live: null, link_live_reason: null };
    click(env.q("button[data-action=confirm-approve]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/approve")).toHaveLength(1));
    await vi.waitFor(() => expect(docs(env).dataset.state).toBe("ready"));
    expect(docs(env).textContent).toContain("Approved.");
    expect(docs(env).textContent).not.toMatch(SITE_WORDS);
    expect(env.q("button[data-action=check-docs-link]")).toBeNull();
  });

  it("a leftover link that is not live shows no link state, no merge reminder and no Check again", async () => {
    const ready = { ...ODE, status: "tailored", materials: [RESUME, COVER_PDF, ...ODE.materials], link_live: false, link_live_reason: "site address unknown" };
    const { env } = setup(ready, { siteOn: false });
    await env.mount();
    expect(docs(env).dataset.state).toBe("ready");
    expect(env.q("[data-role=docs-link]")).toBeNull();
    expect(env.q("button[data-action=check-docs-link]")).toBeNull();
    expect(docs(env).textContent).not.toMatch(SITE_WORDS);
  });

  it("with the site on (or site_on absent) the panel is what it was: six files, the case-study words, the merge reminder", async () => {
    for (const siteOn of [true, undefined]) {
      const { env } = setup({ ...ODE, materials: ["jd.md", ...SIX] }, { siteOn });
      await env.mount();
      expect(env.qa("[data-role=how-to-approve] li").map((li) => li.textContent)).toEqual(HOW_TO_APPROVE);
      click(env.q("button[data-action=approve-docs]"));
      expect(env.q("[data-role=docs-confirm]").textContent).toContain("public case-study link");
      const four = setup(ODE, { siteOn });
      await four.env.mount();
      expect(docs(four.env).dataset.state).toBe("draft-incomplete");
    }
  });
});
