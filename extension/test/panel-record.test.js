// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, json, makeEnv, setChecked, setValue } from "./panel-env.js";
import { TAILORED, filled, recordCalls } from "./watch-env.js";

const rows = (env) => env.qa("[data-role=plan-row]");

async function ready(options) {
  const env = makeEnv(options);
  await env.mount();
  click(env.q("button[data-action=scan]"));
  await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
  click(env.q("button[data-action=fill]"));
  await vi.waitFor(() => expect(env.qa("[data-role=filled] li")).toHaveLength(2));
  return env;
}

describe("mark applied", () => {
  it("the record button stays disabled until the applicant confirms they already submitted, and nothing is sent", async () => {
    const env = await ready();
    const button = env.q("button[data-action=record]");
    expect(button.disabled).toBe(true);
    click(button);
    expect(env.callsTo("/api/ext/record")).toEqual([]);
    setChecked(env.q("input[name=confirm]"), true);
    expect(env.q("button[data-action=record]").disabled).toBe(false);
    setChecked(env.q("input[name=confirm]"), false);
    expect(env.q("button[data-action=record]").disabled).toBe(true);
    expect(env.q("[data-role=record-section]").textContent).toContain("I already submitted this application in the browser");
  });

  it("defaults: ats from the job, method ats, cover letter none", async () => {
    const env = await ready();
    expect(env.q("select[name=ats]").value).toBe("greenhouse");
    expect(env.q("select[name=method]").value).toBe("ats");
    expect(env.q("select[name=cover]").value).toBe("none");
  });

  it("a job with no ats preselects the vendor of the page host (greenhouse here) and lets the applicant choose", async () => {
    const jobs = JOBS.map((j) => (j.id === "acme-ceo" ? { ...j, ats: null } : j));
    const env = await ready({ jobs });
    expect(env.q("select[name=ats]").value).toBe("greenhouse"); // the test page is on boards.greenhouse.io
    expect([...env.q("select[name=ats]").options].map((o) => o.value)).toContain("workday");
  });

  it("sends job, method, ats, normalised form_url, cover_letter and rows built from a fresh read-back", async () => {
    const env = await ready();
    env.typeInPage("why", "Because scale.");
    env.typeInPage("salary", "typed by me");
    setValue(env.q("select[name=cover]"), "pasted");
    setValue(env.q("input[name=requisition]"), "REQ-77");
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    const body = env.callsTo("/api/ext/record")[0].body;
    expect(body).toMatchObject({
      job: "acme-ceo", method: "ats", ats: "greenhouse", cover_letter: "pasted", requisition_id: "REQ-77",
      form_url: "https://boards.greenhouse.io/acme/jobs/101",
    });
    expect(Object.keys(body).sort()).toEqual(["ats", "cover_letter", "fields", "form_url", "job", "method", "requisition_id"]);
    const byLabel = Object.fromEntries(body.fields.map((r) => [r.label, r]));
    expect(byLabel["First name"]).toMatchObject({ value: "Jordan", source: "bank", canonical_key: "first-name", read_back: true });
    expect(byLabel.Email).toMatchObject({ value: "a@example.test", source: "bank", read_back: true });
    expect(byLabel["Why this role?"]).toMatchObject({ value: "Because scale.", source: "user", read_back: true });
    expect(byLabel["Expected salary"]).toMatchObject({ value: "typed by me", source: "user", read_back: true });
    expect(byLabel.Hobbies).toBeUndefined(); // empty
  });

  it("omits requisition_id when blank", async () => {
    const env = await ready();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    expect("requisition_id" in env.callsTo("/api/ext/record")[0].body).toBe(false);
    expect(env.callsTo("/api/ext/record")[0].body.cover_letter).toBe("none");
  });

  it("works without an earlier scan or fill: scans and plans first", async () => {
    const env = makeEnv();
    await env.mount();
    env.typeInPage("first", "Typed");
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
    expect(env.callsTo("/api/ext/record")[0].body.fields.map((r) => r.label)).toEqual(["First name"]);
  });

  it("sensitive labels are recorded as redacted, never with the value", async () => {
    const html = "<!doctype html><body><label>Social Security Number <input name=ssn></label><label>First name <input name=first></label></body>";
    const env = makeEnv({ html, planSpec: {} });
    await env.mount();
    env.typeInPage("ssn", "123-45-6789");
    env.typeInPage("first", "A");
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    expect(JSON.stringify(env.callsTo("/api/ext/record")[0].body)).not.toContain("123-45-6789");
  });

  it("success shows the printed lines and the separate-commit reminder, and clears the in-progress flag", async () => {
    const env = await ready();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.qa("[data-role=record-lines] li")).toHaveLength(2));
    expect(env.qa("[data-role=record-lines] li").map((li) => li.textContent)).toEqual(["recorded 4 fields", "index updated"]);
    expect(env.q("[data-role=record-reminder]").textContent).toContain("git add tracker/jobs/acme-ceo tracker/INDEX.md");
    expect(env.q("[data-role=record-reminder]").textContent).toMatch(/separate step/i);
    await vi.waitFor(() => expect(env.session.data.tabSessions?.[11]).toBeUndefined());
  });

  it("a same-label field that appears after Fill: nothing is recorded as assumed for it, and the gap is shown", async () => {
    const env = await ready();
    const page = env.page.window.document;
    const extra = page.createElement("label");
    extra.innerHTML = 'First name <input name="first2">';
    page.querySelector("form").prepend(extra); // a second "First name", in front of the one that was filled
    env.typeInPage("first", ""); // and the filled one is empty again
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    const sent = env.callsTo("/api/ext/record")[0].body.fields;
    expect(sent.filter((r) => r.label === "First name")).toEqual([]);
    expect(sent.filter((r) => r.source === "assumed")).toEqual([]);
    expect(sent.find((r) => r.label === "Email")).toMatchObject({ source: "bank", read_back: true });
    await vi.waitFor(() => expect(env.q("[data-role=record-not-captured]")).not.toBeNull());
    expect(env.q("[data-role=record-not-captured]").textContent).toMatch(/^1 field not captured/);
  });

  it("an unchanged form shows no not-captured note", async () => {
    const env = await ready();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.qa("[data-role=record-lines] li")).toHaveLength(2));
    expect(env.q("[data-role=record-not-captured]")).toBeNull();
  });

  it("an untailored job (409) lists the missing files and points to /jf-tailor", async () => {
    const env = await ready({ handlers: { "POST /api/ext/record": () => json({ missing: ["cover.md", "Jordan-Example-Resume-Acme.pdf"] }, 409) } });
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.qa("[data-role=record-missing] li")).toHaveLength(2));
    expect(env.qa("[data-role=record-missing] li").map((li) => li.textContent)).toEqual(["cover.md", "Jordan-Example-Resume-Acme.pdf"]);
    expect(env.q("[data-role=record-section]").textContent).toContain("/jf-tailor");
    expect(env.q("[data-role=record-reminder]")).toBeNull();
  });

  it("a rejected record (422) shows the server's error and lines as text", async () => {
    const env = await ready({ handlers: { "POST /api/ext/record": () => json({ ok: false, error: "jf rejected the record", lines: ["<b>bad</b> field"] }, 422) } });
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-error]")).not.toBeNull());
    expect(env.q("[data-role=record-error]").textContent).toContain("jf rejected the record");
    expect(env.q("[data-role=record-error]").textContent).toContain("<b>bad</b> field");
    expect(env.root.querySelector("b")).toBeNull();
  });

  it("an empty page (nothing to record) says so and does not call the server", async () => {
    const env = makeEnv({ html: "<!doctype html><body><input name=x aria-label='Anything'></body>", planSpec: {} });
    await env.mount();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-no-fields]")).not.toBeNull());
    expect(env.q("[data-role=record-error]")).toBeNull();
    expect(env.callsTo("/api/ext/record")).toEqual([]);
  });

  it("the extension never presses submit: no click is dispatched on the page", async () => {
    const env = await ready();
    const clicks = vi.fn();
    env.page.window.document.addEventListener("click", clicks, true);
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    expect(clicks).not.toHaveBeenCalled();
  });
});

