// @vitest-environment jsdom
// The Apply run in the panel: start, follow, answer, hand over and stop (docs/local/apply-run.md).
import { describe, expect, it, vi } from "vitest";
import { FORM_URL, LEGAL, RUN_FORM, RUN_TAB, SALARY, makeRunEnv, settle, startedEnv } from "./apply-run-env.js";
import { json, setValue } from "./panel-env.js";
import { setHold } from "../src/hold-control.js";

const WHY = "Why do you want to work on this team?";
const NOTICE = "Notice period";
const page = (body) => `<!doctype html><body><form>${body}</form></body>`;
const log = (env) => env.manager.log;
const says = (env) => env.section().textContent.replace(/\s+/g, " ");
const one = (env, role) => env.section().querySelector(`[data-role=${role}]`);

describe("starting", () => {
  it("Apply asks once for site access, puts the hold on, then starts", async () => {
    const order = [];
    const env = await makeRunEnv({ handlers: {} });
    const register = env.chrome.scripting.registerContentScripts;
    env.chrome.scripting.registerContentScripts = async (list) => { order.push("hold"); return register(list); };
    env.chrome.permissions.request.mockImplementation(async () => { order.push("access"); env.granted.add("https://boards.greenhouse.io/*"); return true; });
    env.manager.log.push = (...all) => { order.push(...all); return Array.prototype.push.apply(env.manager.log, all); };
    await env.mount();
    await env.go("apply-run");
    expect(order).toEqual(["access", "hold", "start"]);
    expect(env.chrome.permissions.request).toHaveBeenCalledExactlyOnceWith({ origins: ["https://boards.greenhouse.io/*"] });
    expect(says(env)).toContain("Claude is opening the form");
  });
  it("a refused access starts nothing and says what to do", async () => {
    const env = await makeRunEnv({ grantOnRequest: false });
    await env.mount();
    await env.go("apply-run");
    expect(log(env)).toEqual([]);
    expect(env.registered.size).toBe(0);
    expect(one(env, "apply-error").textContent).toContain("boards.greenhouse.io");
  });
  it("the posting's embedded form is asked for in the same press, when its host is a known one", async () => {
    const env = await makeRunEnv();
    await env.mount();
    env.chrome.scripting.executeScript.mockImplementationOnce(async () => [{ frameId: 0, result: [{ origin: "https://app.comeet.co", host: "app.comeet.co" }, { origin: "https://ads.example.test", host: "ads.example.test" }] }]);
    await env.go("apply-run");
    expect(env.chrome.permissions.request).toHaveBeenCalledExactlyOnceWith({ origins: ["https://boards.greenhouse.io/*", "https://app.comeet.co/*"] });
  });
  it("a refusal of the manager takes the hold off and shows its sentence", async () => {
    const env = await makeRunEnv({ startRefusal: ["link-not-live", "The case-study link of this job is not live yet."] });
    await env.mount();
    await env.go("apply-run");
    expect(says(env)).toContain("The case-study link of this job is not live yet.");
    expect(env.registered.size).toBe(0);
    expect(env.beats).toHaveLength(0);
  });
  it("known contacts at the company are shown first, with Continue or Stop", async () => {
    const env = await makeRunEnv({ contacts: ["Dana Reyes", "Sam Ito"] });
    await env.mount();
    await env.go("apply-run");
    expect(says(env)).toContain("Dana Reyes, Sam Ito");
    expect(log(env)).toEqual([]);
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    await env.go("apply-cancel");
    expect(says(env)).not.toContain("Dana Reyes");
    await env.go("apply-run");
    await env.go("apply-start");
    expect(log(env)).toEqual(["start"]);
  });
  it("is offered only for a job whose documents are approved", async () => {
    const env = await makeRunEnv({ jobs: [{ id: "acme-ceo", company: "Acme", title: "CEO", status: "pursue", apply_url: FORM_URL, ats: "greenhouse", urls: [], materials: [], record_missing: [], record_missing_no_cover: [] }] });
    await env.mount();
    expect(env.button("apply-run")).toBe(null);
  });
});

