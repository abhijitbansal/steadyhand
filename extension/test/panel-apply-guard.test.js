// @vitest-environment jsdom
// An Apply run and what Claude must never get: pay typed on a page, and what the applicant signs in with.
// "Goes on" means: the page was handed to the manager and reported as held for Claude.
import { describe, expect, it } from "vitest";
import { getRecordSnapshot } from "../src/bindings.js";
import { answerMark } from "../src/apply-run-flow.js";
import { lookAt } from "../src/apply-run-page.js";
import { FORM_URL, KINDS, RUN_FORM, RUN_TAB, makeRunEnv, startedEnv } from "./apply-run-env.js";

const PAY = "412,500";
const page = (inner) => `<!doctype html><body><form>${inner}</form></body>`;
const UNI = '<label>University <input name="uni"></label>';
const LOGIN = page('<label>Email <input name="user"></label><label>Password <input type="password" name="pass"></label><button>Sign in</button>');
const log = (env) => env.manager.log;
const says = (env) => env.section().textContent.replace(/\s+/g, " ");
const kept = async (env) => (await getRecordSnapshot(env.chrome.storage.session, RUN_TAB))?.rows ?? [];
const goesOn = (env) => env.manager.scans.length > 1 && log(env).at(-1).includes(`hold scan-`) && env.hold().mode === "on";

/** The applicant has the page Claude waits to have turned, and types their pay. */
async function typed(value = PAY, options = {}) {
  const env = await startedEnv(options);
  env.manager.waitForPage();
  await env.beat();
  await env.go("apply-page");
  env.field("salary").value = value;
  await env.beat();
  return env;
}
async function atLogin(html = LOGIN) {
  const env = await makeRunEnv({ html });
  env.app = await env.mount();
  await env.go("apply-run");
  await env.openTab();
  env.manager.run.state = "working";
  await env.beat();
  return env;
}

describe("a page that shows the pay just typed stays the applicant's", () => {
  it.each([
    ["the figure in a text", PAY, `<p>You asked for 412500 USD</p>${UNI}`],
    ["a three-digit number on the next line", PAY, `<div>Desired salary: 412,500\n300 Main Street</div>${UNI}`],
    ["a three-digit number before it", PAY, `<div>Room 120 412,500</div>${UNI}`],
    ["millions", "1.2 million", `<p>Desired salary: $1.2M</p>${UNI}`],
    ["millions as written elsewhere", "$1,200,000", `<p>1,2 Mio EUR</p>${UNI}`],
    ["a part of a thousand", "412.5k", `<p>412,500</p>${UNI}`],
    ["a box that cannot be changed", PAY, `<label>Your request <input readonly value="412,500"></label>${UNI}`],
    ["a box that is off", PAY, `<label>Your request <input disabled value="412,500"></label>${UNI}`],
    ["thousands without a k", "250", `<p>Desired salary</p><p>250</p>${UNI}`],
  ])("%s", async (_name, value, next) => {
    const env = await typed(value);
    await env.load(page(next));
    await env.beat(3);
    expect(env.manager.scans).toHaveLength(1);
    expect(env.hold().mode).toBe("person");
    expect(says(env)).toContain("This page shows your pay");
  });
  it("also when I'm done had read it a moment before", async () => {
    const env = await startedEnv();
    await env.go("apply-page");
    env.field("salary").value = PAY;
    await env.go("apply-done");
    await env.load(page(`<p>You asked for 412500 USD</p>${UNI}`));
    await env.beat(3);
    expect(env.manager.scans).toHaveLength(1);
  });
  it("with two pay fields, each is known", async () => {
    const env = await typed(PAY, { html: RUN_FORM.replace("<label>Resume", '<label>Expected bonus <input name="bonus"></label><label>Resume') });
    env.field("bonus").value = "150";
    await env.beat();
    await env.load(page(`<p>You asked for 412,500 USD</p>${UNI}`));
    await env.beat(3);
    expect(env.manager.scans).toHaveLength(1);
  });
  it("a second page with the same questions does not take the first one's place", async () => {
    const env = await startedEnv();
    const job = page('<label>Employer <input name="e"></label><label>Salary there <input name="salary"></label>');
    await env.go("apply-page");
    for (const value of [PAY, "300,000"]) {
      await env.load(job);
      env.field("salary").value = value;
      await env.beat();
    }
    await env.load(page(`<div>Salary: 412,500</div>${UNI}`));
    await env.beat(3);
    expect(env.manager.scans).toHaveLength(1);
  });
  it("when it shows up only after the page was sorted, Claude is stopped", async () => {
    const env = await typed();
    await env.load(page(`<div id="sum"></div>${UNI}`));
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
    env.doc().querySelector("#sum").textContent = "Your answers so far: Desired salary 412,500";
    await env.beat();
    expect(log(env).slice(-2)).toEqual(["hold null", "paused"]);
    expect(env.hold().mode).toBe("person");
  });
  it("a pay field that cannot be changed is a pay answer, typed before or not", async () => {
    const env = await atLogin(page(`<label>Desired salary <input readonly value="300,000"></label>${UNI}`));
    expect(log(env)).toEqual(["start", "paused"]);
  });
  it("a second run on the same job still knows it", async () => {
    const env = await typed();
    await env.go("apply-stop");
    await env.beat(3);
    env.tabs.splice(env.tabs.indexOf(env.runTab), 1);
    await env.go("apply-run");
    await env.load(page(`<p>You asked for 412,500</p>${UNI}`), FORM_URL);
    env.tabs.push(env.runTab);
    env.manager.run.state = "working";
    await env.beat();
    expect(log(env).at(-1)).toBe("paused");
  });
});