describe("Details keep what the applicant chose (the 2026-11-27 Acme report: the Details line could not be changed after Nothing to record yet)", () => {
  const THANK_YOU = "<!doctype html><body><p>Thank you for applying</p></body>";
  const nothingToRecord = async () => {
    const env = makeEnv({ html: THANK_YOU, planSpec: {} });
    env.app = await env.mount();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-no-fields]")).not.toBeNull());
    return env;
  };
  const section = (env) => env.q("[data-role=record-section]").textContent;

  it("the Details line follows the choice at once, with no redraw", async () => {
    const env = await nothingToRecord();
    setValue(env.q("select[name=ats]"), "workday");
    expect(section(env)).toContain("Details: workday, ats, cover letter none");
  });

  it("after a redraw the select still reads workday and the line still reads workday, ats, cover letter none", async () => {
    const env = await nothingToRecord();
    setValue(env.q("select[name=ats]"), "workday");
    env.app.rerender("record");
    expect(env.q("select[name=ats]").value).toBe("workday");
    expect(section(env)).toContain("Details: workday, ats, cover letter none");
  });

  it("the three selects and the requisition box are always on screen: no closed details holds them", async () => {
    const env = await nothingToRecord();
    env.app.rerender("record");
    expect(env.q("details.record-details")).toBeNull();
    for (const name of ["ats", "method", "cover", "requisition"]) expect(env.q(`[data-role=record-details] [name=${name}]`)).not.toBeNull();
    expect(env.q("[data-role=record-details-line]").textContent).toBe("Details: greenhouse, ats, cover letter none");
  });

  it("the ATS choice survives a change of address in the same tab and a refresh", async () => {
    const env = await nothingToRecord();
    setValue(env.q("select[name=ats]"), "workday");
    const next = "https://boards.greenhouse.io/acme/jobs/101?step=2";
    env.navigate(next);
    env.chrome.tabs.onUpdated.emit(11, { url: next }, env.tab);
    await vi.waitFor(() => expect(env.q("[data-role=record-no-fields]")).toBeNull()); // the panel moved to the new address
    expect(env.q("select[name=ats]").value).toBe("workday");
    expect(section(env)).toContain("Details: workday, ats, cover letter none");
  });
});