describe("following", () => {
  it("the first page is sorted, its held questions protected, and only then may Claude work", async () => {
    const env = await startedEnv();
    expect(log(env)).toEqual(["start", "scan 1", `working tab ${RUN_TAB} hold scan-1`]);
    expect(env.manager.scans[0]).toMatchObject({ url: FORM_URL, page: 1, slots: [{ label: "Resume", has_file: false }] });
    expect(env.hold()).toMatchObject({ mode: "on", scan: "scan-1", unsorted: 0 });
    await env.beat();
    expect(log(env).at(-1)).toBe("hold scan-1");
  });
  it("the log lists what the page shows as filled, and never an answer's text", async () => {
    const env = await startedEnv();
    expect(says(env)).toContain("Opened the form: 5 questions");
    expect(env.qa("[data-role=apply-row][data-done=true]")).toHaveLength(0);
    env.field("first").value = "Jordan";
    await env.beat();
    const done = env.qa("[data-role=apply-row][data-done=true]").map((row) => row.textContent);
    expect(done).toHaveLength(1);
    expect(done[0]).toContain("First name");
    expect(done[0]).toContain("saved answer");
    expect(says(env)).not.toContain("Jordan ");
    expect(JSON.stringify(env.app.state.applyRun, (_key, value) => (value instanceof Map ? [...value] : value))).not.toContain("Jordan\"");
  });
  it("says so when a saved answer's field holds something else", async () => {
    const env = await startedEnv();
    env.field("first").value = "Somebody";
    await env.beat();
    expect(says(env)).toContain("First name" + "not your saved answer: check it");
    env.field("first").value = " jordan";
    await env.beat();
    expect(says(env)).toContain("First name" + "saved answer");
    expect(says(env)).not.toContain("check it");
  });
  it("a field that appeared after an answer is sorted before Claude goes on", async () => {
    const env = await startedEnv();
    env.doc().querySelector("form").insertAdjacentHTML("afterbegin", "<label>Which visa? <input name=\"visa\"></label>");
    log(env).length = 0;
    await new Promise((done) => setTimeout(done, 260)); // hold.js looks at the form at most every quarter second
    await env.beat();
    expect(log(env)).toEqual(["hold null", "scan 1", "hold scan-2"]);
    expect(env.sleeps).toContain(5000);
    expect(env.hold()).toMatchObject({ scan: "scan-2", unsorted: 0 });
  });
  it("a changed protected field is named in red", async () => {
    const env = await startedEnv();
    env.field("salary").value = "1";
    await env.beat();
    expect(one(env, "apply-changed").className).toContain("error");
    expect(one(env, "apply-changed").textContent).toContain("Desired salary");
  });
  it("an embedded frame without access shows Allow <host>, and the press puts the hold there too", async () => {
    const env = await makeRunEnv({
      html: '<!doctype html><body><iframe src="https://forms.vendor.example.test/a"></iframe></body>',
      frames: [{ frameId: 7, url: "https://forms.vendor.example.test/a", html: RUN_FORM }],
    });
    await env.mount();
    await env.go("apply-run");
    await env.openTab();
    env.manager.run.state = "working";
    await env.beat();
    expect(log(env).join()).not.toContain("working");
    expect(env.button("apply-allow").textContent).toBe("Allow forms.vendor.example.test");
    await env.go("apply-allow");
    await env.injectHold(7); // the fake page has no runtime of its own until now
    await env.beat();
    expect([...env.registered.values()][0].matches).toEqual(["https://boards.greenhouse.io/*", "https://forms.vendor.example.test/*"]);
    expect(env.manager.scans[0].fields.map((field) => field.label)).toContain("First name");
    expect(log(env).at(-1)).toContain("hold scan-1");
  });
  it("a next page whose form is in a frame nobody allowed yet is not taken for the end", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    const url = "https://forms.vendor.example.test/a";
    await env.load(`<!doctype html><body><iframe src="${url}"></iframe></body>`);
    env.sizeFrames();
    env.addFrame(7, url, page('<label>University <input name="uni"></label>'));
    await env.beat(5);
    expect(log(env).join()).not.toContain("cancel");
    expect(env.hold().mode).toBe("person");
    await env.go("apply-allow");
    await env.injectHold(7);
    await env.beat(2);
    expect(log(env).slice(-2)).toEqual(["scan 2", "working hold scan-2"]);
    expect(env.button("apply-allow")).toBe(null);
  });
  it("closing and opening the panel shows the same question", async () => {
    const env = await startedEnv();
    env.manager.askAbout(1, NOTICE);
    await env.beat();
    expect(says(env)).toContain(NOTICE);
    env.app.stop();
    expect(env.beats).toHaveLength(0);
    env.app = await env.mount();
    await settle();
    expect(says(env)).toContain("About: Notice period");
    expect(env.beats).toHaveLength(1);
    expect(env.manager.run.form.pending.k).toBe(1);
  });
  it("a tab that left the form's site is reported as not held, and waited for", async () => {
    const env = await startedEnv();
    env.runTab.url = "https://elsewhere.example.test/";
    await env.beat();
    expect(log(env).slice(-2)).toEqual(["hold null", "paused"]);
    expect(says(env)).toContain("The tab shows another site");
  });
  it("follows the run's tab whichever tab is in front", async () => {
    const env = await startedEnv();
    env.activate({ id: 77, windowId: 3, url: "https://news.example.test/", title: "News", active: true });
    await settle();
    await env.beat();
    expect(says(env)).toContain("Acme");
    expect(log(env).at(-1)).toBe("hold scan-1");
  });
});

