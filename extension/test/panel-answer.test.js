// @vitest-environment jsdom
// Draft answer: a free-text question the bank cannot answer gets a Draft answer button. The first click only asks; the second starts a
// Claude run through the manager; the panel polls it, shows the draft in an editable box, and Copy and Put in field stay off until the
// text passes the manager's check. Nothing is typed into the page except by Put in field, on that click, into that one field.
import { describe, expect, it, vi } from "vitest";
import { HELD_TEXT, RULE_TEXT } from "../src/answer-flow.js";
import { LINKEDIN_TEXT } from "../src/fill-actions.js";
import { JOBS, click, json, makeEnv, setChecked, setValue } from "./panel-env.js";

const DRAFT = "I would bring the scale and the people focus the role asks for.";
const status = (over = {}) => ({ job: "acme-ceo", n: 1, state: "running", text: null, findings: [], error: null, max_chars: 600, own: false, ...over });
// The manager's rule (jobfinder/answers.py `_shown`): zero-width characters out, whitespace runs collapsed; text that equals Claude's draft that way is Claude's (own false, and the
// answer carries Claude's own text), anything else is the applicant's own (own true, its text as sent). The panel decides none of this: it reads `own` and `text` from the answer.
const ZERO_WIDTH = [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff].map((code) => String.fromCharCode(code)); // written as code points so they are visible in review
const squash = (text) => text.split("").filter((char) => !ZERO_WIDTH.includes(char)).join("").split(/\s+/).filter(Boolean).join(" ");
const BOM = ZERO_WIDTH[4];
const managerCheck = (body) => (squash(body.text) === squash(DRAFT) ? status({ state: "ready", text: DRAFT, own: false }) : status({ state: "ready", text: body.text, own: true }));

function setup(options = {}) {
  const timers = [];
  const live = { start: () => json({ ok: true, answer: status() }, 202), poll: status(), check: () => status({ state: "ready", text: DRAFT }), pollFail: 0, checkFail: 0 };
  const env = makeEnv({
    deps: { scheduleTimeout: (fn, ms) => { const timer = { fn, ms, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; } },
    handlers: {
      "POST /api/ext/answer": (body) => live.start(body),
      "POST /api/ext/answer-status": () => (live.pollFail ? json({ ok: false, error: "The manager refused this request." }, live.pollFail) : json({ ok: true, answer: live.poll })),
      "POST /api/ext/answer-check": (body) => (live.checkFail ? json({ ok: false, error: "The manager refused this request." }, live.checkFail) : json({ ok: true, answer: live.check(body) })),
    },
    ...options,
  });
  const run = async () => { for (const timer of timers.splice(0)) if (!timer.cancelled) await timer.fn(); };
  return { env, live, timers, run };
}
async function scanned(options) {
  const s = setup(options);
  s.env.app = await s.env.mount();
  click(s.env.q("button[data-action=scan]"));
  await vi.waitFor(() => expect(s.env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
  return s;
}
const row = (env, label) => env.qa("[data-role=plan-row]").find((r) => r.dataset.label === label);
const box = (env) => row(env, "Why this role?").querySelector("[data-role=answer-box]");
const startDraft = async (s) => {
  click(row(s.env, "Why this role?").querySelector("[data-action=draft-answer]"));
  click(s.env.q("[data-action=confirm-draft]"));
  await vi.waitFor(() => expect(s.env.callsTo("/api/ext/answer")).toHaveLength(1));
};
const finish = async (s, answer) => {
  s.live.poll = answer;
  await vi.waitFor(() => expect(s.timers.some((t) => !t.cancelled)).toBe(true));
  await s.run();
};
const ready = async (options) => {
  const s = await scanned(options);
  await startDraft(s);
  await finish(s, status({ state: "ready", text: DRAFT }));
  await vi.waitFor(() => expect(box(s.env).querySelector("[name=answer-text]")).not.toBeNull());
  return s;
};
const enabled = (env, action) => !box(env).querySelector(`[data-action=${action}]`).disabled;

describe("who gets a Draft answer button", () => {
  it("a manual textarea does; a field the bank fills, copies or suggests does not", async () => {
    const { env } = await scanned();
    expect(row(env, "Why this role?").querySelector("[data-action=draft-answer]")).not.toBeNull();
    for (const label of ["First name", "Email", "Expected salary", "Hobbies"]) expect(row(env, label).querySelector("[data-action=draft-answer]"), label).toBeNull();
  });

  it("a job whose status cannot start a draft shows none", async () => {
    const jobs = JOBS.map((j) => (j.id === "acme-ceo" ? { ...j, status: "found" } : j));
    const { env } = await scanned({ jobs });
    expect(env.q("[data-action=draft-answer]")).toBeNull();
  });

  it("a long-labelled manual text input does too", async () => {
    const html = '<!doctype html><body><label>Describe a time you led a team through a hard change <input name="long"></label></body>';
    const { env } = await scanned({ html, planSpec: {} });
    expect(env.q("[data-action=draft-answer]")).not.toBeNull();
  });

  it.each([
    ["a pay question", "What are your salary expectations for this role?"],
    ["a social security question", "Please enter your social security number"],
    ["a date of birth question", "Date of birth"],
  ])("%s the plan left manual gets none", async (_name, label) => {
    const html = `<!doctype html><body><label>${label} <textarea name="q"></textarea></label></body>`;
    const { env } = await scanned({ html, planSpec: {} });
    expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0);
    expect(env.q("[data-action=draft-answer]")).toBeNull();
  });

  it("a field whose own maxlength is under 100 gets none (the shortest draft is 100 characters)", async () => {
    const html = '<!doctype html><body><label>Why this role? <textarea name="why" maxlength="50"></textarea></label></body>';
    const { env } = await scanned({ html });
    expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0);
    expect(env.q("[data-action=draft-answer]")).toBeNull();
  });

  it("a LinkedIn page gets none", async () => {
    const jobs = JOBS.map((j) => (j.id === "acme-ceo" ? { ...j, apply_url: "https://www.linkedin.com/jobs/view/1" } : j));
    const { env } = await scanned({ tabUrl: "https://www.linkedin.com/jobs/view/1", jobs });
    expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0);
    expect(env.q("[data-action=draft-answer]")).toBeNull();
  });
});

