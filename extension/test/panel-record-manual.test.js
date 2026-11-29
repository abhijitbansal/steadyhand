// @vitest-environment jsdom
// Record without field values: the thank-you page has no fields, so Mark applied finds nothing to read back and the panel offers
// a record built from the files the applicant sent, the method and any answers typed by hand.
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, json, makeEnv, setChecked, setValue } from "./panel-env.js";
import { COVER_PDF, COVER_TXT, RESUME, TAILORED } from "./watch-env.js";
import { saveRecordSnapshot } from "../src/bindings.js";

const THANK_YOU = "<!doctype html><body><p>Thank you for applying</p></body>";
const COVER_TEXT_HELP_START = "A cover letter PDF went in, but this job has no";

async function offered(options = {}) {
  const env = makeEnv({ html: THANK_YOU, planSpec: {}, jobs: [TAILORED], ...options });
  env.app = await env.mount();
  setChecked(env.q("input[name=confirm]"), true);
  click(env.q("button[data-action=record]"));
  await vi.waitFor(() => expect(env.q("[data-role=record-manual]")).not.toBeNull());
  return env;
}
const SNAPSHOT_URL = "https://boards.greenhouse.io/acme/jobs/101";
const SNAPSHOT_ROWS = [
  { label: "First name", type: "text", value: "A", source: "bank", canonical_key: "first-name", read_back: true },
  { label: "Why this role?", type: "textarea", value: "A drafted answer.", source: "generated", read_back: true },
  { label: "Expected salary", type: "text", value: "[withheld]", source: "user", read_back: true },
];
async function withSnapshot(options = {}) {
  const env = makeEnv({ html: THANK_YOU, planSpec: {}, jobs: [TAILORED], ...options });
  await saveRecordSnapshot(env.session, 11, { job: TAILORED.id, tabUrl: SNAPSHOT_URL, how: "listing", ats: "greenhouse", rows: options.rows ?? SNAPSHOT_ROWS.slice(0, 1), uploadedNames: [] });
  env.app = await env.mount();
  setChecked(env.q("input[name=confirm]"), true);
  click(env.q("button[data-action=record]"));
  await vi.waitFor(() => expect(env.q("[data-role=record-saved]")).not.toBeNull());
  return env;
}
const recordCalls = (env) => env.callsTo("/api/ext/record");
const send = async (env) => {
  setChecked(env.q("input[name=confirm]"), true);
  click(env.q("button[data-action=record-manual]"));
  await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
  return recordCalls(env)[0].body;
};

describe("the manual record is offered when Mark applied finds no field values", () => {
  it("shows the resume select, the cover choices, the method select and an Add an answer row", async () => {
    const env = await offered();
    const box = env.q("[data-role=record-manual]");
    expect([...box.querySelector("select[name=manual-resume]").options].map((o) => o.value)).toEqual([RESUME]);
    expect([...box.querySelector("select[name=manual-cover]").options].map((o) => o.value)).toEqual([COVER_PDF, COVER_TXT, "pasted", "none"]);
    expect(box.querySelector("select[name=manual-method]").value).toBe("ats");
    expect(box.querySelector("button[data-action=add-manual-answer]")).not.toBeNull();
    expect(box.querySelector("button[data-action=record-manual]")).not.toBeNull();
  });

  it("is not offered while the page holds values to record (the normal Mark applied runs instead)", async () => {
    const env = makeEnv({ html: "<!doctype html><body><label>First name <input name=first></label></body>", jobs: [TAILORED] });
    await env.mount();
    env.typeInPage("first", "Typed");
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    expect(env.q("[data-role=record-manual]")).toBeNull();
  });

  it("is offered next to the saved answers when a record snapshot is kept for the tab (no dead end when the banner never came)", async () => {
    const env = await withSnapshot();
    expect(env.q("[data-role=record-error]")).toBeNull(); // a thank-you page is not a failure (the 2026-11-28 report)
    expect(env.q("[data-role=record-no-fields]").textContent).toContain("saved answers");
    expect(env.q("[data-role=record-manual]")).not.toBeNull();
    expect(env.q("[data-role=record-saved]")).not.toBeNull();
    expect(env.q("[data-role=record-saved]").textContent).toContain("1 saved answer");
  });

  it("an already recorded job shows no manual form and Mark applied stays shut", async () => {
    const jobs = [{ ...TAILORED, status: "applied" }];
    const env = makeEnv({ html: THANK_YOU, planSpec: {}, jobs });
    await env.mount();
    expect(env.q("button[data-action=record]").disabled).toBe(true);
    expect(env.q("[data-role=record-manual]")).toBeNull();
    expect(env.q("button[data-action=record-manual]")).toBeNull();
  });
});