describe("questions", () => {
  it("show as choices or a text box, and all of one file go together", async () => {
    const env = await startedEnv();
    env.manager.askAbout(1, NOTICE, WHY);
    await env.beat();
    expect(says(env)).toContain("2 questions for you");
    const radios = [...env.section().querySelectorAll("input[type=radio]")];
    expect(radios.map((radio) => radio.value)).toEqual(["Two weeks", "A month"]);
    expect(env.button("apply-use").disabled).toBe(true);
    radios[0].checked = true;
    radios[0].dispatchEvent(new window.Event("change", { bubbles: true }));
    await env.go("apply-use");
    expect(log(env)).not.toContain("answer");
    setValue(env.section().querySelector("textarea"), "Because of the team.");
    await env.go("apply-use");
    const [{ k, answers }] = env.manager.answered;
    expect(k).toBe(1);
    expect(answers.map(({ id: _id, ...rest }) => rest)).toEqual([{ option: "Two weeks" }, { text: "Because of the team." }]);
  });
  it("an option with an amount in it is shown and sent as the page has it", async () => {
    const env = await startedEnv({ html: page("<label>Largest budget <select name=budget><option value=''>Select...</option><option>Under $5,000,000</option><option>$5,000,000 or more</option></select></label>") });
    env.manager.askAbout(1, "Largest budget");
    env.manager.run.form.pending.questions[0].options = ["Under [amount]", "[amount] or more"];
    await env.beat();
    const radios = [...env.section().querySelectorAll("input[type=radio]")];
    expect(radios.map((radio) => radio.value)).toEqual(["Under $5,000,000", "$5,000,000 or more"]);
    radios[1].checked = true;
    radios[1].dispatchEvent(new window.Event("change", { bubbles: true }));
    await env.go("apply-use");
    expect(env.manager.answered[0].answers[0].option).toBe("$5,000,000 or more");
  });
  it("Use and remember also saves the answer, and a refusal to save still uses it", async () => {
    const env = await startedEnv({ handlers: { "POST /api/ext/bank-add": () => json({ error: "An entry with this question exists." }, 409) } });
    env.manager.askAbout(1, NOTICE);
    await env.beat();
    const radio = env.section().querySelector("input[type=radio]");
    radio.checked = true;
    radio.dispatchEvent(new window.Event("change", { bubbles: true }));
    await env.go("apply-remember");
    expect(env.callsTo("/api/ext/bank-add")[0].body).toMatchObject({ label: NOTICE, value: "Two weeks" });
    expect(env.manager.answered).toHaveLength(1);
    expect(says(env)).toContain("An entry with this question exists.");
  });
  it("Skip leaves a question empty", async () => {
    const env = await startedEnv();
    env.manager.askAbout(1, NOTICE);
    await env.beat();
    await env.go("apply-skip");
    expect(env.manager.answered[0].answers[0]).toMatchObject({ skip: true });
  });
  it("a long text question offers Draft answer, and the draft goes in only after Use this", async () => {
    const answer = (state, text) => json({ answer: { n: 4, state, text, own: false, findings: [] } });
    const env = await startedEnv({ handlers: { "POST /api/ext/answer": () => answer("ready", "I have led such teams.") }, deps: { scheduleTimeout: () => () => undefined } });
    env.manager.askAbout(1, WHY);
    await env.beat();
    await env.go("draft-answer");
    await env.go("confirm-draft");
    expect(env.callsTo("/api/ext/answer")[0].body).toMatchObject({ job: "acme-ceo", question: WHY });
    expect(env.section().querySelector("textarea").value).toBe("I have led such teams.");
    expect(env.manager.answered).toHaveLength(0);
    await env.go("apply-use-draft");
    expect(env.manager.answered[0].answers[0]).toMatchObject({ text: "I have led such teams." });
    expect(env.field("why").value).toBe("");
  });
  it("a note offers Go on and Stop, and Stop ends the run", async () => {
    const env = await startedEnv();
    env.manager.ask(1, [{ id: "note-1", kind: "go-on", text: "The posting says it is for Austin only.", options: ["Go on", "Stop"] }]);
    await env.beat();
    expect(says(env)).toContain("Austin only");
    await env.go("apply-option", "Stop");
    expect(log(env).at(-1)).toBe("cancel stopped");
  });
  it("text being typed stays while the log moves on", async () => {
    const env = await startedEnv();
    env.manager.askAbout(1, WHY);
    await env.beat();
    const box = env.section().querySelector("textarea");
    box.focus();
    setValue(box, "Half a sen");
    env.field("first").value = "Jordan";
    await env.beat();
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("Half a sen");
  });
});