describe("starting a draft", () => {
  it("the first click only shows the confirmation: nothing is sent", async () => {
    const { env } = await scanned();
    click(row(env, "Why this role?").querySelector("[data-action=draft-answer]"));
    expect(env.q("[data-role=answer-confirm]").textContent).toMatch(/Claude/);
    expect(env.q("[data-role=answer-confirm]").textContent).toMatch(/usage/);
    expect(env.callsTo("/api/ext/answer")).toEqual([]);
  });

  it("Not now closes the confirmation and sends nothing", async () => {
    const { env } = await scanned();
    click(row(env, "Why this role?").querySelector("[data-action=draft-answer]"));
    click(env.q("[data-action=cancel-draft]"));
    expect(env.q("[data-role=answer-confirm]")).toBeNull();
    expect(env.callsTo("/api/ext/answer")).toEqual([]);
  });

  it("the confirmation posts the job, the question, 600 characters and confirm: true", async () => {
    const s = await scanned();
    await startDraft(s);
    expect(s.env.callsTo("/api/ext/answer")[0].body).toEqual({ job: "acme-ceo", question: "Why this role?", max_chars: 600, confirm: true });
  });

  it("the field's own maxlength sets the length, kept between 100 and 2000", async () => {
    const html = '<!doctype html><body><label>Why this role? <textarea name="why" maxlength="250"></textarea></label></body>';
    const s = await scanned({ html });
    await startDraft(s);
    expect(s.env.callsTo("/api/ext/answer")[0].body.max_chars).toBe(250);
  });

  it("while it runs the box says Claude is drafting and the manager is polled for that answer", async () => {
    const s = await scanned();
    await startDraft(s);
    await vi.waitFor(() => expect(box(s.env).textContent).toMatch(/drafting/i));
    await s.run();
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/answer-status")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/answer-status")[0].body).toEqual({ job: "acme-ceo", n: 1 });
  });

  it("a queued run says it is waiting for a slot", async () => {
    const s = await scanned();
    s.live.start = () => json({ ok: true, answer: status({ state: "queued" }) }, 202);
    await startDraft(s);
    await vi.waitFor(() => expect(box(s.env).textContent).toMatch(/waiting/i));
  });

  it("a refusal (429) shows the server's own sentence and starts nothing", async () => {
    const s = await scanned();
    s.live.start = () => json({ ok: false, code: "daily-cap", error: "The daily limit for drafted answers is used up." }, 429);
    await startDraft(s);
    await vi.waitFor(() => expect(box(s.env).textContent).toContain("The daily limit for drafted answers is used up."));
    expect(s.timers.filter((t) => !t.cancelled)).toEqual([]);
  });

  it("a 422 shows the server's sentence too", async () => {
    const s = await scanned();
    s.live.start = () => json({ ok: false, error: "This job has no posting text yet." }, 422);
    await startDraft(s);
    await vi.waitFor(() => expect(box(s.env).textContent).toContain("This job has no posting text yet."));
  });

  it("a double press of Yes sends one request", async () => {
    const s = await scanned();
    click(row(s.env, "Why this role?").querySelector("[data-action=draft-answer]"));
    const yes = s.env.q("[data-action=confirm-draft]");
    click(yes);
    click(yes);
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/answer")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(s.env.callsTo("/api/ext/answer")).toHaveLength(1);
  });
});