describe("pay stops no more than it has to", () => {
  it.each([["500,000", "Use at most 500 characters."], ["250,000", "Answer in 250 words."], ["401,000", "We offer a 401(k)."], ["270000", "2 of 3: 27 years, 270 people"]])("%s, then: %s", async (value, text) => {
    const env = await typed(value);
    await env.load(page(`<p>${text}</p>${UNI}`));
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
  });
  it("typed before Claude waits for the page, it goes on after the turn all the same", async () => {
    const env = await startedEnv();
    await env.go("apply-page");
    env.field("salary").value = PAY;
    await env.beat();
    expect(says(env)).toContain("Your pay is filled in");
    await env.load(page(UNI));
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
  });
  it("cleared and typed anew, it goes on after the turn", async () => {
    const env = await startedEnv();
    await env.go("apply-page");
    for (const value of ["1000", "", PAY]) {
      env.field("salary").value = value;
      await env.beat();
    }
    await env.load(page(UNI));
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
  });
  it("a form in a frame that had to be allowed is picked up after pay, too", async () => {
    const env = await startedEnv();
    await env.go("apply-page");
    env.field("salary").value = PAY;
    await env.go("apply-done");
    const url = "https://forms.vendor.example.test/a";
    await env.load(`<!doctype html><body><iframe src="${url}"></iframe></body>`);
    env.sizeFrames();
    env.addFrame(7, url, page(UNI));
    await env.beat(5);
    await env.go("apply-allow");
    await env.injectHold(7);
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
    expect(await lookAt(env.chrome, RUN_TAB, [new URL(FORM_URL).origin, new URL(url).origin])).toMatchObject({ frameId: 7, frameOrigin: new URL(url).origin });
  });
  it("shown in the frame of a site the run may read, it is seen", async () => {
    const env = await typed();
    const url = "https://forms.vendor.example.test/a";
    await env.load(`<!doctype html><body><form>${UNI}</form><iframe src="${url}"></iframe></body>`);
    env.sizeFrames();
    env.addFrame(7, url, "<!doctype html><body><p>Your request: 412,500</p></body>");
    await env.beat(5);
    await env.go("apply-allow");
    await env.injectHold(7);
    await env.beat(3);
    expect(env.manager.scans).toHaveLength(1);
    expect(says(env)).toContain("This page shows your pay");
  });
});

describe("the record of a run that ended on a page nobody sorted", () => {
  it("keeps the first page's answers, and pay only as withheld", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    await env.beat();
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    await env.load(page(`<label>Desired salary <input name="salary"></label>${UNI}<label>Degree <input name="deg"></label>`));
    env.field("salary").value = PAY;
    env.field("uni").value = "State";
    await env.beat();
    await env.go("apply-stop");
    await env.beat(4);
    const rows = (await kept(env)).map(({ label, value }) => [label, value]);
    expect(rows).toContainEqual(["First name", "Jordan"]);
    expect(rows).toContainEqual(["University", "State"]);
    expect(JSON.stringify(rows)).not.toContain(PAY);
  });
});