describe("legal answers", () => {
  it("shows the page's full text and the saved answer, and selects only after Confirm", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    expect(one(env, "apply-legal").textContent).toContain(LEGAL);
    expect(one(env, "apply-legal").textContent).toContain("Your saved answer: Yes");
    expect(env.doc().querySelector("[name=legal]:checked")).toBe(null);
    await env.go("apply-confirm");
    await settle(150);
    expect(env.doc().querySelector("[name=legal]:checked").value).toBe("y");
    expect(env.chrome.tabs.update).toHaveBeenCalledWith(RUN_TAB, { active: true });
    await env.beat();
    expect(one(env, "apply-changed")).toBe(null);
    expect(one(env, "apply-legal").textContent).toContain("Selected");
  });
  it("while Claude is working, Confirm pauses it first", async () => {
    const env = await startedEnv();
    await env.beat();
    log(env).length = 0;
    env.sleeps.length = 0;
    await env.go("apply-confirm");
    await settle(150);
    expect(log(env)).toEqual(["paused", "working hold scan-1"]);
    expect(env.sleeps[0]).toBe(5000);
    expect(env.doc().querySelector("[name=legal]:checked").value).toBe("y");
  });
  it("a page that was opened while the answer was selected is not reported as held", async () => {
    const env = await startedEnv();
    await env.beat();
    log(env).length = 0;
    env.deps.sleep.mockImplementationOnce(async () => { await setHold(env.chrome, "person", "yours"); }); // another window's panel saw the pause
    await env.go("apply-confirm");
    await settle(150);
    expect(log(env)).toEqual(["paused"]);
    await env.beat();
    expect(log(env).some((line) => line.includes("working"))).toBe(false);
    expect(env.button("apply-done")).not.toBe(null);
  });
  it("I'll do it myself leaves it to the applicant", async () => {
    const env = await startedEnv();
    await env.beat();
    await env.go("apply-legal-self");
    expect(env.button("apply-confirm")).toBe(null);
    expect(one(env, "apply-yours").textContent).toContain(LEGAL);
  });
});

