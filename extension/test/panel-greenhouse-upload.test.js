// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, makeEnv } from "./panel-env.js";

// The panel on the new Greenhouse job board page (fixture: tests/fixtures/forms/greenhouse_board_upload.html, see its header comment).
const HTML = readFileSync(join(import.meta.dirname, "..", "..", "tests", "fixtures", "forms", "greenhouse_board_upload.html"), "utf8");
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER = "Jordan-Example-Cover-Letter-Acme.pdf";
const MATERIALS = [RESUME, COVER, "Jordan-Example-Cover-Letter-Acme.txt"];

describe("a Greenhouse job board page", () => {
  const job = { ...JOBS[0], materials: MATERIALS, link_live: true };
  const options = { html: HTML, jobs: [job], planSpec: { "First Name": { action: "fill", key: "first-name", value: "Jordan" } } };

  it("asks the manager only about the fields it can answer, and lists no upload field as 'no bank entry matches'", async () => {
    const env = makeEnv(options);
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    expect(env.callsTo("/api/ext/fillplan")[0].body.fields.map((f) => f.label)).toEqual(["First Name"]);
    const labels = env.qa("[data-role=plan-row]").map((row) => row.dataset.label);
    expect(labels).toEqual(["First Name"]);
    expect(env.text()).not.toMatch(/\bAttach\b.*Fill yourself/s);
  });

  it("tells the applicant that the upload fields belong to Fill and attach", async () => {
    const env = makeEnv(options);
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    const note = env.q("[data-role=upload-fields]");
    expect(note.textContent).toContain("Resume/CV");
    expect(note.textContent).toContain("Cover Letter");
    expect(note.textContent).toMatch(/Fill and attach/);
  });

  it("Fill and attach puts the resume and the cover letter into the two fields", async () => {
    const env = makeEnv({ ...options, handlers: { "POST /api/ext/file": (body, parsed) => new Response(`bytes of ${parsed.searchParams.get("name")}`, { status: 200 }) } });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-done], [data-role=attach-stopped]")).not.toBeNull());
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
    const doc = env.page.window.document;
    expect(env.shim.filesOf(doc.getElementById("resume")).map((f) => f.name)).toEqual([RESUME]);
    expect(env.shim.filesOf(doc.getElementById("cover_letter")).map((f) => f.name)).toEqual([COVER]);
    expect(env.q("[data-role=attach-review]")).toBeNull();
  });
});