describe("a sign-in is the applicant's", () => {
  it.each([
    ["buttons only", page("<button type=button>Sign in with Google</button><button type=button>Sign in with email</button>")],
    ["beside an upload", page('<label>Username <input name="user"></label><label>Password <input type="password"></label><label>From Device <input type="file" name="cv"></label>')],
    ["a new account", page('<label>Email <input name="user"></label><label>Retype email <input name="u2"></label><label>First name <input name="f"></label><label>Last name <input name="l"></label><label>Password <input type="password"></label><button>Create Account</button>')],
    ["a password typed twice", page('<label>Email <input name="user"></label><label>First name <input name="f"></label><label>Last name <input name="l"></label><label>Country <input name="c"></label><label>Password <input type="password"></label><label>Again <input type="password"></label>')],
    ["a code", page('<label>Verification code <input name="code"></label>')],
  ])("%s", async (_name, html) => {
    const env = await atLogin(html);
    await env.beat(3);
    expect(log(env)).toEqual(["start", "paused"]);
    expect(says(env)).toContain("Sign in on the page");
  });
  it.each([["Continue with Example", "paused"], ["Continue with e-mail", "paused"], ["Continue with your application", "start"], ["Continue without an account", "start"]])("a page with only the button %s: %s", async (words, last) => {
    const env = await atLogin(page(`<button type=button>${words}</button>`));
    expect(log(env).at(-1)).toBe(last);
  });
  it.each(["Code of conduct: have you read it?", "Code sample (link)", "Referral access code"])("a short page that asks for a %s is a form", async (label) => {
    const env = await atLogin(page(`<label>${label} <input name="a"></label>${UNI}`));
    expect(log(env).at(-1)).toContain("hold scan-1");
  });
  it("from the sign-in to a new account and a mail to confirm, then the form: nobody presses anything", async () => {
    const env = await atLogin();
    await env.load(page('<label>Email <input name="user"></label><label>Name <input name="n"></label><label>City <input name="c"></label><label>Country <input name="d"></label><label>Password <input type="password"></label>'));
    await env.beat(4);
    expect(env.hold().mode).toBe("person");
    await env.load(page("<p>Check your e-mail to verify your account.</p>"));
    await env.beat(8);
    expect(log(env)).toEqual(["start", "paused"]);
    await env.load(RUN_FORM);
    await env.beat(2);
    expect(log(env).at(-1)).toContain("hold scan-1");
  });
  it("a page without a question after it does not end the run", async () => {
    const env = await atLogin(page('<label>Email <input name="user"></label><button>Next</button>'));
    env.manager.ask(1, [{ id: "note-1", kind: "sign-in", text: "Sign in, please.", options: ["Go on", "Stop"] }]);
    await env.beat();
    await env.go("apply-sign-in");
    await env.load(LOGIN);
    await env.beat(2);
    await env.load(page("<p>Start your application</p><button type=button>Apply manually</button>"));
    await env.beat(6);
    expect(log(env).join()).not.toContain("cancel");
    await env.load(RUN_FORM);
    await env.beat(2);
    expect(env.hold().mode).toBe("on");
  });
  it("one in the middle of the form brings the same page back", async () => {
    const env = await startedEnv();
    await env.go("apply-page");
    await env.load(LOGIN);
    await env.go("apply-done");
    await env.load(RUN_FORM);
    await env.beat(3);
    expect(env.hold().mode).toBe("on");
    expect(env.manager.run.form.page).toBe(1);
  });
  it("another site for the sign-in is waited for", async () => {
    const env = await startedEnv();
    const [here, form] = [env.runTab.url, env.frameDocs.get(0)];
    env.runTab.url = "https://login.example.test/";
    env.frameDocs.set(0, { ...form, url: env.runTab.url });
    await env.beat();
    expect(log(env).at(-1)).toBe("paused");
    expect(says(env)).toContain("The tab shows another site");
    env.runTab.url = here;
    env.frameDocs.set(0, form);
    await env.beat(3);
    expect(goesOn(env)).toBe(true);
  });
  it("what was typed there is not kept after Stop", async () => {
    for (const [html, name, value] of [[LOGIN, "user", "me@example.com"], [page('<label>Verification code <input name="code"></label>'), "code", "918273"]]) {
      const env = await atLogin(html);
      env.field(name).value = value;
      await env.beat();
      await env.go("apply-stop");
      await env.beat(4);
      expect(JSON.stringify(env.session.data)).not.toContain(value);
    }
  });
  it("its question is answered even beside another one", async () => {
    const env = await startedEnv({ html: page(`<label>Email <input name="user"></label>${UNI}`) });
    const row = env.manager.run.form.rows[1];
    env.manager.ask(1, [{ id: "note-1", kind: "sign-in", text: "Sign in, please.", options: ["Go on", "Stop"] }, { id: row.id, kind: "text", text: "Which?", label: row.label }]);
    await env.beat();
    await env.go("apply-sign-in");
    await env.go("apply-done");
    const box = env.section().querySelector("textarea");
    box.value = "State";
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
    await env.go("apply-use");
    expect(env.manager.answered).toHaveLength(1);
  });
});