describe("a sign-in", () => {
  const LOGIN = page('<label>Email <input name="user"></label><label>Password <input type="password" name="pass"></label><button>Sign in</button>');
  const atLogin = async (html = LOGIN) => {
    const env = await makeRunEnv({ html });
    await env.mount();
    await env.go("apply-run");
    await env.openTab();
    env.manager.run.state = "working";
    await env.beat();
    return env;
  };
  it("gives the page to the applicant at once, and goes on by itself when the form is there", async () => {
    const env = await atLogin();
    expect(log(env)).toEqual(["start", "paused"]);
    expect(env.sleeps).toContain(5000);
    expect(env.hold().mode).toBe("person");
    expect(says(env)).toContain("Sign in on the page");
    expect(says(env)).not.toContain("press I need the page");
    await env.go("apply-show");
    expect(env.chrome.tabs.update).toHaveBeenCalledWith(RUN_TAB, { active: true });
    await env.beat(3);
    expect(env.hold().mode).toBe("person");
    await env.load(RUN_FORM);
    await env.beat(2);
    expect(log(env)).toEqual(["start", "paused", "scan 1", `working tab ${RUN_TAB} hold scan-1`]);
    expect(env.hold()).toMatchObject({ mode: "on", scan: "scan-1" });
    expect(says(env)).not.toContain("Sign in on the page");
  });
  it("stays the applicant's while it asks for a code, and what they sign in with is not kept", async () => {
    const env = await atLogin();
    env.field("user").value = "me@example.com";
    await env.beat();
    await env.load(page('<label>Verification code <input name="code"></label><button>Verify</button>'));
    await env.beat(4);
    expect(env.hold().mode).toBe("person");
    expect(JSON.stringify(env.session)).not.toContain("me@example.com");
  });
  it("I'm done while the sign-in still shows leaves the page with the applicant", async () => {
    const env = await atLogin();
    await env.go("apply-done");
    expect(env.hold().mode).toBe("person");
    expect(says(env)).toContain("Sign in on the page");
    expect(log(env)).toEqual(["start", "paused"]);
  });
  it("a form with a password among its questions is a form", async () => {
    const env = await atLogin(RUN_FORM.replace("<button", '<label>Choose a password <input type="password" name="pass"></label><button'));
    expect(log(env).at(-1)).toBe(`working tab ${RUN_TAB} hold scan-1`);
  });
  it("one that Claude noticed unlocks the page from its own card, and goes on without a second answer", async () => {
    const env = await atLogin(page('<label>Email <input name="user"></label><button>Next</button>'));
    env.manager.ask(1, [{ id: "note-1", kind: "sign-in", text: "This page wants you to sign in.", options: ["Go on", "Stop"] }]);
    await env.beat();
    expect(env.button("apply-option", "Go on")).toBe(null);
    await env.go("apply-sign-in");
    expect(env.hold().mode).toBe("person");
    await env.load(LOGIN);
    await env.beat(3);
    expect(env.hold().mode).toBe("person");
    await env.load(RUN_FORM);
    await env.beat(2);
    expect(env.hold().mode).toBe("on");
  });
  it("I'm done answers Claude's sign-in question when the page is the same", async () => {
    const env = await atLogin(page('<label>Email <input name="user"></label><button>Next</button>'));
    env.manager.ask(1, [{ id: "note-1", kind: "sign-in", text: "This page wants you to sign in.", options: ["Go on", "Stop"] }]);
    await env.beat();
    await env.go("apply-sign-in");
    await env.go("apply-done");
    expect(env.manager.answered[0].answers).toEqual([{ id: "note-1", option: "Go on" }]);
  });
});