describe("the draft", () => {
  it("ready shows the text in an editable box with Copy and Put in field on", async () => {
    const s = await ready();
    expect(box(s.env).querySelector("[name=answer-text]").value).toBe(DRAFT);
    expect(enabled(s.env, "copy-draft")).toBe(true);
    expect(enabled(s.env, "put-answer")).toBe(true);
  });

  it("needs-edits lists each rule's sentence and turns both buttons off", async () => {
    const s = await scanned();
    await startDraft(s);
    await finish(s, status({ state: "needs-edits", text: "He led it. Grew the team to 400.", findings: [{ rule: "pronoun", claims: [] }, { rule: "number-not-in-source", claims: [1] }] }));
    await vi.waitFor(() => expect(box(s.env).querySelector("[name=answer-text]")).not.toBeNull());
    expect(box(s.env).textContent).toContain(RULE_TEXT.pronoun);
    expect(box(s.env).textContent).toContain(RULE_TEXT["number-not-in-source"]);
    expect(enabled(s.env, "copy-draft")).toBe(false);
    expect(enabled(s.env, "put-answer")).toBe(false);
  });

  it("a rule this panel does not know shows its own name", async () => {
    const s = await scanned();
    await startDraft(s);
    await finish(s, status({ state: "needs-edits", text: "x", findings: [{ rule: "new-rule", claims: [] }] }));
    await vi.waitFor(() => expect(box(s.env).textContent).toContain("new-rule"));
  });

  it("typing turns both buttons off until Check again posts the edit and the manager says ready", async () => {
    const s = await ready();
    setValue(box(s.env).querySelector("[name=answer-text]"), `${DRAFT} More.`);
    expect(enabled(s.env, "copy-draft")).toBe(false);
    expect(enabled(s.env, "put-answer")).toBe(false);
    click(box(s.env).querySelector("[data-action=check-answer]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/answer-check")).toHaveLength(1));
    expect(s.env.callsTo("/api/ext/answer-check")[0].body).toEqual({ job: "acme-ceo", n: 1, text: `${DRAFT} More.` });
    await vi.waitFor(() => expect(enabled(s.env, "put-answer")).toBe(true));
    expect(enabled(s.env, "copy-draft")).toBe(true);
  });

  it("an edit that the check still refuses stays off and lists its rules", async () => {
    const s = await ready();
    s.live.check = () => status({ state: "needs-edits", text: "bad", findings: [{ rule: "too-long", claims: [] }] });
    setValue(box(s.env).querySelector("[name=answer-text]"), "bad");
    click(box(s.env).querySelector("[data-action=check-answer]"));
    await vi.waitFor(() => expect(box(s.env).textContent).toContain(RULE_TEXT["too-long"]));
    expect(enabled(s.env, "put-answer")).toBe(false);
  });

  it("held shows the fixed sentence and no text at all", async () => {
    const s = await scanned();
    await startDraft(s);
    await finish(s, status({ state: "held" }));
    await vi.waitFor(() => expect(box(s.env).textContent).toContain(HELD_TEXT));
    expect(HELD_TEXT).toBe("The draft was held because it touched a withheld value.");
    expect(box(s.env).querySelector("[name=answer-text]")).toBeNull();
    expect(s.env.root.textContent).not.toContain("withheld value.The");
  });

  it("failed says why in the panel's words and offers another draft", async () => {
    const s = await scanned();
    await startDraft(s);
    await finish(s, status({ state: "failed", error: "timeout" }));
    await vi.waitFor(() => expect(box(s.env).textContent).toMatch(/took too long/));
    expect(box(s.env).querySelector("[data-action=draft-answer]")).not.toBeNull();
  });

  it("Copy writes the draft to the clipboard", async () => {
    const s = await ready();
    click(box(s.env).querySelector("[data-action=copy-draft]"));
    await vi.waitFor(() => expect(s.env.written).toEqual([DRAFT]));
  });
});

