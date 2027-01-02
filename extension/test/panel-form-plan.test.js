// @vitest-environment jsdom
// Plan with Claude: the panel starts a form plan on a click it confirmed, polls it, shows its rows, takes the applicant's answers and
// approvals, and Fill with plan types what the manager's checked plan says through the same executors as Fill and attach. Nothing is
// typed or attached except on that one press, and the report says what went in, what did not and why.
import { describe, expect, it, vi } from "vitest";
import { STALE_PLAN_WORDS } from "../src/attach-slots.js";
import { DONE_TEXT } from "../src/attach-actions.js";
import { LINKEDIN_TEXT } from "../src/fill-actions.js";
import { PLAN_CANCELLED_REJECTED_TEXT, PLAN_REJECTED_TEXT, PLAN_RULE_TEXT } from "../src/form-plan-flow.js";
import { SKIP_WORDS } from "../src/form-plan-rows.js";
import { LABEL as COMBO_LABEL, comboHtml, fakeSelect } from "./fake-select.js";
import { JOBS, click, json, makeEnv, setChecked, setValue } from "./panel-env.js";

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const DRAFT = "I would bring the scale and the people focus the role asks for.";
const HTML = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Why this role? <textarea name="why"></textarea></label>
  <label>Preferred office <input name="office"></label>
  <label>Work authorization <select name="auth"><option value="">Select...</option><option>Yes</option><option>Yes, I am authorized</option><option>No</option></select></label>
  <label>I agree to the terms <input type="checkbox" name="terms"></label>
  <div><label for="docs">Upload documents</label><input type="file" id="docs" accept=".pdf"></div>