describe("the applicant's turn on the page", () => {
  it("pauses, waits 5 seconds, then opens the hold; holds and scans again before working", async () => {
    const env = await startedEnv();
    log(env).length = 0;
    env.sleeps.length = 0;
    let modeWhenPaused = "";
    env.deps.sleep.mockImplementationOnce(async (ms) => { env.sleeps.push(ms); modeWhenPaused = env.hold().mode; });
    await env.go("apply-page");
    expect(log(env)).toEqual(["paused"]);
    expect(env.sleeps[0]).toBe(5000);
    expect(modeWhenPaused).toBe("on");
    expect(env.hold().mode).toBe("person");
    await env.go("apply-done");
    expect(env.hold()).toMatchObject({ mode: "on", scan: "scan-1" });
    expect(log(env)).toEqual(["paused", "scan 1", "working hold scan-1"]);
  });
  it("a pause that ended while this panel waited does not open the page", async () => {
    const env = await startedEnv();
    env.manager.run.state = "paused"; // the panel of another window selects a legal answer
    env.deps.sleep.mockImplementationOnce(async () => { env.manager.run.state = "working"; });
    await env.beat();
    expect(env.hold().mode).toBe("on");
    env.manager.run.state = "paused";
    await env.beat();
    expect(env.hold().mode).toBe("person");
  });
  it("a pause the manager did not take leaves the page held", async () => {
    const env = await startedEnv({ handlers: {} });
    env.chrome.scripting.executeScript.mockClear();
    env.manager.gone = true;
    await env.go("apply-page");
    expect(env.hold().mode).toBe("on");
    expect(one(env, "apply-error")).not.toBe(null);
  });
  it("the first page without a form (a sign-in, a cookie banner, an Apply button) uses the same button", async () => {
    const env = await makeRunEnv({ html: page("<button type=button>Apply</button>") });
    await env.mount();
    await env.go("apply-run");
    await env.openTab();
    env.manager.run.state = "working";
    await env.beat();
    expect(says(env)).toContain("sign-in");
    expect(log(env)).toEqual(["start"]);
    await env.go("apply-page");
    expect(env.hold().mode).toBe("person");
    env.doc().body.innerHTML = new DOMParser().parseFromString(RUN_FORM, "text/html").body.innerHTML;
    await env.go("apply-done");
    expect(log(env)).toEqual(["start", "paused", "scan 1", `working tab ${RUN_TAB} hold scan-1`]);
  });
  it("a turned page is read by itself, as the next page", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    expect(says(env)).toContain("Check this page, then press Save and Continue");
    await env.go("apply-page");
    await env.beat();
    expect(env.hold().mode).toBe("person");
    await env.load(page('<label>University <input name="uni"></label><label>Degree <input name="degree"></label>'));
    log(env).length = 0;
    await env.beat(2);
    expect(log(env)).toEqual(["scan 2", "working hold scan-2"]);
    expect(env.hold()).toMatchObject({ mode: "on", scan: "scan-2" });
  });
  it("a page with nothing to fill ends the run as finished", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    await env.load(page("<p>Review your application</p><button>Submit application</button>"));
    await env.beat(4);
    expect(log(env).at(-1)).toBe("cancel finished");
  });
});