describe("a draft is kept for its job", () => {
  const other = { id: 21, windowId: 3, url: "https://careers.nowhere.example.test/apply", title: "Other", active: false };

  it("survives a visit to a tab that matches no job and back: the run is paid for and capped, and it keeps being polled", async () => {
    const s = await scanned({ extraTabs: [other] });
    await startDraft(s);
    s.env.activate(other);
    await vi.waitFor(() => expect(s.env.q("[data-role=picker]")).not.toBeNull());
    s.env.activate(s.env.tab);
    await vi.waitFor(() => expect(s.env.q("[data-role=job-header]")).not.toBeNull());
    await finish(s, status({ state: "ready", text: DRAFT }));
    click(s.env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(s.env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(box(s.env).querySelector("[name=answer-text]")).not.toBeNull());
    expect(box(s.env).querySelector("[name=answer-text]").value).toBe(DRAFT);
    expect(s.env.callsTo("/api/ext/answer")).toHaveLength(1);
  });

  it("is dropped when the tab moves to another job", async () => {
    const jobs = [...JOBS];
    const nextTab = { id: 22, windowId: 3, url: "https://careers.initech.example.test/apply/9", title: "Initech", active: false };
    const s = await scanned({ extraTabs: [nextTab], jobs });
    await startDraft(s);
    await vi.waitFor(() => expect(s.env.app.state.answers.size).toBe(1));
    s.env.activate(nextTab);
    await vi.waitFor(() => expect(s.env.q("[data-role=job-header]").textContent).toContain("Initech"));
    expect(s.env.app.state.answers.size).toBe(0);
  });
});

describe("Put in field", () => {
  it("writes the text into that textarea and into no other field", async () => {
    const s = await ready();
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    for (const name of ["first", "email", "salary", "hobbies"]) expect(s.env.pageValue(name), name).toBe("");
  });

  it("never clicks, presses a key or ticks a box on the page", async () => {
    const s = await ready();
    const clicks = vi.fn();
    s.env.page.window.document.addEventListener("click", clicks, true);
    s.env.page.window.document.addEventListener("keydown", clicks, true);
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    expect(clicks).not.toHaveBeenCalled();
  });

  it("a field that left the page says rescan and writes nothing", async () => {
    const s = await ready();
    s.env.page.window.document.querySelector("[name=why]").closest("label").remove();
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(box(s.env).textContent).toContain("the page changed since the scan: rescan"));
  });

  it("a LinkedIn page refuses it with the LinkedIn sentence (a draft is never offered there, so the action is called with a seeded one)", async () => {
    const jobs = JOBS.map((j) => (j.id === "acme-ceo" ? { ...j, apply_url: "https://www.linkedin.com/jobs/view/1" } : j));
    const s = await scanned({ tabUrl: "https://www.linkedin.com/jobs/view/1", jobs });
    s.env.app.state.answers.set("why", { n: 1, status: { state: "ready", text: DRAFT }, text: DRAFT, dirty: false, confirm: false, busy: false, error: "", note: "" });
    await s.env.app.actions.putAnswer("why");
    expect(s.env.app.state.answers.get("why").error).toBe(LINKEDIN_TEXT);
    expect(s.env.pageValue("why")).toBe("");
  });
});