const OTHER_URL = "https://careers.initech.example.test/apply/9";
const switchTo = (env, id = 21, url = OTHER_URL) => { Object.assign(env.tab, { id, url, title: "Other" }); };

describe("record is single-shot", () => {
  it("a double click sends exactly one record request", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const env = await ready({ handlers: { "POST /api/ext/record": async () => { await gate; return json({ ok: true, validate: 0, lines: ["ok"] }); } } });
    setChecked(env.q("input[name=confirm]"), true);
    const button = env.q("button[data-action=record]");
    click(button);
    click(button);
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    release();
    await vi.waitFor(() => expect(env.qa("[data-role=record-lines] li")).toHaveLength(1));
    expect(env.callsTo("/api/ext/record")).toHaveLength(1);
  });

  it("after success the record button and the confirm box are disabled and unticked, and a click sends nothing", async () => {
    const env = await ready();
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.qa("[data-role=record-lines] li")).toHaveLength(2));
    expect(env.q("button[data-action=record]").disabled).toBe(true);
    expect(env.q("input[name=confirm]").disabled).toBe(true);
    expect(env.q("input[name=confirm]").checked).toBe(false);
    click(env.q("button[data-action=record]"));
    await new Promise((r) => setTimeout(r, 50));
    expect(env.callsTo("/api/ext/record")).toHaveLength(1);
  });

  it("a failed request re-enables the button (the confirm stays ticked)", async () => {
    const env = await ready({ handlers: { "POST /api/ext/record": () => json({ ok: false, error: "jf rejected the record" }, 422) } });
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=record-error]")).not.toBeNull());
    expect(env.q("button[data-action=record]").disabled).toBe(false);
    expect(env.q("input[name=confirm]").disabled).toBe(false);
  });
});

describe("a tab switch during an action", () => {
  it("record: a switch seen while the plan is fetched aborts with a visible message and records nothing", async () => {
    const env = await ready();
    setChecked(env.q("input[name=confirm]"), true);
    env.deps.fetch.mockImplementationOnce; // (the handler below does the switching)
    const original = env.deps.fetch.getMockImplementation();
    let switched = false;
    env.deps.fetch.mockImplementation(async (url, init) => {
      const response = await original(url, init);
      if (!switched && String(url).endsWith("/api/ext/fillplan")) {
        switched = true;
        switchTo(env);
        env.chrome.tabs.onActivated.emit({ tabId: 21 });
        await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Initech"));
      }
      return response;
    });
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=tab-changed]")).not.toBeNull());
    expect(env.q("[data-role=tab-changed]").textContent).toMatch(/tab changed.*nothing was recorded/i);
    expect(env.callsTo("/api/ext/record")).toEqual([]);
  });

  it("record: a switch noticed only just before the write (no event yet) still records nothing", async () => {
    const env = await ready();
    setChecked(env.q("input[name=confirm]"), true);
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      const out = await execute(injection);
      if (injection.args && Array.isArray(injection.args[0]) && injection.args[0].every((id) => typeof id === "string")) switchTo(env); // after the read-back
      return out;
    });
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=tab-changed]")).not.toBeNull());
    expect(env.callsTo("/api/ext/record")).toEqual([]);
  });

  it("fill: a switch before the write leaves the page untouched and says so", async () => {
    const env = makeEnv();
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
    switchTo(env);
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.q("[data-role=tab-changed]")).not.toBeNull());
    expect(env.q("[data-role=tab-changed]").textContent).toMatch(/tab changed.*nothing was filled/i);
    expect(env.pageValue("first")).toBe("");
    expect(env.pageValue("email")).toBe("");
  });
});