describe("pay", () => {
  it("a pay field that holds a value keeps the run from going on with that page", async () => {
    const env = await startedEnv();
    await env.go("apply-page");
    env.field("salary").value = SALARY;
    log(env).length = 0;
    await env.go("apply-done");
    expect(log(env)).toEqual([]);
    expect(env.hold().mode).toBe("person");
    expect(says(env)).toContain("Your pay is filled in");
    env.field("salary").value = "";
    await env.go("apply-done");
    expect(log(env)).toEqual(["scan 1", "working hold scan-1"]);
  });
  it("a page that opens with a pay answer in it is taken from Claude before it is read", async () => {
    const env = await makeRunEnv();
    await env.mount();
    await env.go("apply-run");
    await env.openTab();
    env.field("salary").value = SALARY;
    env.manager.run.state = "working";
    await env.beat();
    expect(log(env)).toEqual(["start", "paused"]);
    expect(env.hold().mode).toBe("person");
  });
  it("a figure read while it was being typed does not stop the next page", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    for (const typed of ["2", "27", "270000"]) {
      env.field("salary").value = typed;
      await env.beat();
    }
    await env.load(page('<h2>2 of 3: Your 27 years</h2><label>University <input name="uni"></label>'));
    await env.beat(2);
    expect(log(env).slice(-2)).toEqual(["scan 2", "working hold scan-2"]);
  });
  it("pay typed while Claude was still to go on with that page: the next page goes on without a press", async () => {
    const env = await startedEnv();
    await env.go("apply-page");
    env.field("salary").value = SALARY;
    await env.go("apply-done");
    expect(env.hold().mode).toBe("person");
    await env.load(page('<label>University <input name="uni"></label>'));
    await env.beat(2);
    expect(log(env).slice(-2)).toEqual(["scan 2", "working hold scan-2"]);
    expect(says(env)).not.toContain("Your pay is filled in");
  });
  it("a last page that only shows what was answered, pay included, is the end of Claude's work", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    env.field("salary").value = SALARY;
    await env.beat();
    await env.load(page("<p>Desired salary: 412,500</p><button type=button>Submit application</button>"));
    await env.beat(4);
    expect(log(env).at(-1)).toBe("cancel finished");
  });
  it("a new page that shows the pay figure just typed stays the applicant's, Claude goes on after it, and the figure is in no state, message or log", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    env.field("salary").value = `$${SALARY}`;
    await env.beat();
    await env.load(page('<p>You asked for 412500 USD</p><label>University <input name="uni"></label>'));
    await env.beat(2);
    expect(env.manager.scans).toHaveLength(1);
    expect(log(env).at(-1)).toBe("paused");
    expect(env.hold().mode).toBe("person");
    expect(says(env)).toContain("This page shows your pay");
    await env.load(page('<label>Languages <input name="lang"></label>'));
    await env.beat(2);
    expect(log(env).slice(-2)).toEqual(["scan 2", "working hold scan-2"]);
    const kept = JSON.stringify([env.app.state, env.session.data, env.local.data, env.calls], (_key, value) => (value instanceof Map || value instanceof Set ? [...value] : value));
    expect(kept.replace(/[^\d]/g, " ")).not.toMatch(/412 ?500/);
    expect(env.text()).not.toMatch(/412,?500/);
  });
});