describe("a poll that keeps failing", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
  const round = async (s) => { await s.run(); await settle(); }; // timer.fn starts the poll without waiting for it: let it land

  it.each([401, 403, 409, 422, 500])("stops after a few tries on a %i, shows the error and lets the applicant draft again", async (code) => {
    const s = await scanned();
    await startDraft(s);
    s.live.pollFail = code;
    for (let i = 0; i < 10; i += 1) await round(s);
    const polls = s.env.callsTo("/api/ext/answer-status").length;
    expect(polls).toBeGreaterThan(0);
    expect(polls).toBeLessThanOrEqual(5);
    expect(s.timers.filter((t) => !t.cancelled)).toEqual([]); // nothing is scheduled any more
    await vi.waitFor(() => expect(box(s.env).textContent).toContain("The manager refused this request."));
    expect(box(s.env).querySelector("[data-action=draft-answer]")).not.toBeNull();
  });

  it("a failure that clears before the limit does not stop the polling", async () => {
    const s = await scanned();
    await startDraft(s);
    s.live.pollFail = 500;
    await round(s);
    await round(s);
    s.live.pollFail = 0;
    await round(s); // a good answer: the count of failures starts over
    s.live.pollFail = 500;
    await round(s);
    await round(s);
    s.live.pollFail = 0;
    s.live.poll = status({ state: "ready", text: DRAFT });
    await round(s);
    await vi.waitFor(() => expect(box(s.env).querySelector("[name=answer-text]")).not.toBeNull());
  });
});

describe("the one-tap record after a draft was put in following Fill and attach", () => {
  it("includes the drafted answer as a generated, guarded row (the snapshot is taken again after Put in field)", async () => {
    const s = setup();
    s.env.app = await s.env.mount();
    click(s.env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(s.env.q("[data-role=attach-done]")).not.toBeNull());
    await vi.waitFor(() => expect(s.env.q("button[data-action=fill-attach]").disabled).toBe(false));
    expect(s.env.session.data.recordSnapshots[11].rows.some((r) => r.label === "Why this role?")).toBe(false); // empty when the snapshot was taken
    await startDraft(s);
    await finish(s, status({ state: "ready", text: DRAFT }));
    await vi.waitFor(() => expect(box(s.env).querySelector("[name=answer-text]")).not.toBeNull());
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    await vi.waitFor(() => expect(s.env.session.data.recordSnapshots[11].rows.find((r) => r.label === "Why this role?")).toMatchObject({ value: DRAFT, source: "generated" }));
    expect(s.env.session.data.submitWatch[11]).toBeTruthy(); // the watch the Fill and attach started goes on
    const url = "https://boards.greenhouse.io/acme/jobs/101/confirmation?token=abc123";
    s.env.navigate(url);
    s.env.chrome.tabs.onUpdated.emit(11, { url }, s.env.tab);
    await s.env.tick();
    await vi.waitFor(() => expect(s.env.q("[data-role=watch-section]")).not.toBeNull());
    click(s.env.q("button[data-action=record-watch]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/record")).toHaveLength(1));
    const rows = Object.fromEntries(s.env.callsTo("/api/ext/record")[0].body.fields.map((r) => [r.label, r]));
    expect(rows["Why this role?"]).toMatchObject({ value: DRAFT, source: "generated", guarded: true });
    expect(rows["First name"]).toMatchObject({ source: "bank", value: "Jordan" }); // the earlier rows are still there
  });
});

describe("the kept snapshot of a multi-step form after Put in field", () => {
  it("keeps the rows of earlier steps and replaces or adds only the rows of the fields read now", async () => {
    const s = setup();
    s.env.app = await s.env.mount();
    click(s.env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(s.env.q("[data-role=attach-done]")).not.toBeNull());
    await vi.waitFor(() => expect(s.env.q("button[data-action=fill-attach]").disabled).toBe(false));
    const earlier = { label: "Step one question", type: "text", value: "Yes, in Detroit", source: "user", read_back: true };
    s.env.session.data.recordSnapshots[11].rows.push(earlier); // a field of step 1 that this page no longer holds
    const firstNameBefore = s.env.session.data.recordSnapshots[11].rows.find((r) => r.label === "First name");
    expect(firstNameBefore).toBeTruthy();
    await startDraft(s);
    await finish(s, status({ state: "ready", text: DRAFT }));
    await vi.waitFor(() => expect(box(s.env).querySelector("[name=answer-text]")).not.toBeNull());
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.session.data.recordSnapshots[11].rows.find((r) => r.label === "Why this role?")).toMatchObject({ value: DRAFT, source: "generated" }));
    const rows = s.env.session.data.recordSnapshots[11].rows;
    expect(rows.find((r) => r.label === "Step one question")).toMatchObject(earlier);
    expect(rows.filter((r) => r.label === "First name")).toHaveLength(1); // read again, not doubled
    expect(rows.filter((r) => r.label === "Why this role?")).toHaveLength(1);
  });
});