describe("recording from the answers Fill and attach saved", () => {
  const press = async (env) => {
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record-saved]"));
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    return recordCalls(env)[0].body;
  };

  it("posts the saved rows the way the Looks submitted tap does: pre-submit basis, the saved address, generated rows guarded, withheld rows left out", async () => {
    const env = await withSnapshot({ rows: SNAPSHOT_ROWS });
    const body = await press(env);
    expect(body).toMatchObject({ job: "acme-ceo", basis: "pre-submit", form_url: SNAPSHOT_URL });
    expect(body.save_link).toBeUndefined(); // matched by listing: the address may be saved as the link
    expect(body.fields.map((r) => r.label)).toEqual(["First name", "Why this role?"]);
    expect(body.fields[1]).toMatchObject({ source: "generated", guarded: true, value: "A drafted answer." });
    expect(JSON.stringify(body)).not.toContain("[withheld]");
    await vi.waitFor(() => expect(env.q("[data-role=record-done]")).not.toBeNull());
    expect(env.q("[data-role=record-withheld]").textContent).toContain("Expected salary");
  });

  it("needs the I already submitted box, like every record", async () => {
    const env = await withSnapshot();
    setChecked(env.q("input[name=confirm]"), false);
    expect(env.q("button[data-action=record-saved]").disabled).toBe(true);
    click(env.q("button[data-action=record-saved]"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(recordCalls(env)).toEqual([]);
  });

  it("a snapshot of company-matched rows does not save the page address as the link", async () => {
    const env = makeEnv({ html: THANK_YOU, planSpec: {}, jobs: [TAILORED] });
    await saveRecordSnapshot(env.session, 11, { job: TAILORED.id, tabUrl: SNAPSHOT_URL, how: "company", ats: "greenhouse", rows: SNAPSHOT_ROWS.slice(0, 1), uploadedNames: [] });
    env.app = await env.mount();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-saved]")).not.toBeNull());
    expect((await press(env)).save_link).toBe(false);
  });

  it("a snapshot with only withheld rows offers no saved-answers button (the manual form stays)", async () => {
    const env = makeEnv({ html: THANK_YOU, planSpec: {}, jobs: [TAILORED] });
    await saveRecordSnapshot(env.session, 11, { job: TAILORED.id, tabUrl: SNAPSHOT_URL, how: "listing", ats: "greenhouse", rows: SNAPSHOT_ROWS.slice(2), uploadedNames: [] });
    env.app = await env.mount();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-manual]")).not.toBeNull());
    expect(env.q("[data-role=record-saved]")).toBeNull();
  });

  it("a snapshot that went away before the press says so and records nothing", async () => {
    const env = await withSnapshot();
    await env.session.remove("recordSnapshots");
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record-saved]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-error]").textContent).toMatch(/saved answers are gone/));
    expect(recordCalls(env)).toEqual([]);
  });
});