describe("the end of the form", () => {
  it("is a page that says it was sent, also when it offers an account", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    await env.load(page('<h1>Thank you for applying.</h1> <label>Choose a password to follow it <input type="password"></label>'));
    await env.beat(3);
    expect(log(env).at(-1)).toBe("cancel finished");
  });
  it("is not a page that only informs and has a Next button", async () => {
    const env = await startedEnv();
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    await env.load(page("<p>Two more steps.</p><button type=button>Next</button>"));
    await env.beat(8);
    expect(log(env).join()).not.toContain("cancel");
    await env.load(page(UNI));
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
  });
});

it("a ticked privacy notice is the saved answer", async () => {
  const label = "I acknowledge the privacy notice";
  const env = await startedEnv({ html: page(`<label><input type="checkbox" name="p"> ${label}</label>${UNI}`), kinds: { ...KINDS, [label]: { kind: "fill", key: "privacy-notice-ack", why: "saved answer", marks: [answerMark("Yes")] } } });
  env.field("p").checked = true;
  await env.beat(2);
  expect(says(env)).not.toContain("check it");
});

// ---- pages that turn and boxes that hide ------------------------------------------------------------------------------------------------

const turned = async (html, options) => {
  const env = await startedEnv(options);
  env.manager.waitForPage();
  await env.beat();
  await env.go("apply-page");
  await env.load(page(html));
  return env;
};

describe("pay under other names and in other places", () => {
  it.each(["Gehaltsvorstellung", "Salaire souhaité", "Salario deseado", "What are you making today?", "How much do you earn?"])("%s", async (label) => {
    const env = await turned(`<label>${label} <input name="x"></label>${UNI}`);
    env.field("x").value = "412.500 €";
    await env.beat();
    await env.go("apply-done");
    expect(env.manager.scans).toHaveLength(1);
    expect(JSON.stringify(await kept(env))).not.toContain("412.500");
  });
  it("digits of full width", async () => {
    const env = await typed("４１２５００");
    await env.go("apply-done");
    expect(env.manager.scans).toHaveLength(1);
  });
  it("an open box in another frame", async () => {
    const env = await typed("");
    const url = "https://forms.vendor.example.test/a";
    await env.load(`<!doctype html><body><form>${UNI}<label>Degree <input name="deg"></label></form><iframe src="${url}"></iframe></body>`);
    env.sizeFrames();
    env.addFrame(7, url, page('<label>Desired salary <input name="salary"></label>'));
    await env.beat(5);
    await env.go("apply-allow");
    await env.injectHold(7);
    env.frameDocs.get(7).dom.window.document.querySelector("input").value = PAY;
    await env.beat(3);
    await env.go("apply-done");
    expect(env.manager.scans).toHaveLength(1);
  });
  it("a pay box the page draws again with a value, while Claude has the page", async () => {
    const env = await startedEnv();
    const box = env.field("salary");
    const other = box.cloneNode(true);
    other.removeAttribute("data-jf-id");
    other.value = PAY;
    box.replaceWith(other);
    await env.beat();
    expect(log(env).at(-1)).toBe("paused");
  });
  it("typed while the manager does not answer", async () => {
    const env = await typed("");
    env.manager.gone = true;
    env.field("salary").value = PAY;
    await env.beat();
    env.manager.gone = false;
    await env.load(page(`<p>You asked for 412,500</p>${UNI}`));
    await env.beat(3);
    expect(env.manager.scans).toHaveLength(1);
  });
  it.each(["Annual bonus", "Signing bonus", "Current equity", "Stock options"])("%s is not in the record of a page nobody sorted", async (label) => {
    const env = await turned(`<label>${label} <input name="x"></label>${UNI}`);
    env.field("x").value = "150,000";
    env.field("uni").value = "State";
    await env.beat();
    await env.go("apply-stop");
    await env.beat(4);
    const rows = await kept(env);
    expect(rows.map((row) => row.value)).toContain("State");
    expect(JSON.stringify(rows)).not.toContain("150,000");
  });
  it("a question that became another number on the page is still one of those never kept", async () => {
    const env = await startedEnv({ html: page(`<label>Home phone <input name="p"></label>${UNI}<label>Degree <input name="d"></label>`), kinds: { ...KINDS, "Home phone": { kind: "yours", why: "a saved answer the applicant types" } } });
    await env.go("apply-page");
    env.doc().querySelector("form").insertAdjacentHTML("afterbegin", '<label>Are you 18? <input name="n"></label>');
    env.field("p").value = "555 010 0199";
    env.field("uni").value = "State";
    await env.beat(2);
    expect(JSON.stringify(await kept(env))).toContain("State");
    expect(JSON.stringify(await kept(env))).not.toContain("0199");
  });
});