describe("the kept snapshot when a label repeats on the current page", () => {
  const afterFillAttach = async () => {
    const s = setup();
    s.env.app = await s.env.mount();
    click(s.env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(s.env.q("[data-role=attach-done]")).not.toBeNull());
    await vi.waitFor(() => expect(s.env.q("button[data-action=fill-attach]").disabled).toBe(false));
    const rows = s.env.session.data.recordSnapshots[11].rows;
    rows.splice(0, rows.length, ...rows.filter((r) => r.label !== "Hobbies"));
    return s;
  };
  const putDraft = async (s) => {
    await startDraft(s);
    await finish(s, status({ state: "ready", text: DRAFT }));
    await vi.waitFor(() => expect(box(s.env).querySelector("[name=answer-text]")).not.toBeNull());
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.session.data.recordSnapshots[11].rows.find((r) => r.label === "Why this role?")).toMatchObject({ value: DRAFT }));
    return s.env.session.data.recordSnapshots[11].rows;
  };
  const earlier = { label: "Hobbies", type: "text", value: "Chess, from step one", source: "user", read_back: true };

  it("an earlier step's row stays when the same label on this page holds nothing", async () => {
    const s = await afterFillAttach();
    s.env.session.data.recordSnapshots[11].rows.push(earlier);
    const rows = await putDraft(s);
    expect(rows.filter((r) => r.label === "Hobbies")).toEqual([earlier]);
  });

  it("an earlier step's row is replaced when the same label on this page holds a value", async () => {
    const s = await afterFillAttach();
    s.env.session.data.recordSnapshots[11].rows.push(earlier);
    s.env.typeInPage("hobbies", "Rowing");
    const rows = await putDraft(s);
    expect(rows.filter((r) => r.label === "Hobbies")).toHaveLength(1);
    expect(rows.find((r) => r.label === "Hobbies").value).toBe("Rowing");
  });
});