</form></body>`;
const NO_FIELDS_HTML = "<!doctype html><body><p>Thank you for applying.</p></body>";

const emptyUser = () => ({ answers: {}, approvals: {}, choices: {} });
const idOf = (body, label) => (body.fields.find((f) => f.label === label) ?? body.slots.find((s) => s.label === label)).id;

/** The rows the manager's checked plan would hold for this form (ids come from the inventory the panel sent). */
function planRows(body, conflict) {
  return [
    { id: idOf(body, "First name"), action: "bank", key: "first-name", reason: "the name field" },
    { id: idOf(body, "Why this role?"), action: "draft", draft: 1, reason: "a free-text question about the role" },
    { id: idOf(body, "Preferred office"), action: "ask", question: "Which office would you prefer?", reason: "the bank has no answer" },
    { id: idOf(body, "Work authorization"), action: "bank", key: "work-authorization", option: "Yes, I am authorized", reason: "that option means yes", ...(conflict ? { conflict: { hint_key: "work-auth", hint_option: "Yes" } } : {}) },
    { id: idOf(body, "I agree to the terms"), action: "yours", reason: "a consent: always the applicant's" },
    { id: idOf(body, "Upload documents"), action: "attach", file: "resume", reason: "the form asks for the CV here" },
  ];
}

function setup(options = {}) {
  const { html = HTML, conflict = false, rowsFor = null, execFor = null, ...rest } = options; // rowsFor / execFor: the plan and executable rows of a form of the test's own
  const timers = [];
  const log = [];
  const live = { body: null, state: "ready", user: emptyUser(), drafts: { 1: { state: "ready", findings: [], text: DRAFT, own: false } }, findings: [], conflict };
  const plan = (over = {}) => ({ n: 1, state: live.state, rows: live.body ? (rowsFor ? rowsFor(live.body) : planRows(live.body, live.conflict)) : [], findings: live.findings, drafts: live.drafts, user: live.user, ...over });
  const executable = () => {
    const b = live.body;
    if (execFor) return execFor(b);
    const claude = live.user.choices[idOf(b, "Work authorization")] === "claude";
    const rows = [
      { id: idOf(b, "First name"), widget: "text", action: "bank", source: "bank", key: "first-name", value: "Jordan" },
      { id: idOf(b, "Work authorization"), widget: "select", action: "bank", source: claude || !live.conflict ? "claude-option" : "bank", key: claude || !live.conflict ? "work-authorization" : "work-auth", value: "Yes", chosen_option: claude || !live.conflict ? "Yes, I am authorized" : "Yes" },
      { id: idOf(b, "Upload documents"), widget: "file", action: "attach", source: "file", file: RESUME },
    ];
    const office = live.user.answers[idOf(b, "Preferred office")];
    if (office) rows.push({ id: idOf(b, "Preferred office"), widget: "text", action: "ask", source: "user", text: office });
    if (live.user.approvals[idOf(b, "Why this role?")] === true) rows.push({ id: idOf(b, "Why this role?"), widget: "textarea", action: "draft", source: live.drafts[1].own ? "user" : "generated", text: live.drafts[1].text });
    return rows;
  };
  const edit = (body) => {
    if (body.kind === "answer") live.user.answers[body.id] = body.text;
    if (body.kind === "approve") live.user.approvals[body.id] = body.value;
    if (body.kind === "choice") live.user.choices[body.id] = body.value;
    if (body.kind === "draft") live.drafts[1] = { state: "ready", findings: [], text: body.text, own: true };
    return json({ ok: true, plan: plan() });
  };
  const env = makeEnv({
    html, ...rest,
    deps: { scheduleTimeout: (fn, ms) => { const timer = { fn, ms, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; } },
    handlers: {
      "POST /api/ext/form-plan": (body) => { live.body = body; return live.start ? live.start(body) : json({ ok: true, plan: plan({ state: "running", rows: [] }) }, 202); },
      "POST /api/ext/form-plan-status": () => (live.statusFail ? json({ ok: false, error: "no such plan" }, live.statusFail) : json({ ok: true, plan: plan() })),
      "POST /api/ext/form-plan-edit": (body) => (live.editFail ? json({ ok: false, error: "The daily limit for answer checks is used up." }, live.editFail) : edit(body)),
      "POST /api/ext/form-plan-values": () => { log.push("values"); return live.valuesFail ? json({ ok: false, code: "link-not-live", error: "The case-study link is not live yet." }, 409) : json({ ok: true, rows: executable() }); },
      "POST /api/ext/form-plan-cancel": () => { live.state = "cancelled"; return json({ ok: true }); },
      "POST /api/ext/bank-add": () => json({ ok: true, key: "panel-preferred-office" }),
      "POST /api/ext/file": (_body, parsed) => { log.push("upload"); return new Response(new TextEncoder().encode(`bytes of ${parsed.searchParams.get("name")}`), { status: 200 }); },
      ...(rest.handlers ?? {}),
    },
  });
  const original = env.chrome.scripting.executeScript.getMockImplementation();
  env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
    const source = injection.func ? injection.func.toString() : "";
    for (const [needle, name] of [["applyAll", "apply"], ["attachFile", "attach"], ["readBack", "readBack"], ["scanForm", "scan"]]) if (source.includes(needle)) log.push(name);
    return original(injection);
  });
  const run = async () => { for (const timer of timers.splice(0)) if (!timer.cancelled) await timer.fn(); };
  return { env, live, timers, run, log, plan };
}

const TAILORED = { ...JOBS[0], materials: [RESUME, "Jordan-Example-Cover-Letter-Acme.txt", "cover.md"], link_live: true };
const mounted = async (options = {}) => {
  const s = setup({ jobs: [TAILORED], ...options });
  s.env.app = await s.env.mount();
  return s;
};
const ask = async (s) => {
  click(s.env.q("[data-action=plan-claude]"));
  await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-confirm]")).not.toBeNull());
};
const start = async (s) => {
  await ask(s);
  click(s.env.q("[data-action=confirm-plan]"));
  await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan")).toHaveLength(1));
};
const planned = async (s) => {
  await start(s);
  await vi.waitFor(() => expect(s.timers.some((t) => !t.cancelled)).toBe(true));
  await s.run();
  await vi.waitFor(() => expect(s.env.qa("[data-role=form-plan-row]").length).toBeGreaterThan(0));
};
const row = (env, label) => env.qa("[data-role=form-plan-row]").find((r) => r.dataset.label === label);
const fillPlan = async (s) => {
  click(s.env.q("[data-action=fill-plan]"));
  await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-done]")).not.toBeNull());
};
const answerOffice = async (s, text = "Detroit") => {
  setValue(row(s.env, "Preferred office").querySelector("[name=plan-answer]"), text);
  click(row(s.env, "Preferred office").querySelector("[data-action=save-plan-answer]"));
  await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-edit")).toHaveLength(1));
};
const approve = async (s) => {
  click(row(s.env, "Why this role?").querySelector("[data-action=use-plan-draft]"));
  await vi.waitFor(() => expect(row(s.env, "Why this role?").querySelector("[data-action=use-plan-draft]").getAttribute("aria-pressed")).toBe("true"));
};

describe("who is offered Plan with Claude", () => {
  it("button hidden on LinkedIn", async () => {
    const jobs = [{ ...TAILORED, apply_url: "https://www.linkedin.com/jobs/view/1" }];
    const { env } = await mounted({ tabUrl: "https://www.linkedin.com/jobs/view/1", jobs });
    expect(env.q("[data-action=plan-claude]")).toBeNull();
    expect(env.q("[data-role=form-plan]")).toBeNull();
  });

  it("button hidden when job not tailored with Approve documents first", async () => {
    const jobs = JOBS.map((j) => (j.id === "acme-ceo" ? { ...j, status: "pursue" } : j));
    const { env } = await mounted({ jobs });
    expect(env.q("[data-action=plan-claude]")).toBeNull();
    expect(env.q("[data-role=form-plan-gate]").textContent).toMatch(/Approve documents first/);
  });

  it("button hidden for a job already applied", async () => {
    const { env } = await mounted({ jobs: [{ ...TAILORED, status: "applied" }] });
    expect(env.q("[data-action=plan-claude]")).toBeNull();
    expect(env.q("[data-role=form-plan-gate]")).toBeNull();
  });

  it("a tailored job on a form page has the button", async () => {
    const { env } = await mounted();
    expect(env.q("[data-action=plan-claude]")).not.toBeNull();
  });
});

describe("starting a plan", () => {
  it("no fields: says No form fields here to plan and calls nothing", async () => {
    const s = await mounted({ html: NO_FIELDS_HTML });
    click(s.env.q("[data-action=plan-claude]"));
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-message]")).not.toBeNull());
    expect(s.env.q("[data-role=form-plan-message]").textContent).toBe("No form fields here to plan.");
    expect(s.env.q("[data-role=form-plan-confirm]")).toBeNull();
    expect(s.env.calls.filter((c) => c.path.startsWith("/api/ext/form-plan"))).toEqual([]);
  });

  it("a form of only a checkbox has nothing to plan either", async () => {
    const s = await mounted({ html: '<!doctype html><body><form><label>I agree <input type="checkbox" name="a"></label></form></body>' });
    click(s.env.q("[data-action=plan-claude]"));
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-message]")).not.toBeNull());
    expect(s.env.callsTo("/api/ext/form-plan")).toEqual([]);
  });

  it("start needs two-step confirm: the first press only reads the form and asks", async () => {
    const s = await mounted();
    await ask(s);
    expect(s.env.q("[data-role=form-plan-confirm]").textContent).toMatch(/Claude/);
    expect(s.env.q("[data-role=form-plan-confirm]").textContent).toMatch(/usage/);
    expect(s.env.callsTo("/api/ext/form-plan")).toEqual([]);
    click(s.env.q("[data-action=cancel-plan-ask]"));
    expect(s.env.q("[data-role=form-plan-confirm]")).toBeNull();
    expect(s.env.callsTo("/api/ext/form-plan")).toEqual([]);
  });

  it("the second press posts the job, the address, the ats, the fields and the file slots with confirm: true", async () => {
    const s = await mounted();
    await start(s);
    const body = s.env.callsTo("/api/ext/form-plan")[0].body;
    expect(Object.keys(body).sort()).toEqual(["ats", "confirm", "fields", "job", "slots", "url"]);
    expect(body).toMatchObject({ job: "acme-ceo", url: "https://boards.greenhouse.io/acme/jobs/101", ats: "greenhouse", confirm: true });
    expect(body.fields.map((f) => f.label)).toEqual(["First name", "Why this role?", "Preferred office", "Work authorization", "I agree to the terms"]);
    for (const field of body.fields) expect(Object.keys(field).every((k) => ["id", "label", "widget", "required", "options", "maxLength", "context"].includes(k))).toBe(true);
    expect(body.fields.find((f) => f.label === "Work authorization").options).toEqual(["Yes", "Yes, I am authorized", "No"]);
    expect(body.slots).toEqual([expect.objectContaining({ label: "Upload documents", accept: ".pdf", has_file: false })]);
    expect(Object.keys(body.slots[0]).sort()).toEqual(["accept", "has_file", "hints", "id", "label"]);
  });

  it("the second press reads what each dropdown offers and sends it; nothing is chosen, and the lists are closed again", async () => {
    const s = await mounted({ html: `<!doctype html><body><form><label>First name <input name="first"></label>${comboHtml()}${comboHtml({ id: "q2", label: "City" })}</form></body>` });
    const win = s.env.page.window;
    const country = fakeSelect(win, win.document, "q1", ["Yes", "No"], { held: "No" });
    const remote = fakeSelect(win, win.document, "q2", ["Boston"], { remote: true });
    await ask(s);
    expect(country.opened()).toBe(0); // the first press only asks
    click(s.env.q("[data-action=confirm-plan]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan")).toHaveLength(1), { timeout: 4000 });
    const sent = s.env.callsTo("/api/ext/form-plan")[0].body.fields;
    expect(sent.find((f) => f.label.startsWith(COMBO_LABEL)).options).toEqual(["Yes", "No"]);
    expect(sent.find((f) => f.label.startsWith("City")).options).toBeNull(); // it lists only what is typed: planned by wording
    expect([country.committed(), country.picks, country.isOpen(), remote.committed(), remote.isOpen()]).toEqual(["No", [], false, null, false]);
  });

  it("a consent, pay or self-identification dropdown is never opened", async () => {
    const own = ["Gender", "Expected salary", "Do you consent to a background check?", "May we share your information with other organizations?"];
    const s = await mounted({ html: `<!doctype html><body><form><label>First name <input name="first"></label>${own.map((label, i) => comboHtml({ id: `q${i}`, label })).join("")}</form></body>` });
    const win = s.env.page.window;
    const fakes = own.map((_label, i) => fakeSelect(win, win.document, `q${i}`, ["Yes", "No"]));
    await start(s);
    expect(fakes.map((fake) => fake.opened())).toEqual([0, 0, 0, 0]);
    expect(s.env.callsTo("/api/ext/form-plan")[0].body.fields.slice(1).map((f) => f.options)).toEqual([null, null, null, null]);
  });

  it("a double press of Yes sends one request, and nothing goes to the old fill-plan route", async () => {
    const s = await mounted();
    await ask(s);
    const yes = s.env.q("[data-action=confirm-plan]");
    click(yes);
    click(yes);
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/fillplan")).toEqual([]);
  });

  it("a refusal shows the server's own sentence and starts no poll", async () => {
    const s = await mounted();
    s.live.start = () => json({ ok: false, code: "daily-cap", error: "Daily limit reached: 20 plans were made from the panel today." }, 429);
    await start(s);
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-error]").textContent).toContain("Daily limit reached"));
    expect(s.timers.filter((t) => !t.cancelled)).toEqual([]);
  });

  const RUNNING = () => json({ ok: false, code: "running", error: "A plan for this job is already being made.", n: 3 }, 409);
  const keptEntry = (over = {}) => ({ 11: { job: "acme-ceo", n: 3, url: "https://boards.greenhouse.io/acme/jobs/101", planned: [{ id: "jf-1", label: "First name", widget: "text" }], report: null, ...over } });

  it("a plan running for this tab's own entry (same plan, same page) is adopted with the inventory that was sent, and polled", async () => {
    const s = await mounted();
    s.live.start = RUNNING;
    s.env.session.data.formPlans = keptEntry(); // stored after the panel loaded, as a start in this tab would have left it
    await start(s);
    await vi.waitFor(() => expect(s.timers.some((t) => !t.cancelled)).toBe(true));
    await s.run();
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-status")[0]?.body).toEqual({ job: "acme-ceo", n: 3 }));
    expect(s.env.session.data.formPlans[11].planned).toEqual([{ id: "jf-1", label: "First name", widget: "text" }]);
  });

  it("a plan running for the job from another tab is not adopted: a fixed sentence, no poll, no status call, no Fill", async () => {
    const s = await mounted();
    s.live.start = RUNNING;
    await start(s);
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-error]").textContent).toBe("A plan for this job is being made in another tab. Wait for it to finish, then plan this form."));
    expect(s.timers.filter((t) => !t.cancelled)).toEqual([]);
    expect(s.env.callsTo("/api/ext/form-plan-status")).toEqual([]);
    expect(s.env.q("[data-action=fill-plan]")).toBeNull();
    expect(s.env.session.data.formPlans).toBeUndefined();
  });

  it("a stored entry for another plan number or another page does not make a running plan this tab's", async () => {
    for (const over of [{ n: 2 }, { url: "https://boards.greenhouse.io/acme/jobs/999" }]) {
      const s = await mounted();
      s.live.start = RUNNING;
      s.env.session.data.formPlans = keptEntry(over);
      await start(s);
      await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-error]").textContent).toMatch(/another tab/));
      expect(s.env.callsTo("/api/ext/form-plan-status")).toEqual([]);
      expect(s.env.q("[data-action=fill-plan]")).toBeNull();
    }
  });

  it("tab B never fills with tab A's plan: nothing is fetched or typed after the refusal", async () => {
    const s = await mounted();
    s.live.start = RUNNING;
    await start(s);
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-error]")).not.toBeNull());
    await s.run();
    expect(s.env.callsTo("/api/ext/form-plan-values")).toEqual([]);
    expect(s.env.pageValue("first")).toBe("");
    expect(s.env.qa("[data-role=form-plan-row]")).toEqual([]);
  });
});

describe("the plan and its states", () => {
  it("polls until ready then shows rows", async () => {
    const s = await mounted();
    await start(s);
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-state]").textContent).toMatch(/Claude is planning/));
    expect(s.env.q("[data-action=fill-plan]")).toBeNull();
    s.live.state = "running";
    await s.run();
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-status")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/form-plan-status")[0].body).toEqual({ job: "acme-ceo", n: 1 });
    s.live.state = "ready";
    await vi.waitFor(() => expect(s.timers.some((t) => !t.cancelled)).toBe(true));
    await s.run();
    await vi.waitFor(() => expect(s.env.qa("[data-role=form-plan-row]")).toHaveLength(6));
    const first = row(s.env, "First name");
    expect(first.dataset.planAction).toBe("bank");
    expect(first.textContent).toContain("first-name");
    expect(first.textContent).toContain("the name field");
    expect(row(s.env, "I agree to the terms").dataset.planAction).toBe("yours");
    expect(row(s.env, "Upload documents").textContent).toContain("resume");
    expect(s.env.q("[data-action=fill-plan]").disabled).toBe(false);
    expect(s.timers.filter((t) => !t.cancelled)).toEqual([]);
  });

  it("held shows fixed sentence and no rows", async () => {
    const s = await mounted();
    s.live.state = "held";
    await start(s);
    await vi.waitFor(() => expect(s.timers.some((t) => !t.cancelled)).toBe(true));
    await s.run();
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-held]")).not.toBeNull());
    expect(s.env.q("[data-role=form-plan-held]").textContent).toBe("The plan was held because it touched a withheld value.");
    expect(s.env.qa("[data-role=form-plan-row]")).toEqual([]);
  });

  it("failed shows no Fill", async () => {
    const s = await mounted();
    s.live.state = "failed";
    await start(s);
    await s.run();
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-failed]")).not.toBeNull());
    expect(s.env.q("[data-action=fill-plan]")).toBeNull();
    expect(s.env.q("[data-action=plan-claude]")).not.toBeNull();
  });

  it("needs-edits lists the findings and keeps Fill off", async () => {
    const s = await mounted();
    s.live.state = "needs-edits";
    s.live.drafts = { 1: { state: "needs-edits", findings: [{ rule: "pronoun", claims: [] }], text: DRAFT, own: false } };
    s.live.findings = [{ rule: "draft-1:pronoun", rows: [] }];
    await planned(s);
    expect(s.env.q("[data-role=form-plan-findings]").textContent).toMatch(/gendered pronoun/);
    expect(s.env.q("[data-action=fill-plan]").disabled).toBe(true);
  });

  it("a plan that failed its own check is not the drafts' problem: one plain sentence per rule, no rule names, no rows, and Plan again", async () => {
    const s = await mounted();
    s.live.state = "needs-edits";
    s.live.findings = [{ rule: "option-not-offered", rows: ["jf-4"] }, { rule: "must-be-yours", rows: ["jf-5"] }, { rule: "draft-1:pronoun", rows: [] }];
    await start(s);
    await vi.waitFor(() => expect(s.timers.some((t) => !t.cancelled)).toBe(true));
    await s.run();
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-findings]")).not.toBeNull());
    const text = s.env.q("[data-role=form-plan]").textContent;
    expect(text).not.toContain("Fix the drafts below");
    expect(s.env.q("[data-role=form-plan-rejected]").textContent).toBe(PLAN_REJECTED_TEXT);
    expect(s.env.q("[data-role=form-plan-findings]").textContent).toContain(PLAN_RULE_TEXT["option-not-offered"]);
    expect(s.env.q("[data-role=form-plan-findings]").textContent).toContain(PLAN_RULE_TEXT["must-be-yours"]);
    for (const rule of ["option-not-offered", "must-be-yours", "pronoun"]) expect(text).not.toContain(rule);
    expect(s.env.qa("[data-role=form-plan-row]")).toEqual([]);
    expect(s.env.q("[data-action=fill-plan]")).toBeNull();
    const again = s.env.q("[data-action=plan-claude]");
    expect(again.textContent).toBe("Plan again");
    expect(again.disabled).toBe(false);
  });

  it("a plan the applicant cancelled that reads rejected says it was cancelled, not that Claude's plan failed its check", async () => {
    const s = await mounted({ handlers: { "POST /api/ext/form-plan-cancel": () => json({ ok: true }) } }); // the stopped run left its first plan.json: jf reads it, not "cancelled"
    await start(s);
    s.live.state = "needs-edits"; // the first plan.json, written before the run was stopped, fails the check
    s.live.findings = [{ rule: "option-not-offered", rows: ["jf-4"] }];
    click(s.env.q("[data-action=cancel-plan]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-cancel")).toHaveLength(1));
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-rejected]")).not.toBeNull());
    const text = s.env.q("[data-role=form-plan-rejected]").textContent;
    expect(text).toBe(PLAN_CANCELLED_REJECTED_TEXT);
    expect(text).toMatch(/cancelled/i);
    expect(text).not.toMatch(/did not pass/);
    expect(s.env.q("[data-action=plan-claude]").textContent).toBe("Plan again");
  });

  it("a rejected plan the panel did not cancel is worded so it also fits a run that ran out of time or turns", async () => {
    const s = await mounted();
    s.live.state = "needs-edits";
    s.live.findings = [{ rule: "bad-proposals", rows: ["jf-4"] }];
    await start(s);
    await vi.waitFor(() => expect(s.timers.some((t) => !t.cancelled)).toBe(true));
    await s.run();
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-rejected]")).not.toBeNull());
    expect(s.env.q("[data-role=form-plan-rejected]").textContent).toBe(PLAN_REJECTED_TEXT);
    expect(PLAN_REJECTED_TEXT).toMatch(/not finish/);
    expect(PLAN_REJECTED_TEXT).not.toBe(PLAN_CANCELLED_REJECTED_TEXT);
  });

  it("a plan whose only findings are in its drafts keeps the drafts' text and its rows", async () => {
    const s = await mounted();
    s.live.state = "needs-edits";
    s.live.drafts = { 1: { state: "needs-edits", findings: [{ rule: "pronoun", claims: [] }], text: DRAFT, own: false } };
    s.live.findings = [{ rule: "draft-1:pronoun", rows: [] }];
    await planned(s);
    expect(s.env.q("[data-role=form-plan-state]").textContent).toBe("Fix the drafts below before Fill with plan.");
    expect(s.env.q("[data-role=form-plan-rejected]")).toBeNull();
    expect(s.env.qa("[data-role=form-plan-row]").length).toBeGreaterThan(0);
    expect(s.env.q("[data-action=plan-claude]").textContent).toBe("Plan with Claude");
  });

  it("cancel calls route", async () => {
    const s = await mounted();
    await start(s);
    click(s.env.q("[data-action=cancel-plan]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-cancel")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/form-plan-cancel")[0].body).toEqual({ job: "acme-ceo", n: 1 });
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-state]").textContent).toMatch(/cancelled/i));
  });

  it("three failed polls in a row stop the polling and say so", async () => {
    const s = await mounted();
    await start(s);
    s.live.statusFail = 500;
    for (let i = 0; i < 3; i += 1) {
      await vi.waitFor(() => expect(s.timers.some((t) => !t.cancelled)).toBe(true));
      await s.run();
    }
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-error]").textContent).toMatch(/stopped checking/));
    expect(s.timers.filter((t) => !t.cancelled)).toEqual([]);
  });
});

describe("answers, drafts and conflicts", () => {
  it("answer box stores through edit, and only on the press", async () => {
    const s = await mounted();
    await planned(s);
    const box = row(s.env, "Preferred office").querySelector("[name=plan-answer]");
    expect(row(s.env, "Preferred office").textContent).toContain("Which office would you prefer?");
    setValue(box, "Detroit");
    expect(s.env.callsTo("/api/ext/form-plan-edit")).toEqual([]);
    await answerOffice(s);
    expect(s.env.callsTo("/api/ext/form-plan-edit")[0].body).toEqual({ job: "acme-ceo", n: 1, kind: "answer", id: idOf(s.live.body, "Preferred office"), text: "Detroit", confirm: true });
    await vi.waitFor(() => expect(row(s.env, "Preferred office").querySelector("[name=plan-answer]").value).toBe("Detroit"));
  });

  it("an empty answer is not sent", async () => {
    const s = await mounted();
    await planned(s);
    click(row(s.env, "Preferred office").querySelector("[data-action=save-plan-answer]"));
    expect(s.env.callsTo("/api/ext/form-plan-edit")).toEqual([]);
  });

  it("an edit the manager refuses shows its sentence on that row", async () => {
    const s = await mounted();
    await planned(s);
    s.live.editFail = 429;
    setValue(row(s.env, "Preferred office").querySelector("[name=plan-answer]"), "Detroit");
    click(row(s.env, "Preferred office").querySelector("[data-action=save-plan-answer]"));
    await vi.waitFor(() => expect(row(s.env, "Preferred office").textContent).toContain("The daily limit for answer checks is used up."));
  });

  it("Save to bank offered for ask row, sends the label and the typed answer, and plans nothing again", async () => {
    const s = await mounted();
    await planned(s);
    expect(row(s.env, "First name").querySelector("[data-action=save-plan-bank]")).toBeNull();
    setValue(row(s.env, "Preferred office").querySelector("[name=plan-answer]"), "Detroit");
    click(row(s.env, "Preferred office").querySelector("[data-action=save-plan-bank]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/bank-add")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/bank-add")[0].body).toEqual({ label: "Preferred office", value: "Detroit", confirm: true });
    await vi.waitFor(() => expect(row(s.env, "Preferred office").textContent).toContain("panel-preferred-office"));
    expect(s.env.callsTo("/api/ext/fillplan")).toEqual([]);
  });

  it("a draft row shows the draft and its guard state, with Use this answer and Edit", async () => {
    const s = await mounted();
    await planned(s);
    const draft = row(s.env, "Why this role?");
    expect(draft.textContent).toContain(DRAFT);
    expect(draft.querySelector("[data-role=plan-draft-guard]").textContent).toMatch(/clean/i);
    expect(draft.querySelector("[data-action=use-plan-draft]").getAttribute("aria-pressed")).toBe("false");
    expect(draft.querySelector("[data-action=edit-plan-draft]")).not.toBeNull();
  });

  it("Use this answer sends an approval, and pressing it again withdraws it", async () => {
    const s = await mounted();
    await planned(s);
    await approve(s);
    expect(s.env.callsTo("/api/ext/form-plan-edit")[0].body).toEqual({ job: "acme-ceo", n: 1, kind: "approve", id: idOf(s.live.body, "Why this role?"), value: true, confirm: true });
    click(row(s.env, "Why this role?").querySelector("[data-action=use-plan-draft]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-edit")).toHaveLength(2));
    expect(s.env.callsTo("/api/ext/form-plan-edit")[1].body.value).toBe(false);
  });

  it("an edited draft is sent only on Save edit", async () => {
    const s = await mounted();
    await planned(s);
    click(row(s.env, "Why this role?").querySelector("[data-action=edit-plan-draft]"));
    const box = row(s.env, "Why this role?").querySelector("[name=plan-draft-text]");
    setValue(box, "My own words about the role.");
    expect(s.env.callsTo("/api/ext/form-plan-edit")).toEqual([]);
    click(row(s.env, "Why this role?").querySelector("[data-action=save-plan-draft]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-edit")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/form-plan-edit")[0].body).toMatchObject({ kind: "draft", text: "My own words about the role.", confirm: true });
  });

  it("a draft the run never wrote offers Edit with an empty box, and a saved edit mends the plan", async () => {
    const s = await mounted();
    s.live.state = "needs-edits";
    s.live.drafts = { 1: { state: "needs-edits", findings: [{ rule: "empty" }, { rule: "claims-missing" }], text: null, own: false } };
    s.live.findings = [{ rule: "draft-1:empty", rows: [] }, { rule: "draft-1:claims-missing", rows: [] }];
    await planned(s);
    expect(row(s.env, "Why this role?").querySelector("[data-role=plan-draft-failed]")).not.toBeNull();
    expect(row(s.env, "Why this role?").querySelector("[data-action=use-plan-draft]").disabled).toBe(true);
    click(row(s.env, "Why this role?").querySelector("[data-action=edit-plan-draft]"));
    const box = row(s.env, "Why this role?").querySelector("[name=plan-draft-text]");
    expect(box.value).toBe("");
    setValue(box, "My own words about the role.");
    click(row(s.env, "Why this role?").querySelector("[data-action=save-plan-draft]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-edit")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/form-plan-edit")[0].body).toMatchObject({ kind: "draft", text: "My own words about the role." });
    await vi.waitFor(() => expect(row(s.env, "Why this role?").textContent).toContain("My own words about the role."));
  });

  it("a held draft has no Edit", async () => {
    const s = await mounted();
    s.live.state = "needs-edits";
    s.live.drafts = { 1: { state: "held", findings: [], text: null, own: false } };
    await planned(s);
    expect(row(s.env, "Why this role?").querySelector("[data-action=edit-plan-draft]")).toBeNull();
  });

  it("conflict defaults to bank, switch sends choice", async () => {
    const s = await mounted({ conflict: true });
    await planned(s);
    const auth = row(s.env, "Work authorization");
    // The plan row is Claude's (work-authorization); the exact bank match from hint.json is work-auth. The sentence must call each by its own name.
    expect(auth.querySelector("[data-role=plan-conflict]").textContent).toBe("Your bank entry work-auth (answer: Yes) matches this question exactly. Claude suggests work-authorization (answer: Yes, I am authorized) instead.");
    expect(auth.querySelector("[data-role=plan-chosen]").textContent).toMatch(/bank/i);
    // The row's own line names the entry that will be filled for the choice on screen: the bank entry by default, Claude's after the switch.
    expect(auth.querySelector("[data-role=plan-filled-key]").textContent).toBe("work-auth");
    expect(auth.querySelector("[data-role=plan-filled-option]").textContent).toBe("option: Yes");
    click(auth.querySelector("[data-action=plan-switch]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-edit")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/form-plan-edit")[0].body).toEqual({ job: "acme-ceo", n: 1, kind: "choice", id: idOf(s.live.body, "Work authorization"), value: "claude", confirm: true });
    await vi.waitFor(() => expect(row(s.env, "Work authorization").querySelector("[data-role=plan-chosen]").textContent).toMatch(/Claude/));
    expect(row(s.env, "Work authorization").querySelector("[data-role=plan-filled-key]").textContent).toBe("work-authorization");
    expect(row(s.env, "Work authorization").querySelector("[data-role=plan-filled-option]").textContent).toBe("option: Yes, I am authorized");
    click(row(s.env, "Work authorization").querySelector("[data-action=plan-switch]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-edit")).toHaveLength(2));
    expect(s.env.callsTo("/api/ext/form-plan-edit")[1].body.value).toBe("bank");
  });

  it("a copy row has the existing Copy button, which fetches one value on the click", async () => {
    const s = await mounted({ values: { "visa-notes": "needs sponsorship later" } });
    s.live.start = (body) => {
      const rows = [{ id: idOf(body, "First name"), action: "copy", key: "visa-notes", reason: "the bank entry is copy-only" }];
      s.live.copyRows = rows;
      return json({ ok: true, plan: { n: 1, state: "ready", rows, findings: [], drafts: {}, user: emptyUser() } }, 202);
    };
    s.live.state = "ready";
    await start(s);
    await vi.waitFor(() => expect(s.env.qa("[data-role=form-plan-row]").length).toBeGreaterThan(0));
    expect(s.env.callsTo("/api/ext/value")).toEqual([]);
    click(row(s.env, "First name").querySelector("[data-action=copy]"));
    await vi.waitFor(() => expect(s.env.written).toEqual(["needs sponsorship later"]));
  });
});

describe("Fill with plan", () => {
  it("is off until the plan is ready, and sends nothing before the press", async () => {
    const s = await mounted();
    await planned(s);
    expect(s.env.callsTo("/api/ext/form-plan-values")).toEqual([]);
    expect(s.env.q("[data-action=fill-plan]").disabled).toBe(false);
    expect(s.env.pageValue("first")).toBe("");
  });

  it("Fill with plan calls values then applyPlan, combo and attach then readBack", async () => {
    const s = await mounted();
    await planned(s);
    s.log.length = 0;
    await answerOffice(s);
    await approve(s);
    s.log.length = 0;
    await fillPlan(s);
    // Attach first, as Fill and attach does: the upload and the attach, a wait, a rescan, then the answers from the fresh scan, then the read-back.
    expect(s.log.filter((name) => name !== "scan").slice(0, 5)).toEqual(["values", "upload", "attach", "apply", "readBack"]);
    const afterAttach = s.log.slice(s.log.indexOf("attach") + 1);
    expect(afterAttach.indexOf("scan")).toBeGreaterThan(-1);
    expect(afterAttach.indexOf("scan")).toBeLessThan(afterAttach.indexOf("apply"));
    expect(s.env.callsTo("/api/ext/form-plan-values")[0].body).toEqual({ job: "acme-ceo", n: 1, confirm: true });
    expect(s.env.pageValue("first")).toBe("Jordan");
    expect(s.env.pageValue("office")).toBe("Detroit");
    expect(s.env.pageValue("why")).toBe(DRAFT);
    expect(s.env.pageValue("auth")).toBe("Yes, I am authorized");
    const input = s.env.page.window.document.getElementById("docs");
    expect(s.env.shim.filesOf(input).map((f) => f.name)).toEqual([RESUME]);
    const apply = s.env.scripts.find((sc) => sc.func && sc.func.toString().includes("applyAll"));
    expect(apply.args[0].map((item) => item.widget).sort()).toEqual(["select", "text", "text", "textarea"]);
    expect(apply.args[1]).toBe(false);
    const checkbox = s.env.page.window.document.querySelector("[name=terms]");
    expect(checkbox.checked).toBe(false);
  });

  it("the report lists every row with its outcome and says it did not submit", async () => {
    const s = await mounted();
    await planned(s);
    await answerOffice(s);
    await approve(s);
    await fillPlan(s);
    const outcome = (label) => row(s.env, label).dataset.outcome;
    expect(["First name", "Preferred office", "Why this role?", "Work authorization", "Upload documents"].map(outcome)).toEqual(["filled", "filled", "filled", "filled", "filled"]);
    expect(outcome("I agree to the terms")).toBe("yours");
    expect(s.env.q("[data-role=form-plan-done]").textContent).toContain(DONE_TEXT);
    expect(s.env.q("[data-role=form-plan-summary]").textContent).toMatch(/Filled 5/);
  });

  it("unapproved draft not filled, and the report says it is waiting for the applicant", async () => {
    const s = await mounted();
    await planned(s);
    await fillPlan(s);
    expect(s.env.pageValue("why")).toBe("");
    expect(row(s.env, "Why this role?").dataset.outcome).toBe("pending");
    expect(row(s.env, "Why this role?").textContent).toContain(SKIP_WORDS.waitingApproval);
    expect(row(s.env, "Preferred office").dataset.outcome).toBe("pending");
    expect(row(s.env, "Preferred office").textContent).toContain(SKIP_WORDS.waitingAnswer);
    expect(s.env.pageValue("office")).toBe("");
  });

  it("a field that already holds a different answer is kept, and the report says so", async () => {
    const s = await mounted();
    await planned(s);
    s.env.typeInPage("first", "Someone else");
    await fillPlan(s);
    expect(s.env.pageValue("first")).toBe("Someone else");
    expect(row(s.env, "First name").dataset.outcome).toBe("not-filled");
    expect(row(s.env, "First name").textContent).toContain(SKIP_WORDS.alreadyFilled);
  });

  it("an upload the manager refuses is reported as documents not ready, and the rest is still filled", async () => {
    const s = await mounted({ handlers: { "POST /api/ext/file": () => json({ ok: false, code: "link-not-live", error: "The case-study link is not live yet." }, 409) } });
    await planned(s);
    await fillPlan(s);
    expect(s.env.pageValue("first")).toBe("Jordan");
    expect(row(s.env, "Upload documents").dataset.outcome).toBe("not-filled");
    expect(row(s.env, "Upload documents").textContent).toContain(SKIP_WORDS.gate);
    expect(s.env.q("[data-role=attach-refusal]").textContent).toContain("The case-study link is not live yet.");
  });

  it("a file the slot would not take reads its real reason, not the documents gate", async () => {
    const s = await mounted({ html: HTML.replace('accept=".pdf"', 'accept=".docx"') });
    await planned(s);
    await fillPlan(s);
    expect(s.env.pageValue("first")).toBe("Jordan");
    const upload = row(s.env, "Upload documents");
    expect(upload.dataset.outcome).toBe("not-filled");
    expect(upload.textContent).toContain(SKIP_WORDS.fileType);
    expect(upload.textContent).not.toContain(SKIP_WORDS.gate);
    expect(s.env.callsTo("/api/ext/file")).toEqual([]);
  });

  /** A page that empties this box the first `times` the extension fills it. */
  const forgetful = (s, name, times) => {
    const box = s.env.page.window.document.querySelector(`[name=${name}]`);
    let filled = 0;
    box.addEventListener("change", () => { filled += 1; if (filled <= times) box.value = ""; });
    return () => filled;
  };

  it("an answer the page dropped is tried once more by itself, and only that one", async () => {
    const s = await mounted();
    await planned(s);
    const first = forgetful(s, "first", 1);
    const auth = forgetful(s, "auth", 0);
    await fillPlan(s);
    expect(s.env.pageValue("first")).toBe("Jordan");
    expect(row(s.env, "First name").dataset.outcome).toBe("filled");
    expect([first(), auth()]).toEqual([2, 1]);
    expect(s.env.callsTo("/api/ext/form-plan-values")).toHaveLength(1);
  });

  it("an answer the page drops twice is reported as not kept, and is not tried a third time", async () => {
    const s = await mounted();
    await planned(s);
    const first = forgetful(s, "first", 9);
    await fillPlan(s);
    expect(row(s.env, "First name").dataset.outcome).toBe("not-filled");
    expect(row(s.env, "First name").textContent).toContain(SKIP_WORDS.notKept);
    expect(first()).toBe(2);
  });

  it("a page that tried to send the form is not pressed a second time", async () => {
    const s = await mounted();
    await planned(s);
    const first = forgetful(s, "first", 9);
    const { document } = s.env.page.window;
    document.querySelector("[name=first]").addEventListener("change", () => document.querySelector("form").requestSubmit());
    await fillPlan(s);
    expect(first()).toBe(1);
    expect(row(s.env, "First name").dataset.outcome).toBe("not-filled");
    expect(s.env.q("[data-role=form-plan]").textContent).toMatch(/tried to send the form/);
  });

  it("Plan the rest: offered after a fill, asks first, and sends only what is empty and not the applicant's", async () => {
    const s = await mounted();
    await planned(s);
    expect(s.env.q("[data-action=plan-rest]")).toBeNull();
    await fillPlan(s);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.env.callsTo("/api/ext/form-plan")).toHaveLength(1); // no second plan by itself
    const { document } = s.env.page.window;
    const added = document.createElement("label");
    added.innerHTML = 'Notice period <input name="notice">';
    document.querySelector("form").append(added);
    click(s.env.q("[data-action=plan-rest]"));
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-rest]")).not.toBeNull());
    expect(s.env.callsTo("/api/ext/form-plan")).toHaveLength(1);
    click(s.env.q("[data-action=confirm-plan]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan")).toHaveLength(2));
    const { body } = s.env.callsTo("/api/ext/form-plan")[1];
    expect(body.fields.map((f) => f.label)).toEqual(["Why this role?", "Preferred office", "Notice period"]); // filled ones and the terms box are out
    expect(body.slots).toEqual([]);
  });

  it("Plan the rest with nothing left says so and costs nothing", async () => {
    const s = await mounted();
    await planned(s);
    await fillPlan(s);
    for (const name of ["why", "office"]) s.env.typeInPage(name, "Typed by the applicant");
    click(s.env.q("[data-action=plan-rest]"));
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-message]")?.textContent).toMatch(/Nothing is left to plan/));
    expect(s.env.q("[data-role=form-plan-confirm]")).toBeNull();
    expect(s.env.callsTo("/api/ext/form-plan")).toHaveLength(1);
  });

  it("required fields that are still empty are listed first in the report", async () => {
    const s = await mounted({ html: HTML.replace('name="office"', 'name="office" required').replace('name="first"', 'name="first" required') });
    await planned(s);
    await fillPlan(s);
    expect([...s.env.q("[data-role=form-plan-needed]").querySelectorAll("li")].map((li) => li.textContent)).toEqual([`Preferred office: ${SKIP_WORDS.waitingAnswer}`]);
  });

  it("only the file the plan names is fetched from the manager", async () => {
    const s = await mounted();
    await planned(s);
    await fillPlan(s);
    expect(s.env.callsTo("/api/ext/file").map((c) => c.search)).toEqual([expect.stringContaining(`name=${RESUME}`)]);
  });

  it("the manager refusing the values shows its sentence and types nothing", async () => {
    const s = await mounted();
    await planned(s);
    s.live.valuesFail = true;
    click(s.env.q("[data-action=fill-plan]"));
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-error]").textContent).toContain("The case-study link is not live yet."));
    expect(s.env.pageValue("first")).toBe("");
    expect(s.env.q("[data-role=form-plan-done]")).toBeNull();
  });

  it("refuses on LinkedIn before it asks the manager or the page for anything", async () => {
    const jobs = [{ ...TAILORED, apply_url: "https://www.linkedin.com/jobs/view/1" }];
    const s = await mounted({ tabUrl: "https://www.linkedin.com/jobs/view/1", jobs });
    expect(s.env.q("[data-action=fill-plan]")).toBeNull();
    expect(s.env.callsTo("/api/ext/form-plan-values")).toEqual([]);
  });

  it("stale field after page change reads plan again, and nothing is typed there", async () => {
    const s = await mounted();
    await planned(s);
    const label = s.env.page.window.document.querySelector("[name=first]").closest("label");
    label.firstChild.textContent = "Given name ";
    await fillPlan(s);
    expect(s.env.pageValue("first")).toBe("");
    expect(row(s.env, "First name").dataset.outcome).toBe("not-filled");
    expect(row(s.env, "First name").textContent).toContain(STALE_PLAN_WORDS);
    expect(row(s.env, "Work authorization").dataset.outcome).toBe("filled");
  });

  it("a resume parse that renumbers the fields cannot move an answer: each row follows its own field by label, and nothing is typed in another one", async () => {
    const s = await mounted();
    await planned(s);
    // The upload makes the page add a field ahead of the others (an ATS "autofill from resume"): every scan id after it moves by one.
    const original = s.env.chrome.scripting.executeScript.getMockImplementation();
    let inserted = false;
    s.env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      const result = await original(injection);
      if (!inserted && injection.func && injection.func.toString().includes("attachFile")) {
        inserted = true;
        const doc = s.env.page.window.document;
        const extra = doc.createElement("label");
        extra.innerHTML = 'Nickname <input name="nick">';
        doc.querySelector("form").prepend(extra);
      }
      return result;
    });
    await fillPlan(s);
    expect(inserted).toBe(true);
    expect(s.env.pageValue("nick")).toBe("");
    expect(s.env.pageValue("first")).toBe("Jordan"); // the planned First name field moved from jf-1 to jf-2: found again by its label
    expect(s.env.pageValue("office")).toBe("");
    expect(row(s.env, "First name").dataset.outcome).toBe("filled");
    expect(row(s.env, "Work authorization").dataset.outcome).toBe("filled");
  });

  describe("fields renumbered between the plan and the press (a field inserted above, a conditional field)", () => {
    const COVER = "Jordan-Example-Cover-Letter-Acme.txt";
    const FILES_HTML = `<!doctype html><body><form>
      <label>First name <input name="first"></label>
      <div><label for="resume">Resume/CV</label><input type="file" id="resume" accept=".pdf"></div>
      <div><label for="cover">Cover Letter</label><input type="file" id="cover"></div>
    </form></body>`;
    const insertAbove = (s, html = 'Nickname <input name="nick">') => {
      const doc = s.env.page.window.document;
      const extra = doc.createElement("label");
      extra.innerHTML = html;
      doc.querySelector("form").prepend(extra);
    };

    it("the resume goes in the resume slot and the cover letter in the cover slot after the ids shift, and the report says both are filled", async () => {
      const s = await mounted({
        html: FILES_HTML,
        rowsFor: (body) => [
          { id: idOf(body, "First name"), action: "bank", key: "first-name" },
          { id: idOf(body, "Resume/CV"), action: "attach", file: "resume", reason: "the CV slot" },
          { id: idOf(body, "Cover Letter"), action: "attach", file: "cover", reason: "the cover letter slot" },
        ],
        execFor: (body) => [
          { id: idOf(body, "First name"), widget: "text", action: "bank", source: "bank", key: "first-name", value: "Jordan" },
          { id: idOf(body, "Resume/CV"), widget: "file", action: "attach", source: "file", file: RESUME },
          { id: idOf(body, "Cover Letter"), widget: "file", action: "attach", source: "file", file: COVER },
        ],
      });
      await planned(s);
      insertAbove(s); // the page grew a field above the upload slots after the plan was made: every id moved by one
      await fillPlan(s);
      const doc = s.env.page.window.document;
      expect(s.env.shim.filesOf(doc.getElementById("resume")).map((f) => f.name)).toEqual([RESUME]);
      expect(s.env.shim.filesOf(doc.getElementById("cover")).map((f) => f.name)).toEqual([COVER]);
      expect(s.env.pageValue("first")).toBe("Jordan");
      expect(s.env.pageValue("nick")).toBe("");
      expect(["First name", "Resume/CV", "Cover Letter"].map((label) => row(s.env, label).dataset.outcome)).toEqual(["filled", "filled", "filled"]);
    });

    it("two fields with the same label and widget are both stale: nothing is typed or reported as filled", async () => {
      const s = await mounted({
        html: '<!doctype html><body><form><label>Company <input name="c1"></label><label>Company <input name="c2"></label></form></body>',
        rowsFor: (body) => body.fields.map((f, i) => ({ id: f.id, action: "bank", key: `company-${i}` })),
        execFor: (body) => body.fields.map((f, i) => ({ id: f.id, widget: "text", action: "bank", source: "bank", key: `company-${i}`, value: i === 0 ? "Initech" : "Globex" })),
      });
      await planned(s);
      await fillPlan(s);
      expect(s.env.pageValue("c1")).toBe("");
      expect(s.env.pageValue("c2")).toBe("");
      const rows = s.env.qa("[data-role=form-plan-row]");
      expect(rows.map((r) => r.dataset.outcome)).toEqual(["not-filled", "not-filled"]);
      for (const r of rows) expect(r.textContent).toContain(STALE_PLAN_WORDS);
    });
  });

  it("a planned react-select or type-ahead is filled through combo.js with the plan's option texts, and the report says filled", async () => {
    const COUNTRIES = ["1 - United States", "2 - Canada", "3 - Other"];
    const s = await mounted({
      html: `<!doctype html><body><form><label>First name <input name="first"></label>${comboHtml()}</form></body>`,
      rowsFor: (body) => [
        { id: idOf(body, "First name"), action: "bank", key: "first-name" },
        { id: idOf(body, COMBO_LABEL), action: "bank", key: "work-country", reason: "the dropdown lists countries" },
      ],
      execFor: (body) => [
        { id: idOf(body, "First name"), widget: "text", action: "bank", source: "bank", key: "first-name", value: "Jordan" },
        // Claude's proposal ("1 - United States") is what the page offers; the bank's own wording ("United States") is not an option text there.
        { id: idOf(body, COMBO_LABEL), widget: "typeahead", action: "bank", source: "claude-option", key: "work-country", value: "United States", option_texts: ["United States", "1 - United States"] },
      ],
    });
    const win = s.env.page.window;
    const fake = fakeSelect(win, win.document, "q1", COUNTRIES);
    await planned(s);
    await fillPlan(s);
    expect(fake.committed()).toBe("1 - United States");
    expect(fake.picks).toEqual(["1 - United States"]);
    expect(row(s.env, COMBO_LABEL).dataset.outcome).toBe("filled");
    expect(row(s.env, COMBO_LABEL).textContent).not.toContain("United States"); // the report is words only
    const apply = s.env.scripts.find((sc) => sc.func && sc.func.toString().includes("applyAll"));
    expect(apply.args[0].find((item) => item.widget === "typeahead").option_texts).toEqual(["United States", "1 - United States"]);
  });

  it("fillWithPlan itself refuses on a LinkedIn tab: no call to the manager and none to the page, whatever state the plan is in", async () => {
    const jobs = [{ ...TAILORED, apply_url: "https://www.linkedin.com/jobs/view/1" }];
    const s = await mounted({ tabUrl: "https://www.linkedin.com/jobs/view/1", jobs });
    const { app } = s.env;
    Object.assign(app.state.formPlan, { n: 1, job: "acme-ceo", status: { n: 1, state: "ready", rows: [{ id: "jf-1", action: "bank", key: "first-name" }], findings: [], drafts: {}, user: emptyUser() } });
    const scriptsBefore = s.env.scripts.length;
    await app.actions.fillWithPlan();
    expect(s.env.callsTo("/api/ext/form-plan-values")).toEqual([]);
    expect(s.env.callsTo("/api/ext/file")).toEqual([]);
    expect(s.env.scripts.length).toBe(scriptsBefore);
    expect(app.state.formPlan.error).toBe(LINKEDIN_TEXT);
    expect(app.state.formPlan.filling).toBe(false);
    expect(app.state.formPlan.report).toBeNull();
  });

  it("a planned fill that attaches saves the application link on the same conditions as Fill and attach", async () => {
    const NO_LINK = { ...TAILORED, apply_url: null, urls: ["https://boards.greenhouse.io/acme/jobs/101?gh_jid=101"] };
    const s = await mounted({ jobs: [NO_LINK] });
    await planned(s);
    await fillPlan(s);
    expect(s.env.callsTo("/api/ext/bind")).toHaveLength(1);
    expect(s.env.callsTo("/api/ext/bind")[0].body).toMatchObject({ job: "acme-ceo", url: "https://boards.greenhouse.io/acme/jobs/101" });
    const byCompany = await mounted({ jobs: [{ ...TAILORED, apply_url: null, urls: [] }] });
    await planned(byCompany);
    await fillPlan(byCompany);
    expect(byCompany.env.callsTo("/api/ext/bind")).toEqual([]);
  });

  it("no answer or bank value stays in panel state or in storage after a fill: only digests, ids, labels and words", async () => {
    const s = await mounted();
    await planned(s);
    await answerOffice(s);
    await approve(s);
    await fillPlan(s);
    const { app } = s.env;
    const held = JSON.stringify([[...app.state.fill.plannedItems], app.state.formPlan.report, app.state.formPlan.planned, s.env.session.data.formPlans]);
    for (const value of ["Jordan", "Detroit", DRAFT, "Yes, I am authorized"]) expect(held).not.toContain(value);
    expect(held).toContain("first-name"); // the key and the digests are what the record step keeps
    expect(app.state.fill.plannedItems.size).toBeGreaterThan(0);
  });

  it("only one press of Fill with plan runs at a time", async () => {
    const s = await mounted();
    await planned(s);
    const press = s.env.q("[data-action=fill-plan]");
    click(press);
    click(press);
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-done]")).not.toBeNull());
    expect(s.env.callsTo("/api/ext/form-plan-values")).toHaveLength(1);
  });
});

describe("the panel reopened", () => {
  it("report survives panel reopen, and the answers come back from the manager's status", async () => {
    const s = await mounted();
    await planned(s);
    await answerOffice(s);
    await approve(s);
    await fillPlan(s);
    s.env.app.stop();
    const stored = JSON.stringify(s.env.session.data.formPlans);
    expect(stored).not.toContain("Jordan"); // the executable plan carries bank values: it is never kept
    expect(stored).not.toContain("Detroit");
    s.env.calls.length = 0;
    await s.env.mount();
    await vi.waitFor(() => expect(s.env.qa("[data-role=form-plan-row]")).toHaveLength(6));
    expect(s.env.callsTo("/api/ext/form-plan-status")[0].body).toEqual({ job: "acme-ceo", n: 1 });
    expect(row(s.env, "First name").dataset.outcome).toBe("filled");
    expect(row(s.env, "Preferred office").querySelector("[name=plan-answer]").value).toBe("Detroit");
    expect(row(s.env, "Why this role?").querySelector("[data-action=use-plan-draft]").getAttribute("aria-pressed")).toBe("true");
    expect(s.env.q("[data-role=form-plan-done]")).not.toBeNull();
    expect(s.env.callsTo("/api/ext/form-plan")).toEqual([]);
  });

  it("a plan the manager no longer has is dropped with a plain sentence", async () => {
    const s = await mounted();
    await planned(s);
    s.env.app.stop();
    s.live.statusFail = 404;
    await s.env.mount();
    await vi.waitFor(() => expect(s.env.q("[data-role=form-plan-error]")).not.toBeNull());
    expect(s.env.qa("[data-role=form-plan-row]")).toEqual([]);
    await vi.waitFor(() => expect(s.env.session.data.formPlans?.[11]).toBeUndefined()); // the stored entry goes too: a reopen does not ask again
  });

  it("a plan made on another page address is not restored", async () => {
    const s = await mounted();
    await planned(s);
    s.env.app.stop();
    s.env.navigate("https://boards.greenhouse.io/acme/jobs/101?step=2");
    s.env.calls.length = 0;
    await s.env.mount();
    expect(s.env.callsTo("/api/ext/form-plan-status")).toEqual([]);
    expect(s.env.qa("[data-role=form-plan-row]")).toEqual([]);
  });

  it("a running plan is polled again after a reopen", async () => {
    const s = await mounted();
    s.live.state = "running";
    await start(s);
    s.env.app.stop();
    await s.env.mount();
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-status").length).toBeGreaterThan(0));
    expect(s.env.q("[data-role=form-plan-state]").textContent).toMatch(/Claude is planning/);
  });
});

describe("Mark applied after a planned fill", () => {
  it("records the values that went in with their sources", async () => {
    const s = await mounted();
    await planned(s);
    await answerOffice(s);
    await approve(s);
    await fillPlan(s);
    setChecked(s.env.q("input[name=confirm]"), true);
    click(s.env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/record")).toHaveLength(1));
    const rows = Object.fromEntries(s.env.callsTo("/api/ext/record")[0].body.fields.map((r) => [r.label, r]));
    expect(rows["First name"]).toMatchObject({ source: "bank", canonical_key: "first-name", value: "Jordan", read_back: true });
    expect(rows["Work authorization"]).toMatchObject({ source: "bank", canonical_key: "work-authorization", value: "Yes, I am authorized", read_back: true });
    expect(rows["Preferred office"]).toMatchObject({ source: "user", value: "Detroit", read_back: true });
    expect(rows["Why this role?"]).toMatchObject({ source: "generated", guarded: true, value: DRAFT });
    expect(rows["Upload documents"]).toMatchObject({ type: "file", value: RESUME });
    expect(rows["I agree to the terms"]).toBeUndefined();
  });

  it("an edited draft is recorded as the applicant's own", async () => {
    const s = await mounted();
    await planned(s);
    click(row(s.env, "Why this role?").querySelector("[data-action=edit-plan-draft]"));
    setValue(row(s.env, "Why this role?").querySelector("[name=plan-draft-text]"), "My own words about the role.");
    click(row(s.env, "Why this role?").querySelector("[data-action=save-plan-draft]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/form-plan-edit")).toHaveLength(1));
    await vi.waitFor(() => expect(row(s.env, "Why this role?").querySelector("[data-action=use-plan-draft]")).not.toBeNull());
    await approve(s);
    await fillPlan(s);
    setChecked(s.env.q("input[name=confirm]"), true);
    click(s.env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/record")).toHaveLength(1));
    const why = s.env.callsTo("/api/ext/record")[0].body.fields.find((r) => r.label === "Why this role?");
    expect(why).toMatchObject({ source: "user", value: "My own words about the role." });
    expect(why.guarded).toBeUndefined();
  });

  it("the saved copy of the form, for the Looks submitted tap, holds the same rows and never a copy-only value", async () => {
    const s = await mounted();
    await planned(s);
    await answerOffice(s);
    await fillPlan(s);
    const snapshot = s.env.session.data.recordSnapshots[11];
    const rows = Object.fromEntries(snapshot.rows.map((r) => [r.label, r]));
    expect(rows["First name"]).toMatchObject({ source: "bank", canonical_key: "first-name" });
    expect(rows["Preferred office"]).toMatchObject({ source: "user", value: "Detroit" });
    expect(JSON.stringify(s.env.session.data.formPlans)).not.toContain("Jordan");
  });

  const copyOnlyOffice = (body) => json(body.fields.map((f) => ({
    id: f.id, label: f.label, widget: f.widget, action: f.label === "Preferred office" ? "copy" : "manual", key: f.label === "Preferred office" ? "pref-office" : null,
    value: null, chosen_option: null, reason: "",
  })));

  it("the saved copy withholds a field the exact fill-plan marks copy-only, though Claude planned it as an ask", async () => {
    const s = await mounted({ handlers: { "POST /api/ext/fillplan": copyOnlyOffice } });
    await planned(s);
    await answerOffice(s);
    await fillPlan(s);
    expect(s.env.callsTo("/api/ext/fillplan")).toHaveLength(1);
    const rows = Object.fromEntries(s.env.session.data.recordSnapshots[11].rows.map((r) => [r.label, r]));
    expect(rows["Preferred office"].value).toBe("[withheld]");
    expect(rows["First name"]).toMatchObject({ source: "bank", value: "Jordan" });
    expect(JSON.stringify(s.env.session.data.recordSnapshots)).not.toContain("Detroit");
  });

  it("a fill-plan answer that is not a list is a failure too: no copy of the answers is kept", async () => {
    const s = await mounted({ handlers: { "POST /api/ext/fillplan": () => json({ ok: true }) } });
    await planned(s);
    await answerOffice(s);
    await fillPlan(s);
    expect(s.env.session.data.recordSnapshots?.[11]).toBeUndefined();
    expect(s.env.q("[data-role=form-plan-error]").textContent).toMatch(/copy-only/);
  });

  it("the saved copy withholds a copy-only field by its id on this scan, though the label the route echoes differs from the scanned one", async () => {
    const echoed = (body) => json(body.fields.map((f) => ({
      id: f.id, label: f.label === "Preferred office" ? "Preferred office (cleaned)" : f.label, widget: f.widget, action: f.label === "Preferred office" ? "copy" : "manual", key: null,
      value: null, chosen_option: null, reason: "",
    })));
    const s = await mounted({ handlers: { "POST /api/ext/fillplan": echoed } });
    await planned(s);
    await answerOffice(s);
    await fillPlan(s);
    const rows = Object.fromEntries(s.env.session.data.recordSnapshots[11].rows.map((r) => [r.label, r]));
    expect(rows["Preferred office"].value).toBe("[withheld]");
    expect(JSON.stringify(s.env.session.data.recordSnapshots)).not.toContain("Detroit");
  });

  it("when the exact fill-plan cannot be asked, no copy of the answers is kept and the report says why", async () => {
    const s = await mounted({ handlers: { "POST /api/ext/fillplan": () => json({ error: "down" }, 500) } });
    await planned(s);
    await answerOffice(s);
    await fillPlan(s);
    expect(s.env.session.data.recordSnapshots?.[11]).toBeUndefined();
    expect(s.env.q("[data-role=form-plan-error]").textContent).toMatch(/copy-only/);
  });
});