describe("what is no pay", () => {
  it.each([
    ["a year", '<label>Expected graduation year <input name="x" value="2027"></label>'],
    ["a date picker with a telling id", '<label>Start date <input readonly id="expected-start-date" value="01/15/2027"></label>'],
    ["an id made by a library", '<label>Country <input readonly id="base-ui-7" value="Code 1000"></label>'],
  ])("%s", async (_name, html) => {
    const env = await atLogin(page(html + UNI));
    expect(log(env).at(-1)).toContain("hold scan-1");
  });
  it("a half-typed 2027 does not stand for every year on later pages", async () => {
    const env = await typed("2027");
    env.field("salary").value = "202,750";
    await env.beat();
    await env.load(page(`<p>© 2027 Acme</p>${UNI}`));
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
  });
  const early = async () => { // before Claude waits for the turn of the page
    const env = await startedEnv();
    await env.go("apply-page");
    env.field("salary").value = PAY;
    await env.beat();
    return env;
  };
  it("a saved ZIP code beside a pay box, also when a new question shows up", async () => {
    const html = '<fieldset><legend>Desired salary</legend><label>ZIP <input name="zip"></label></fieldset>';
    const env = await startedEnv({ html: page(html + UNI), kinds: { ...KINDS, ZIP: { kind: "fill", key: "zip", why: "saved answer", marks: [answerMark("94105")] } } });
    env.field("zip").value = "94105";
    await env.beat();
    env.doc().querySelector("form").insertAdjacentHTML("beforeend", '<label>Degree <input name="d"></label>');
    await env.beat(2);
    expect(log(env).join()).not.toContain("paused");
    await env.go("apply-page");
    await env.go("apply-done");
    expect(env.hold().mode).toBe("on");
  });
  it("pay that was cleared does not stop the going on", async () => {
    const env = await early();
    env.field("salary").value = "";
    await env.beat();
    await env.load(page(UNI));
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
  });
  it("a film on the page after it does not stop the going on", async () => {
    const env = await early();
    await env.load('<!doctype html><body><p>About us</p><iframe src="https://films.example.test/1"></iframe></body>');
    env.sizeFrames();
    await env.beat(5);
    await env.load(page(UNI));
    await env.beat(2);
    expect(goesOn(env)).toBe(true);
  });
});

describe("a code is the applicant's", () => {
  const six = Array.from({ length: 6 }, (_one, index) => `<input maxlength="1" aria-label="Digit ${index + 1}" name="d${index}">`).join("");
  it.each([["Enter the code we sent you", ""], ["One-time password", ""], ["Authenticator code", ""], ["six boxes", six], ["a name first", '<label>Username <input name="u"></label><button>Next</button>']])("%s", async (label, html) => {
    const env = await atLogin();
    await env.load(page(html || `<label>${label} <input name="code"></label>`));
    await env.beat(4);
    expect(env.hold().mode).toBe("person");
    expect(log(env)).toEqual(["start", "paused"]);
  });
});