describe("sending it", () => {
  it("with the box ticked posts the resume row alone, cover_letter none, save_link false", async () => {
    const env = await offered();
    const body = await send(env);
    expect(body.fields).toEqual([{ label: "Resume", type: "file", value: RESUME, source: "user", read_back: false }]);
    expect(body).toMatchObject({ job: "acme-ceo", method: "ats", ats: "greenhouse", cover_letter: "none", save_link: false });
  });

  it("the record button stays shut until the I already submitted box is ticked", async () => {
    const env = await offered();
    setChecked(env.q("input[name=confirm]"), false);
    expect(env.q("button[data-action=record-manual]").disabled).toBe(true);
    click(env.q("button[data-action=record-manual]"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(recordCalls(env)).toEqual([]);
  });

  it("choosing the cover PDF adds the cover row and sends cover_letter file", async () => {
    const env = await offered();
    setValue(env.q("select[name=manual-cover]"), COVER_PDF);
    const body = await send(env);
    expect(body.fields.map((r) => [r.label, r.value])).toEqual([["Resume", RESUME], ["Cover letter", COVER_PDF]]);
    expect(body.cover_letter).toBe("file");
  });

  it("choosing pasted sends cover_letter pasted and no cover row", async () => {
    const env = await offered();
    setValue(env.q("select[name=manual-cover]"), "pasted");
    const body = await send(env);
    expect(body.cover_letter).toBe("pasted");
    expect(body.fields).toHaveLength(1);
  });

  it("a typed answer goes in as a user text row, not read back", async () => {
    const env = await offered();
    click(env.q("button[data-action=add-manual-answer]"));
    setValue(env.q("input[name=manual-label]"), "Personal note");
    setValue(env.q("input[name=manual-value]"), "Glad to apply.");
    const body = await send(env);
    expect(body.fields[1]).toEqual({ label: "Personal note", type: "text", value: "Glad to apply.", source: "user", read_back: false });
  });

  it("a typed Salary expectation answer is not sent and the panel says one pay answer was left out", async () => {
    const env = await offered();
    click(env.q("button[data-action=add-manual-answer]"));
    setValue(env.q("input[name=manual-label]"), "Salary expectation");
    setValue(env.q("input[name=manual-value]"), "999999");
    const body = await send(env);
    expect(JSON.stringify(body)).not.toContain("999999");
    await vi.waitFor(() => expect(env.q("[data-role=manual-dropped]")).not.toBeNull());
    expect(env.q("[data-role=manual-dropped]").textContent).toContain("one pay answer was left out");
  });

  it("method and ATS choices ride along", async () => {
    const env = await offered();
    setValue(env.q("select[name=manual-method]"), "referral");
    setValue(env.q("select[name=ats]"), "workday");
    const body = await send(env);
    expect(body).toMatchObject({ method: "referral", ats: "workday" });
  });

  it("a 409 with the missing list names what is missing and nothing is half recorded", async () => {
    const env = await offered({ handlers: { "POST /api/ext/record": () => json({ missing: ["Jordan-Example-Cover-Letter-Acme.txt"] }, 409) } });
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record-manual]"));
    await vi.waitFor(() => expect(env.qa("[data-role=record-missing] li")).toHaveLength(1));
    expect(env.q("[data-role=record-missing] li").textContent).toBe("Jordan-Example-Cover-Letter-Acme.txt");
    expect(env.q("[data-role=record-done]")).toBeNull();
  });

  it("success shows the printed lines and shuts the form", async () => {
    const env = await offered();
    await send(env);
    await vi.waitFor(() => expect(env.qa("[data-role=record-lines] li")).toHaveLength(2));
    expect(env.q("button[data-action=record-manual]").disabled).toBe(true);
  });
});

describe("a job folder that is not what a record needs", () => {
  it("no cover .txt: the cover PDF option is disabled and the help says why", async () => {
    const env = await offered({ jobs: [{ ...TAILORED, materials: [RESUME, COVER_PDF] }] });
    const option = [...env.q("select[name=manual-cover]").options].find((o) => o.value === COVER_PDF);
    expect(option.disabled).toBe(true);
    expect(env.q("[data-role=manual-cover-help]").textContent).toContain(COVER_TEXT_HELP_START);
  });

  it("two resume PDFs: the button is disabled and the panel says more than one resume PDF in the job folder", async () => {
    const env = await offered({ jobs: [{ ...TAILORED, materials: [RESUME, "Jordan-Example-Resume-Acme-2.pdf", COVER_PDF, COVER_TXT] }] });
    expect(env.q("button[data-action=record-manual]").disabled).toBe(true);
    expect(env.q("[data-role=record-manual]").textContent).toContain("more than one resume PDF in the job folder");
  });

  it("no resume PDF: the button is disabled and the panel says there is no resume PDF in the job folder", async () => {
    const env = await offered({ jobs: [{ ...TAILORED, materials: [COVER_PDF, COVER_TXT] }] });
    expect(env.q("button[data-action=record-manual]").disabled).toBe(true);
    expect(env.q("[data-role=record-manual]").textContent).toContain("no resume PDF in the job folder");
  });
});

describe("the manual form uses the same job list as the rest of the panel", () => {
  it("a job from the default list with no materials still offers pasted and none", async () => {
    const env = makeEnv({ html: THANK_YOU, planSpec: {}, jobs: JOBS });
    await env.mount();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-manual]")).not.toBeNull());
    expect([...env.q("select[name=manual-cover]").options].map((o) => o.value)).toEqual(["pasted", "none"]);
  });
});

describe("a thank-you page and a job recorded meanwhile (the 2026-11-28 report)", () => {
  it("says the page has no form to read, as a note and not an error, and points to the records below", async () => {
    const env = await offered();
    expect(env.q("[data-role=record-error]")).toBeNull();
    const note = env.q("[data-role=record-no-fields]");
    expect(note.getAttribute("role")).toBeNull();
    expect(note.className).not.toContain("error");
    expect(note.textContent).toContain("without field values");
  });

  it("once the job is recorded (the Looks submitted tap), only 'already recorded' is left: no note, no error, no offers", async () => {
    let status = "tailored";
    const env = makeEnv({ html: THANK_YOU, planSpec: {}, jobs: [TAILORED], handlers: { "POST /api/ext/jobs": () => json({ jobs: [{ ...TAILORED, status }] }) } });
    await saveRecordSnapshot(env.session, 11, { job: TAILORED.id, tabUrl: SNAPSHOT_URL, how: "listing", ats: "greenhouse", rows: SNAPSHOT_ROWS.slice(0, 1), uploadedNames: [] });
    env.app = await env.mount();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-saved]")).not.toBeNull());
    status = "applied"; // the banner's tap recorded it
    await env.app.actions.refresh();
    await vi.waitFor(() => expect(env.q("[data-role=already-recorded]")).not.toBeNull());
    for (const role of ["record-no-fields", "record-error", "record-saved", "record-manual"]) expect(env.q(`[data-role=${role}]`), role).toBeNull();
    expect(env.q("input[name=confirm]").checked).toBe(false);
    expect(env.q("button[data-action=record]").disabled).toBe(true);
  });
});