describe("what the record says about a drafted answer", () => {
  const markApplied = async (s) => {
    await vi.waitFor(() => expect(box(s.env).textContent).toContain("Put in the field.")); // the put is over (it holds submits a moment after writing)
    setChecked(s.env.q("input[name=confirm]"), true);
    click(s.env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(s.env.callsTo("/api/ext/record")).toHaveLength(1));
    return Object.fromEntries(s.env.callsTo("/api/ext/record")[0].body.fields.map((r) => [r.label, r]));
  };

  it("a draft put in and left alone is a generated, guarded row", async () => {
    const s = await ready();
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: DRAFT, source: "generated", guarded: true, read_back: true });
  });

  it("a draft put in and left alone is still generated and guarded after a visit to another tab and back", async () => {
    const other = { id: 21, windowId: 3, url: "https://careers.nowhere.example.test/apply", title: "Other", active: false };
    const s = await ready({ extraTabs: [other] });
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    s.env.activate(other);
    await vi.waitFor(() => expect(s.env.q("[data-role=picker]")).not.toBeNull());
    s.env.activate(s.env.tab);
    await vi.waitFor(() => expect(s.env.q("[data-role=job-header]")).not.toBeNull());
    click(s.env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(s.env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: DRAFT, source: "generated", guarded: true, read_back: true });
  });

  const EDITED = `${DRAFT} I also led a team of nine.`;
  const editAndCheck = async (s, text) => {
    s.live.check = managerCheck;
    setValue(box(s.env).querySelector("[name=answer-text]"), text);
    click(box(s.env).querySelector("[data-action=check-answer]"));
    await vi.waitFor(() => expect(enabled(s.env, "put-answer")).toBe(true));
  };

  it("a draft the applicant edited in the panel, checked and put in, is a user row, not generated or guarded", async () => {
    const s = await ready();
    await editAndCheck(s, EDITED);
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(EDITED));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: EDITED, source: "user", read_back: true });
    expect(rows["Why this role?"].guarded).toBeUndefined();
  });

  it("the draft put in first and then edited, checked and put in again, is a user row", async () => {
    const s = await ready();
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    await vi.waitFor(() => expect(box(s.env).textContent).toContain("Put in the field."));
    await editAndCheck(s, EDITED);
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(EDITED));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: EDITED, source: "user" });
    expect(rows["Why this role?"].guarded).toBeUndefined();
  });

  it("an edit sent to the manager's check and then typed back to the draft is generated and guarded again (the manager judges that text by every rule)", async () => {
    const s = await ready();
    await editAndCheck(s, EDITED);
    await editAndCheck(s, DRAFT);
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: DRAFT, source: "generated", guarded: true });
  });

  it("a change of whitespace only inside the draft is still the run's text: the manager answers with Claude's text, which is put in as generated and guarded", async () => {
    const s = await ready();
    await editAndCheck(s, DRAFT.replace("scale and", "scale  and"));
    expect(box(s.env).querySelector("[name=answer-text]").value).toBe(DRAFT);
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: DRAFT, source: "generated", guarded: true });
  });

  it("an invisible character next to a space is no change either (the manager's rule, not the browser's): generated and guarded", async () => {
    const s = await ready();
    await editAndCheck(s, DRAFT.replace("the scale", `the ${BOM}scale`));
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: DRAFT, source: "generated", guarded: true });
  });

  it("an invisible character inside a word is the applicant's own change: a user row with the text as typed", async () => {
    const s = await ready();
    const typed = DRAFT.replace("the scale", `the${BOM}scale`);
    await editAndCheck(s, typed);
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(typed));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: typed, source: "user" });
    expect(rows["Why this role?"].guarded).toBeUndefined();
  });

  it("the panel records provenance from the manager's own flag alone, never from comparing texts", async () => {
    const s = await ready();
    s.live.check = () => status({ state: "ready", text: DRAFT, own: true }); // the manager says this text is the applicant's: even equal to the first draft it is a user row
    setValue(box(s.env).querySelector("[name=answer-text]"), `${DRAFT} More.`);
    click(box(s.env).querySelector("[data-action=check-answer]"));
    await vi.waitFor(() => expect(enabled(s.env, "put-answer")).toBe(true));
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: DRAFT, source: "user" });
    expect(rows["Why this role?"].guarded).toBeUndefined();
  });

  it("generated only when the text put in is exactly the manager's last answer: anything else is a user row", async () => {
    const s = await ready();
    const [entry] = [...s.env.app.state.answers.values()];
    Object.assign(entry, { text: "Different words, put in by a stale box.", dirty: false }); // not reachable from the box (typing makes it dirty); the action itself still refuses to call it generated
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe("Different words, put in by a stale box."));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ source: "user" });
    expect(rows["Why this role?"].guarded).toBeUndefined();
  });

  it("a check that failed does not make a later put of the unchanged draft a user row", async () => {
    const s = await ready();
    s.live.checkFail = 502;
    setValue(box(s.env).querySelector("[name=answer-text]"), EDITED);
    click(box(s.env).querySelector("[data-action=check-answer]"));
    await vi.waitFor(() => expect(box(s.env).textContent).toContain("The manager refused this request."));
    setValue(box(s.env).querySelector("[name=answer-text]"), DRAFT); // typed back: the draft the manager checked
    await vi.waitFor(() => expect(enabled(s.env, "put-answer")).toBe(true));
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ value: DRAFT, source: "generated", guarded: true });
  });

  it("the same draft after the applicant changed it is a user row", async () => {
    const s = await ready();
    click(box(s.env).querySelector("[data-action=put-answer]"));
    await vi.waitFor(() => expect(s.env.pageValue("why")).toBe(DRAFT));
    s.env.typeInPage("why", `${DRAFT} And more.`);
    const rows = await markApplied(s);
    expect(rows["Why this role?"]).toMatchObject({ source: "user" });
    expect(rows["Why this role?"].guarded).toBeUndefined();
  });
});