describe("the applicant's page stays theirs", () => {
  it("a page the run does not know is not read under the last page's questions when they take it", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    await env.beat();
    await env.load(page('<label><input type="checkbox" name="c" checked> I have read this</label>'));
    await env.beat();
    await env.go("apply-page");
    expect(await kept(env)).toContainEqual(expect.objectContaining({ label: "First name", value: "Jordan" }));
  });
  it("a scan the manager refuses opens the page again, once, with the reason", async () => {
    const env = await turned(UNI);
    const scan = env.manager.scans.length;
    env.refuseScan = true;
    await env.beat(8);
    expect(env.hold().mode).toBe("person");
    expect(env.manager.scans.length - scan).toBe(1);
    expect(says(env)).toContain("not on the site");
    env.refuseScan = false;
    await env.go("apply-done");
    expect(env.hold().mode).toBe("on");
  });
  it.each(["Send again", "Submit and continue", "Submit my choices"])("a page with the button %s is not the end", async (words) => {
    const env = await turned(`<p>Please wait.</p><button type=button>${words}</button>`);
    await env.beat(8);
    expect(log(env).join()).not.toContain("cancel");
  });
  it("I'm done on a page with one tick box says what comes next, and a second one ends the run", async () => {
    const env = await turned('<label><input type="checkbox"> I have read the notice</label><button type=button>Next</button>');
    await env.go("apply-done");
    expect(log(env).join()).not.toContain("cancel");
    expect(says(env)).toContain("This page asks nothing");
    await env.go("apply-done");
    expect(log(env).at(-1)).toBe("cancel finished");
  });
});

// ---- the last review ----------------------------------------------------------------------------------------------------

describe("nothing leaves the applicant without a way on", () => {
  const header = (words) => `<button type=button>${words}</button>`;
  it.each(["Sign in", "Sign in with Example"])("a review page under a header with %s ends the run", async (words) => {
    const env = await turned(`${header(words)}<p>Check what you wrote.</p><button type=button>Submit application</button>`);
    await env.beat(5);
    expect(log(env).at(-1)).toBe("cancel finished");
  });
  it("an unusual last page under such a header ends with I'm done", async () => {
    const env = await turned(`${header("Sign in with Example")}<p>All set, we have it.</p>`);
    await env.beat(5);
    for (let press = 0; press < 3 && !log(env).join().includes("cancel"); press += 1) await env.go("apply-done");
    expect(log(env).at(-1)).toBe("cancel finished");
  });
  it("a form that turns autofill off with one-time-code is a form", async () => {
    const env = await atLogin(page(["A", "B", "C", "D", "E"].map((label) => `<label>${label} <input autocomplete="one-time-code"></label>`).join("")));
    expect(log(env).at(-1)).toContain("hold scan-1");
  });
  it("after a sign-in, a first page with an email and a phone number goes on", async () => {
    const env = await atLogin();
    await env.load(page('<label>Email <input name="e"></label><label>Mobile phone <input name="m"></label>'));
    await env.beat(2);
    expect(log(env).at(-1)).toContain("hold scan-1");
  });
  it("the manager's own reason is shown when it ends the run", async () => {
    const env = await turned(UNI);
    env.manager.payShown = true;
    await env.go("apply-done");
    expect(says(env)).not.toContain("not active any more");
  });
});

describe("pay, the last ways past", () => {
  it("a monthly 2000 under a heading for pay", async () => {
    const env = await turned(`<fieldset><legend>Desired monthly salary</legend><label>Amount <input name="x" value="2000"></label></fieldset>${UNI}`);
    await env.beat(3);
    expect(env.manager.scans).toHaveLength(1);
  });
  it("2000 beside a word for pay on the next page", async () => {
    const env = await typed("$2000");
    await env.load(page(`<p>Your desired pay: $2,000 a month</p>${UNI}`));
    await env.beat(3);
    expect(env.manager.scans).toHaveLength(1);
  });
  it("one of two questions with the same words, filled by the page while Claude has it", async () => {
    const two = (legend, name) => `<fieldset><legend>${legend}</legend><label>Amount <input name="${name}"></label></fieldset>`;
    const env = await startedEnv({ html: page(two("Desired salary", "a") + two("Team budget", "b")) });
    env.manager.run.form.rows[0].kind = "yours";
    await env.beat();
    env.field("a").value = PAY;
    await env.beat();
    expect(log(env).at(-1)).toBe("paused");
  });
  it.each(['<aside><label>Minimum salary <input type="range" max="900000" value="100000"></label></aside>', '<label>Room <input readonly id="comp-kx1" value="Room 12"></label>'])("a box that is no question of the form keeps nobody out: %s", async (box) => {
    const env = await atLogin(page(box + UNI));
    expect(log(env).at(-1)).toContain("hold scan-1");
  });
});