describe("a job that is already recorded", () => {
  it.each(["applied", "screen", "interview", "offer", "accepted", "declined", "rejected", "ghosted", "withdrawn"])("status %s: Mark applied is disabled with a plain note and sends nothing", async (status) => {
    const jobs = JOBS.map((j) => (j.id === "acme-ceo" ? { ...j, status } : j));
    const env = makeEnv({ jobs });
    await env.mount();
    expect(env.q("[data-role=already-recorded]").textContent).toContain(`already recorded as ${status}`);
    expect(env.q("button[data-action=record]").disabled).toBe(true);
    expect(env.q("input[name=confirm]").disabled).toBe(true);
    click(env.q("button[data-action=record]"));
    await new Promise((r) => setTimeout(r, 30));
    expect(env.callsTo("/api/ext/record")).toEqual([]);
  });

  it("switching away and back does not re-arm Mark applied once the job is applied", async () => {
    let status = "tailored";
    const env = makeEnv({ extraTabs: [], handlers: { "POST /api/ext/jobs": () => json({ jobs: JOBS.map((j) => (j.id === "acme-ceo" ? { ...j, status } : j)) }) } });
    await env.mount();
    env.typeInPage("first", "Typed");
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    status = "applied"; // what the server's data says after the record
    const original = { ...env.tab };
    switchTo(env);
    env.chrome.tabs.onActivated.emit({ tabId: 21 });
    await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Initech"));
    Object.assign(env.tab, original);
    env.chrome.tabs.onActivated.emit({ tabId: 11 });
    await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Acme"));
    expect(env.q("button[data-action=record]").disabled).toBe(true);
    expect(env.q("[data-role=already-recorded]")).not.toBeNull();
  });

  it("a tailored job is still recordable (no note)", async () => {
    const env = makeEnv();
    await env.mount();
    expect(env.q("[data-role=already-recorded]")).toBeNull();
  });
});

describe("after a tab-change abort and a clean-up failure", () => {
  it("the tab-changed notice survives the panel catching up with the switch", async () => {
    const env = await ready();
    setChecked(env.q("input[name=confirm]"), true);
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      const out = await execute(injection);
      if (injection.args && Array.isArray(injection.args[0]) && injection.args[0].every((id) => typeof id === "string")) switchTo(env);
      return out;
    });
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.q("[data-role=tab-changed]")).not.toBeNull());
    env.chrome.tabs.onActivated.emit({ tabId: 21 }); // Chrome's event arrives after the abort
    await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Initech"));
    expect(env.q("[data-role=tab-changed]")).not.toBeNull();
    // ...but only for that one change
    Object.assign(env.tab, { id: 11, url: "https://boards.greenhouse.io/acme/jobs/101" });
    env.chrome.tabs.onActivated.emit({ tabId: 11 });
    await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Acme"));
    expect(env.q("[data-role=tab-changed]")).toBeNull();
  });

  it("a storage failure after a successful record does not show 'Record failed' over the success lines", async () => {
    const env = await ready();
    setChecked(env.q("input[name=confirm]"), true);
    const set = env.session.set.bind(env.session);
    env.session.set = async (obj) => { if (env.callsTo("/api/ext/record").length > 0) throw new Error("storage went away"); return set(obj); };
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.qa("[data-role=record-lines] li")).toHaveLength(2));
    expect(env.q("[data-role=record-error]")).toBeNull();
    expect(env.q("button[data-action=record]").disabled).toBe(true);
  });
});

describe("mark applied after Fill and attach", () => {
  const BY_COMPANY = { ...TAILORED, apply_url: null, urls: [] }; // only the company name matches the page
  const markApplied = async (env) => {
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    return recordCalls(env)[0].body;
  };

  it("records the address Fill and attach ran on, not the page the tab is on by then", async () => {
    const env = await filled();
    const next = "https://boards.greenhouse.io/acme/jobs/101?step=2";
    env.navigate(next);
    env.chrome.tabs.onUpdated.emit(11, { url: next }, env.tab);
    await vi.waitFor(() => expect(env.q("[data-role=attach-done]")).toBeNull()); // the panel has moved to the new address
    const body = await markApplied(env);
    expect(body.form_url).toBe("https://boards.greenhouse.io/acme/jobs/101");
  });

  it("records the page it is on when Fill and attach never ran on this tab (no snapshot)", async () => {
    const env = await ready();
    const body = await markApplied(env);
    expect(body.form_url).toBe("https://boards.greenhouse.io/acme/jobs/101");
  });

  it("asks the manager not to save the page as the job's link when the job was matched by company name only", async () => {
    const env = await filled({ job: BY_COMPANY });
    expect((await markApplied(env)).save_link).toBe(false);
  });

  it("sends no save_link when the page was matched by the job's own address or id", async () => {
    const env = await filled();
    expect("save_link" in (await markApplied(env))).toBe(false);
  });
});
