// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, json, makeEnv, setValue } from "./panel-env.js";

// Fill and attach after the S3 security review: the cover default, a failure part way through, the busy flag, and what
// the record snapshot keeps. The base behaviour is in panel-attach.test.js.

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const BYTES = (name) => new TextEncoder().encode(`bytes of ${name}`);

const FORM = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Email <input type="email" name="email"></label>
  <label>Expected salary <input name="salary"></label>
  <div><label for="resume">Resume/CV</label><input type="file" id="resume" accept=".pdf,.doc"></div>
  <div><label for="cover">Cover Letter</label><input type="file" id="cover" accept=".pdf,.txt"></div>
</form></body>`;

const TAILORED = { ...JOBS[0], materials: [RESUME, COVER_PDF, COVER_TXT, "cover.md"], link_live: true };
const SALARY_PLAN = { "Expected salary": { action: "copy", key: "salary-expectation" } };

/** A file handler: `behave(name)` returns undefined to serve the bytes, or a Response/throws to fail that file. */
const files = (behave = () => undefined) => (body, parsed) => {
  const name = parsed.searchParams.get("name");
  return behave(name) ?? new Response(BYTES(name), { status: 200, headers: { "content-type": "application/octet-stream" } });
};
const tooLarge = () => json({ error: "That file is too large to attach.", code: "too-large" }, 413);

async function mounted(options = {}) {
  const env = makeEnv({ html: FORM, jobs: [TAILORED], handlers: { "POST /api/ext/file": files(options.behave) }, ...options });
  env.app = await env.mount();
  return env;
}
const start = async (env) => {
  click(env.q("button[data-action=fill-attach]"));
  await vi.waitFor(() => expect(env.q("[data-role=attach-done], [data-role=attach-stopped], [data-role=fill-error]")).not.toBeNull());
  await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
};
const doc = (env) => env.page.window.document;
const held = (env, id) => env.shim.filesOf(doc(env).getElementById(id));
const cover = (env) => env.q("select[name=cover]").value;
const snapshot = (env) => env.session.data.recordSnapshots?.[11];
const textOf = (env, role) => env.q(`[data-role=${role}]`)?.textContent ?? "";

describe("the Record form's cover letter follows what was attached", () => {
  it("starts on none, even when the job has its cover letter text: nothing has been sent yet", async () => {
    const env = await mounted();
    expect(cover(env)).toBe("none");
  });

  it("becomes file once a cover letter was attached, and Mark applied then sends that", async () => {
    const env = await mounted();
    await start(env);
    expect(held(env, "cover").map((f) => f.name)).toEqual([COVER_PDF]);
    expect(cover(env)).toBe("file");
    const confirm = env.q("input[name=confirm]");
    confirm.checked = true;
    confirm.dispatchEvent(new window.Event("change", { bubbles: true }));
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    expect(env.callsTo("/api/ext/record")[0].body.cover_letter).toBe("file");
  });

  it("stays none, and says why, when a cover PDF went in but the job has no cover letter .txt (a file record would be refused)", async () => {
    const env = await mounted({ jobs: [{ ...TAILORED, materials: [RESUME, COVER_PDF, "cover.md"] }] });
    expect(env.q("[data-role=cover-needs-text]")).toBeNull();
    await start(env);
    expect(held(env, "cover").map((f) => f.name)).toEqual([COVER_PDF]);
    expect(cover(env)).toBe("none");
    expect(textOf(env, "cover-needs-text")).toMatch(/no cover letter text file/);
    expect(textOf(env, "cover-needs-text")).toMatch(/pasted/);
  });

  it("shows no such note when the .txt is there", async () => {
    const env = await mounted();
    await start(env);
    expect(cover(env)).toBe("file");
    expect(env.q("[data-role=cover-needs-text]")).toBeNull();
  });

  it("stays none when the step has no cover letter field", async () => {
    const env = await mounted({ html: FORM.replace(/<div><label for="cover">.*<\/div>\n/, "") });
    await start(env);
    expect(cover(env)).toBe("none");
  });

  it("stays none when the cover letter was not attached because the manager would not hand it over", async () => {
    const env = await mounted({ behave: (name) => (name === COVER_PDF ? tooLarge() : undefined) });
    await start(env);
    expect(held(env, "resume")).toHaveLength(1);
    expect(held(env, "cover")).toEqual([]);
    expect(cover(env)).toBe("none");
  });

  it("does not override what the applicant chose themselves", async () => {
    const env = await mounted();
    setValue(env.q("select[name=cover]"), "pasted");
    await start(env);
    expect(held(env, "cover")).toHaveLength(1);
    expect(cover(env)).toBe("pasted");
  });

  it("explains in the UI that the field is set from what was attached", async () => {
    const env = await mounted();
    expect(textOf(env, "cover-help")).toMatch(/set from what Fill and attach attached/i);
  });
});

describe("skipping the cover letter is its own control", () => {
  it("is off by default; on, it asks for the resume only, says so, and the record says none", async () => {
    const env = await mounted();
    expect(env.q("input[name=skip-cover]").checked).toBe(false);
    env.q("input[name=skip-cover]").click();
    expect(env.q("input[name=skip-cover]").checked).toBe(true);
    await start(env);
    expect(env.callsTo("/api/ext/file").map((c) => c.search)).toEqual([`?job=acme-ceo&name=${RESUME}&purpose=upload`]);
    expect(held(env, "cover")).toEqual([]);
    expect(env.qa("[data-role=attach-review] li").map((li) => li.textContent).join(" ")).toMatch(/Cover Letter.*skip/i);
    expect(cover(env)).toBe("none");
  });

  it("changing the Record form's cover letter does not change what Fill and attach attaches", async () => {
    const env = await mounted();
    setValue(env.q("select[name=cover]"), "none");
    await start(env);
    expect(held(env, "cover")).toHaveLength(1);
  });

  it("on a later step, unticking it attaches the cover letter and the record becomes file", async () => {
    const env = await mounted();
    env.q("input[name=skip-cover]").click();
    await start(env);
    expect(cover(env)).toBe("none");
    env.q("input[name=skip-cover]").click();
    await start(env);
    expect(held(env, "cover")).toHaveLength(1);
    expect(cover(env)).toBe("file");
  });
});

describe("a failure part way through keeps what was done", () => {
  it("a cover letter the manager would not send: the resume stays reported, the message is accurate, the fill happens", async () => {
    const env = await mounted({ behave: (name) => (name === COVER_PDF ? tooLarge() : undefined) });
    await start(env);
    expect(textOf(env, "attach-attached")).toContain(RESUME);
    expect(env.q("[data-role=attach-problem]").textContent).toMatch(/^Attached resume; cover letter failed: .*too large/i);
    expect(env.q("[data-role=attach-problem]").textContent).not.toMatch(/Nothing was attached/);
    expect(env.q("[data-role=attach-refusal]")).toBeNull();
    expect(env.pageValue("first")).toBe("Jordan");
    expect(snapshot(env).uploadedNames).toEqual([RESUME]);
  });

  it("a network failure on the cover letter is not an error for the whole run", async () => {
    const env = await mounted({ behave: (name) => { if (name === COVER_PDF) throw new TypeError("fetch failed"); return undefined; } });
    await start(env);
    expect(textOf(env, "attach-attached")).toContain(RESUME);
    expect(env.q("[data-role=attach-problem]").textContent).toMatch(/^Attached resume; cover letter failed: .*did not answer/i);
    expect(env.pageValue("first")).toBe("Jordan");
    expect(snapshot(env).uploadedNames).toEqual([RESUME]);
  });

  it("a gate refusal on the second file is worded after the first was attached, not as 'Nothing was attached'", async () => {
    const refusal = json({ error: "The documents are not ready for this job.", code: "not-ready", missing: ["cover"] }, 409);
    const env = await mounted({ behave: (name) => (name === COVER_PDF ? refusal : undefined) });
    await start(env);
    expect(textOf(env, "attach-attached")).toContain(RESUME);
    expect(env.q("[data-role=attach-refusal]").textContent).toMatch(/^Attached resume; the rest was not attached\. The documents are not ready/);
    expect(env.q("[data-role=attach-refusal]").textContent).not.toMatch(/Nothing was attached/);
  });

  it("a page that throws while the cover letter is placed keeps the resume in the report", async () => {
    const env = await mounted();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    let attaches = 0;
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (injection.func && /attachFile/.test(String(injection.func)) && (attaches += 1) === 2) throw new Error("Frame was removed");
      return execute(injection);
    });
    await start(env);
    expect(held(env, "resume")).toHaveLength(1);
    expect(textOf(env, "attach-attached")).toContain(RESUME);
    expect(env.q("[data-role=attach-problem]").textContent).toMatch(/^Attached resume; cover letter failed/);
  });

  it("a page that stops answering on the first file ends the attach stage: the cover letter is not even requested", async () => {
    const env = await mounted();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (injection.func && /attachFile/.test(String(injection.func))) throw new Error("Frame was removed");
      return execute(injection);
    });
    await start(env);
    expect(env.callsTo("/api/ext/file")).toHaveLength(1);
    expect(env.q("[data-role=attach-attached]")).toBeNull();
    expect(env.q("[data-role=attach-problem]").textContent).toMatch(/^Resume failed/);
    expect(cover(env)).toBe("none");
  });

  it("when the fill plan fails after the files went in, the report of the files stays and the error says so", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/file": files(), "POST /api/ext/fillplan": () => json({ error: "jf could not be run" }, 502) } });
    await start(env);
    expect(held(env, "resume")).toHaveLength(1);
    expect(textOf(env, "attach-attached")).toContain(RESUME);
    expect(textOf(env, "fill-error")).toMatch(/^Attached resume and cover letter; the fill did not finish: /);
  });

  it("...and the record snapshot is still saved, with the names of the files that went in", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/file": files(), "POST /api/ext/fillplan": () => json({ error: "jf could not be run" }, 502) } });
    await start(env);
    expect(snapshot(env)).toMatchObject({ job: "acme-ceo", uploadedNames: [RESUME, COVER_PDF] });
    expect(env.root.textContent).not.toMatch(/would not keep a copy/i);
  });

  it("a page that throws while the answers are written still leaves the snapshot, and the record then follows the cover letter", async () => {
    const env = await mounted();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (injection.func && /applyPlan|applyAll/.test(String(injection.func))) throw new Error("page went away");
      return execute(injection);
    });
    await start(env);
    expect(textOf(env, "fill-error")).toMatch(/^Attached resume and cover letter; the fill did not finish: /);
    expect(snapshot(env)).toMatchObject({ job: "acme-ceo", uploadedNames: [RESUME, COVER_PDF] });
    expect(cover(env)).toBe("file");
  });

  it("nothing was attached and no plan exists: there is nothing worth a snapshot", async () => {
    const env = await mounted({ html: FORM.replace(/<div><label for="(resume|cover)">.*<\/div>\n/g, ""), handlers: { "POST /api/ext/fillplan": () => json({ error: "jf could not be run" }, 502) } });
    await start(env);
    expect(textOf(env, "fill-error")).toMatch(/^Fill and attach failed: /);
    expect(snapshot(env)).toBeUndefined();
  });
});

describe("the busy flag", () => {
  it("stays on until the outlines, the read-back and the snapshot are done", async () => {
    const env = await mounted();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const set = env.session.set;
    env.session.set = async (obj) => {
      if ("recordSnapshots" in obj) await gate;
      return set(obj);
    };
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-done]")).not.toBeNull());
    await vi.waitFor(() => expect(snapshotPending(env)).toBe(true));
    expect(env.q("button[data-action=fill-attach]").disabled).toBe(true);
    expect(env.q("button[data-action=scan]").disabled).toBe(true);
    release();
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
    expect(snapshot(env)).toBeTruthy();
    function snapshotPending() {
      return env.q("button[data-action=fill-attach]").disabled === true && snapshot(env) === undefined;
    }
  });
});

describe("what the record snapshot keeps", () => {
  it("never keeps a pay answer or a copy-only answer, even one the applicant typed", async () => {
    const env = await mounted({ planSpec: { "First name": { action: "fill", key: "first-name", value: "Jordan" }, ...SALARY_PLAN } });
    doc(env).querySelector("[name=salary]").value = "987654";
    await start(env);
    const row = snapshot(env).rows.find((r) => r.label === "Expected salary");
    expect(row.value).toBe("[withheld]");
    expect(JSON.stringify(env.session.data)).not.toContain("987654");
  });

  it("withholds a copy-only answer under an innocent label too (the plan said the applicant types it)", async () => {
    const html = FORM.replace("<div><label for=\"resume\">", "<label>Annual figure <input name=\"figure\"></label>\n  <div><label for=\"resume\">");
    const env = await mounted({ html, planSpec: { "First name": { action: "fill", key: "first-name", value: "Jordan" }, "Annual figure": { action: "copy", key: "figure-key" } } });
    doc(env).querySelector("[name=figure]").value = "555123";
    await start(env);
    const row = snapshot(env).rows.find((r) => r.label === "Annual figure");
    expect(row).toMatchObject({ value: "[withheld]", source: "user", read_back: true });
    expect(JSON.stringify(env.session.data)).not.toContain("555123");
  });

  it("removes an older snapshot when a run starts, so a run that stops early leaves none", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/file": files(), "POST /api/ext/fillplan": () => json({ error: "jf could not be run" }, 502) } });
    env.session.data.recordSnapshots = { 11: { job: "old-job", tabUrl: "", ats: "", rows: [{ label: "Old", type: "text", value: "stale", source: "user", read_back: true }], filledLabels: [], uploadedNames: [] } };
    await start(env);
    expect(JSON.stringify(env.session.data)).not.toContain("stale");
  });

  it("says in its own words when the browser would not keep it, and the run still reads as done", async () => {
    const env = await mounted();
    const set = env.session.set;
    env.session.set = async (obj) => {
      if ("recordSnapshots" in obj) throw new Error("QUOTA_BYTES quota exceeded");
      return set(obj);
    };
    await start(env);
    expect(textOf(env, "fill-error")).toMatch(/would not keep a copy of the answers for the record step/i);
    expect(textOf(env, "fill-error")).not.toMatch(/read-back could not verify/i);
    expect(env.q("[data-role=attach-done]")).not.toBeNull();
  });

  it("a read-back that fails still leaves the snapshot saved", async () => {
    const env = await mounted();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    let reads = 0;
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (injection.func && /readBack/.test(String(injection.func)) && (reads += 1) === 2) throw new Error("page went away");
      return execute(injection);
    });
    await start(env);
    expect(textOf(env, "fill-error")).toMatch(/read-back could not verify/i);
    expect(snapshot(env)).toBeTruthy();
  });
});

describe("a field that is not a real upload slot", () => {
  it("a hidden input with nothing visible to go with it goes to Attach these yourself and gets no file", async () => {
    const html = FORM.replace('<div><label for="resume">Resume/CV</label><input type="file" id="resume" accept=".pdf,.doc"></div>',
      '<input type="file" id="resume" aria-label="Resume" style="display:none" accept=".pdf,.doc">');
    const env = await mounted({ html });
    await start(env);
    expect(held(env, "resume")).toEqual([]);
    expect(env.qa("[data-role=attach-review] li").map((li) => li.textContent).join(" ")).toMatch(/Resume.*hidden upload field/);
    expect(env.callsTo("/api/ext/file").map((c) => c.search)).toEqual([`?job=acme-ceo&name=${COVER_PDF}&purpose=upload`]);
  });

  it("a page that replaces the input while it is being filled is listed for a look, not reported as attached", async () => {
    const env = await mounted();
    doc(env).getElementById("resume").addEventListener("change", (event) => event.target.remove());
    await start(env);
    expect(textOf(env, "attach-attached")).not.toContain(RESUME);
    expect(env.qa("[data-role=attach-review] li").map((li) => li.textContent).join(" ")).toMatch(/Resume\/CV.*replaced the field/);
  });
});

describe("a multi-step form: what Fill and attach did is kept per tab and job, not per URL", () => {
  const STEP_1 = "https://boards.greenhouse.io/acme/jobs/101";
  const STEP_2 = "https://boards.greenhouse.io/acme/jobs/101?step=2";
  const STEP_3 = "https://boards.greenhouse.io/acme/jobs/101#/review";
  const INITECH = { ...JOBS[2], materials: [] };

  /** The page moves to another URL in the same tab (what Chrome reports for a step, a query change or a hash route). */
  async function goTo(env, url) {
    env.tab.url = url;
    env.chrome.tabs.onUpdated.emit(11, { url });
    await vi.waitFor(() => expect(env.app.state.tab.url).toBe(url));
    await vi.waitFor(() => expect(env.q("select[name=cover]")).not.toBeNull());
  }

  it("the cover letter attached on step 1 is still the record's cover letter on step 2 and 3", async () => {
    const env = await mounted();
    await start(env);
    expect(cover(env)).toBe("file");
    await goTo(env, STEP_2);
    expect(cover(env)).toBe("file");
    await goTo(env, STEP_3);
    expect(cover(env)).toBe("file");
  });

  it("a run on a later step with no upload fields keeps the cover letter in the record and in the snapshot", async () => {
    const env = await mounted();
    await start(env);
    await goTo(env, STEP_2);
    for (const input of doc(env).querySelectorAll("input[type=file]")) input.closest("div").remove();
    await start(env);
    expect(cover(env)).toBe("file");
    expect(snapshot(env).uploadedNames).toEqual([RESUME, COVER_PDF]);
    const confirm = env.q("input[name=confirm]");
    confirm.checked = true;
    confirm.dispatchEvent(new window.Event("change", { bubbles: true }));
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    expect(env.callsTo("/api/ext/record")[0].body.cover_letter).toBe("file");
  });

  it("the Skip box and the applicant's own choice of cover mode survive a step change", async () => {
    const env = await mounted();
    env.q("input[name=skip-cover]").click();
    setValue(env.q("select[name=cover]"), "pasted");
    await goTo(env, STEP_2);
    expect(env.q("input[name=skip-cover]").checked).toBe(true);
    expect(cover(env)).toBe("pasted");
    await start(env);
    expect(held(env, "cover")).toEqual([]); // still skipped on the new step
    expect(cover(env)).toBe("pasted");
  });

  it("another job in the same tab starts clean, and coming back to the first brings its state back", async () => {
    const env = await mounted({ jobs: [TAILORED, INITECH] });
    await start(env);
    env.q("input[name=skip-cover]").click();
    expect(cover(env)).toBe("file");
    await goTo(env, "https://careers.initech.example.test/apply/9");
    expect(env.q("input[name=skip-cover]").checked).toBe(false);
    expect(cover(env)).toBe("none");
    await goTo(env, STEP_2);
    expect(cover(env)).toBe("file");
    expect(env.q("input[name=skip-cover]").checked).toBe(true);
  });

  it("a closed tab's state is dropped: a tab that comes back under the same id starts clean", async () => {
    const env = await mounted();
    await start(env);
    expect(cover(env)).toBe("file");
    env.chrome.tabs.onRemoved.emit(11);
    await vi.waitFor(() => expect(env.session.data.recordSnapshots?.[11]).toBeUndefined());
    await goTo(env, STEP_2);
    expect(cover(env)).toBe("none");
  });
});