describe("how a run ends", () => {
  it("the hold comes off 5 seconds after ended, and pay and terms are listed as the applicant's", async () => {
    const env = await startedEnv();
    env.manager.end("finished");
    await env.beat();
    expect(env.hold().mode).toBe("on");
    expect(one(env, "apply-yours").textContent).toContain("Desired salary");
    expect(says(env)).toContain("You review and submit");
    await env.beat(); // three seconds after the end was seen: a call Claude had begun may still land
    expect(env.hold().mode).toBe("on");
    await env.beat();
    expect(env.hold().mode).toBe("off");
    expect(env.registered.size).toBe(0);
    expect(env.beats).toHaveLength(0);
    expect(says(env)).toContain("Desired salary");
  });
  it.each([
    ["stopped", "You stopped Claude."], ["hold-lost", "could not be held"], ["limit", "limit"], ["stopped-waiting", "an hour"], ["pay-shown", "pay"],
    ["closed", "closed"], ["tab-closed", "tab was closed"], ["claude-error", "error"],
  ])("%s says what happened and what is left", async (reason, words) => {
    const env = await startedEnv();
    env.manager.end(reason);
    await env.beat(3);
    expect(one(env, "apply-end").textContent).toContain(words);
    expect(one(env, "apply-left")).not.toBe(null);
  });
  it("a wanted permission of the Claude extension names the site", async () => {
    const env = await startedEnv();
    env.manager.end("no-permission");
    await env.beat(3);
    expect(one(env, "apply-end").textContent).toContain("Allow boards.greenhouse.io in the Claude extension, then press Apply again");
  });
  it("Stop is taken at once", async () => {
    const env = await startedEnv();
    await env.go("apply-stop");
    expect(log(env).at(-1)).toBe("cancel stopped");
  });
  it("a closed form tab stops the run", async () => {
    const env = await startedEnv();
    env.tabs.splice(env.tabs.indexOf(env.runTab), 1);
    await env.beat();
    expect(log(env).at(-1)).toBe("cancel tab-closed");
  });
  it("a manager that is gone keeps the hold, and Release comes with a warning", async () => {
    const env = await startedEnv();
    env.manager.gone = true;
    await env.beat();
    expect(env.hold().mode).toBe("on");
    expect(says(env)).toContain("Claude may still be working");
    env.sleeps.length = 0;
    await env.go("apply-release");
    expect(env.sleeps).toContain(12000); // Claude may begin a call on the last report for seven seconds, and it takes up to five
    expect(env.hold().mode).toBe("off");
    expect(env.beats).toHaveLength(0);
  });
  it("a manager that was restarted has lost the run: the page is released", async () => {
    const env = await startedEnv();
    env.manager.run = null;
    await env.beat();
    expect(one(env, "apply-end").textContent).toContain("The run was lost.");
    expect(env.hold().mode).toBe("off");
  });
  it("a second Apply after a partial run is a choice: finish by hand, or start again", async () => {
    const env = await startedEnv();
    env.manager.end("limit");
    await env.beat(3);
    await env.go("apply-run");
    expect(log(env).filter((entry) => entry === "start")).toHaveLength(1);
    await env.go("apply-by-hand");
    expect(env.chrome.tabs.update).toHaveBeenLastCalledWith(RUN_TAB, { active: true });
    await env.go("apply-run");
    await env.go("apply-start");
    expect(log(env).filter((entry) => entry === "start")).toHaveLength(2);
  });
});

describe("the panel's own Fill buttons", () => {
  it("are off on the run's tab; another tab is as before", async () => {
    const env = await startedEnv();
    env.activate(env.runTab);
    await settle();
    for (const action of ["fill-attach", "scan", "plan-form"]) expect(env.q(`[data-action=${action}]`)?.disabled ?? true, action).toBe(true);
    const scripts = env.scripts.length;
    await env.app.actions.fillAndAttach();
    await env.app.actions.scan();
    await env.app.actions.askPlan();
    expect(env.scripts.length).toBe(scripts);
    env.activate(env.other);
    await settle();
    expect(env.q("[data-action=fill-attach]").disabled).toBe(false);
  });
  it("come back when the run is over", async () => {
    const env = await startedEnv();
    env.manager.end("limit");
    await env.beat(3);
    env.activate(env.runTab);
    await settle();
    expect(env.q("[data-action=fill-attach]").disabled).toBe(false);
  });
});

describe("the beat", () => {
  it("comes from a worker, which is ended with the run", async () => {
    const made = [];
    vi.stubGlobal("Worker", class { constructor(url) { this.url = url; this.sent = []; made.push(this); } postMessage(ms) { this.sent.push(ms); } terminate() { this.ended = true; } });
    try {
      const env = await makeRunEnv({ deps: { startBeat: undefined } });
      await env.mount();
      await env.go("apply-run");
      expect(made).toHaveLength(1);
      expect(made[0]).toMatchObject({ url: "chrome-extension://test/src/beat-worker.js", sent: [3000] });
      await env.openTab();
      env.manager.run.state = "working";
      made[0].onmessage({ data: 0 });
      await settle();
      expect(env.manager.log).toContain("scan 1");
      await env.go("apply-stop");
      made[0].onmessage({ data: 0 });
      await settle();
      env.clock.now += 6000;
      await settle();
      made[0].onmessage({ data: 0 });
      await settle();
      expect(made[0].ended).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
