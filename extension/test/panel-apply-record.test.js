// @vitest-environment jsdom
// What an Apply run leaves for the record: each page's answers, where each came from, and the watch for the confirmation page (apply-run-record.js).
import { describe, expect, it } from "vitest";
import { getRecordSnapshot } from "../src/bindings.js";
import { getWatchers } from "../src/watch.js";
import { answerMark } from "../src/apply-run-flow.js";
import { FORM_URL, KINDS, LEGAL, RUN_TAB, SALARY, settle, startedEnv } from "./apply-run-env.js";
import { JOBS, json } from "./panel-env.js";

const WHY = "Why do you want to work on this team?";
const recorded = { "POST /api/ext/record": () => json({ ok: true, lines: ["recorded"], validate: 0 }) };
const page = (body) => `<!doctype html><body><form>${body}</form></body>`;
const kept = (env) => getRecordSnapshot(env.chrome.storage.session, RUN_TAB);
const row = async (env, label) => (await kept(env))?.rows.find((one) => one.label === label);
const watcher = async (env) => (await getWatchers(env.chrome.storage.session))[RUN_TAB];
const finish = async (env, reason = "finished") => { env.manager.end(reason); await env.beat(3); };
const records = (env) => env.callsTo("/api/ext/record");
const choose = (node, value) => { node.value = value; };

/** The confirmation page opens in the run's tab and the panel looks at it. */
async function submitted(env) {
  await env.load("<!doctype html><title>Thank you for applying</title><body><h1>Thank you for applying</h1></body>", `${FORM_URL}/confirmation`);
  env.runTab.title = "Thank you for applying";
  env.activate(env.runTab);
  await settle();
  await env.tick();
  await settle();
}

describe("what is kept", () => {
  it("a row says where its answer came from: saved, the applicant, or drafted", async () => {
    const env = await startedEnv({ handlers: { "POST /api/ext/answer": () => json({ answer: { n: 4, state: "ready", text: "I have led such teams.", own: false, findings: [] } }) } });
    env.manager.askAbout(1, WHY);
    await env.beat();
    await env.go("draft-answer");
    await env.go("confirm-draft");
    await env.go("apply-use-draft");
    env.field("first").value = "Jordan";
    env.field("why").value = "I have led such teams.";
    choose(env.field("notice"), "Two weeks");
    await env.beat();
    expect(await row(env, "First name")).toMatchObject({ value: "Jordan", source: "bank", canonical_key: "first-name", read_back: true });
    expect(await row(env, WHY)).toMatchObject({ source: "generated", guarded: true });
    expect(await row(env, "Notice period")).toMatchObject({ value: "Two weeks", source: "user" });
  });
  describe("an attached file", () => {
    const FILE = "Jordan-Example-Resume-Acme.pdf";
    /** As Greenhouse does: the upload box goes and the file's name stands in its place. */
    const attach = (env) => { env.field("resume").closest("label").outerHTML = `<p>Resume</p><p>${FILE}</p><button type=button>Remove file</button>`; };
    it("is kept when the page shows its name in place of the upload box", async () => {
      const env = await startedEnv();
      attach(env);
      await env.beat();
      expect(await row(env, "Resume")).toMatchObject({ type: "file", value: FILE, read_back: true });
      expect((await kept(env)).uploadedNames).toEqual([FILE]);
      await env.beat(2);
      expect((await kept(env)).rows.filter((one) => one.type === "file")).toHaveLength(1);
    });
    it("is shown as done in the panel, and stays after the run", async () => {
      const env = await startedEnv();
      attach(env);
      await env.beat();
      expect([...env.app.state.applyRun.facts.values()].filter(Boolean)).toHaveLength(1);
      await finish(env);
      env.field("first").value = "Jordan";
      await env.tick();
      await settle();
      expect(await row(env, "Resume")).toMatchObject({ value: FILE });
    });
    it("is not kept before it is there, nor once it was removed again", async () => {
      const env = await startedEnv();
      env.field("first").value = "Jordan";
      await env.beat();
      expect(await row(env, "Resume")).toBeUndefined();
      attach(env);
      await env.beat();
      env.doc().querySelectorAll("p").forEach((one) => one.remove());
      await env.beat();
      expect(await row(env, "Resume")).toBeUndefined();
      expect((await kept(env)).uploadedNames).toEqual([]);
    });
    it("stays when the applicant has the page, and is not kept twice when a later page names it", async () => {
      const env = await startedEnv();
      attach(env);
      await env.beat();
      await env.go("apply-page");
      await env.beat();
      expect(await row(env, "Resume")).toMatchObject({ value: FILE });
      await env.load(page(`<p>${FILE}</p><label>University <input name="u"></label>`));
      await env.beat(3);
      env.field("u").value = "State";
      await env.beat();
      expect((await kept(env)).rows.filter((one) => one.type === "file")).toHaveLength(1);
      expect((await kept(env)).uploadedNames).toEqual([FILE]);
    });
  });
  it("what stands in a saved answer's field is a saved answer only when it is that answer", async () => {
    const env = await startedEnv();
    env.field("first").value = "Somebody";
    await env.beat();
    expect(await row(env, "First name")).toMatchObject({ value: "Somebody", source: "user" });
    env.field("first").value = "Jordan";
    await env.beat();
    expect(await row(env, "First name")).toMatchObject({ value: "Jordan", source: "bank" });
  });
  it("an option the applicant picked instead of the saved one is theirs", async () => {
    const env = await startedEnv({ kinds: { ...KINDS, "Notice period": { kind: "fill", key: "notice-period", why: "saved answer", marks: [answerMark("Two weeks")] } } });
    choose(env.field("notice"), "Two weeks");
    await env.beat();
    expect(await row(env, "Notice period")).toMatchObject({ value: "Two weeks", source: "bank" });
    await env.go("apply-page");
    choose(env.field("notice"), "A month");
    await env.beat();
    await env.go("apply-done");
    await env.beat();
    expect(await row(env, "Notice period")).toMatchObject({ value: "A month", source: "user" });
  });
  it("a draft the applicant changed is theirs", async () => {
    const env = await startedEnv({ handlers: { "POST /api/ext/answer": () => json({ answer: { n: 4, state: "ready", text: "My own words.", own: true, findings: [] } }) } });
    env.manager.askAbout(1, WHY);
    await env.beat();
    await env.go("draft-answer");
    await env.go("confirm-draft");
    await env.go("apply-use-draft");
    env.field("why").value = "My own words.";
    await env.beat();
    expect(await row(env, WHY)).toMatchObject({ source: "user" });
  });
  it("a draft the page does not hold word for word is not called one", async () => {
    const env = await startedEnv({ handlers: { "POST /api/ext/answer": () => json({ answer: { n: 4, state: "ready", text: "I have led such teams.", own: false, findings: [] } }) } });
    env.manager.askAbout(1, WHY);
    await env.beat();
    await env.go("draft-answer");
    await env.go("confirm-draft");
    await env.go("apply-use-draft");
    env.field("why").value = "I have led such";
    await env.beat();
    expect(await row(env, WHY)).toMatchObject({ source: "user" });
  });
  it("a saved answer only the applicant types is withheld as pay is, also after the panel was opened again", async () => {
    const env = await startedEnv({ kinds: { "First name": { kind: "fill", key: "first-name", why: "saved answer" }, [WHY]: { kind: "yours", why: "a saved answer the applicant types" } } });
    env.field("first").value = "Jordan";
    await env.beat();
    await finish(env);
    env.app.stop();
    env.app = await env.mount();
    await settle();
    env.field("why").value = "PRIVATE WORDS";
    await env.tick();
    await settle();
    expect(await row(env, WHY)).toMatchObject({ value: "[withheld]" });
    expect(JSON.stringify(env.session.data)).not.toContain("PRIVATE WORDS");
  });
  it("a confirmed legal answer is a saved one", async () => {
    const env = await startedEnv();
    await env.go("apply-confirm");
    await settle(150);
    await env.beat();
    expect(await row(env, LEGAL)).toMatchObject({ value: "Yes", source: "bank", canonical_key: "truthfulness-terms" });
  });
  it("pay stays withheld", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    await env.beat();
    await finish(env);
    env.field("salary").value = SALARY;
    await env.tick();
    await settle();
    expect(await row(env, "Desired salary")).toMatchObject({ value: "[withheld]" });
    expect(JSON.stringify(env.session.data)).not.toContain(SALARY);
  });
  it("each page's answers are kept when the applicant turns the page, and joined at the end", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    choose(env.field("notice"), "A month"); // the applicant's own change while they have the page
    await env.beat();
    await env.load(page('<label>University <input name="uni"></label><label>First name <input name="again"></label><label>Degree <input name="degree"></label>'));
    await env.beat(2);
    env.field("uni").value = "State";
    env.field("again").value = "Jordan";
    await env.beat();
    expect(await watcher(env)).toBe(undefined); // Claude still has the form: nothing is watched yet
    await finish(env);
    const rows = (await kept(env)).rows.map(({ label, value, source }) => [label, value, source]);
    expect(rows).toEqual([["First name", "Jordan", "bank"], ["Notice period", "A month", "user"], ["University", "State", "user"], ["First name", "Jordan", "bank"]]);
    expect((await kept(env)).tabUrl).toContain("/acme/jobs/101");
  });
  it("what the applicant changed after the hand-over is what is kept, and a cleared answer is gone", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    choose(env.field("notice"), "Two weeks");
    await env.beat();
    await finish(env);
    env.field("first").value = "Jo";
    choose(env.field("notice"), "");
    await env.tick();
    await settle();
    expect(await row(env, "First name")).toMatchObject({ value: "Jo", source: "user" });
    expect(await row(env, "Notice period")).toBe(undefined);
  });
  it("the form of another job opened in that tab is not mixed in", async () => {
    const env = await startedEnv({ jobs: [JOBS[0], { ...JOBS[0], id: "acme-cfo", title: "CFO", apply_url: "https://boards.greenhouse.io/acme/jobs/202" }] });
    env.field("first").value = "Jordan";
    await env.beat();
    await finish(env);
    const before = await kept(env);
    await env.load('<form><label>First name <input name="first" value="Sam"></label><label>City <input name="city" value="Lyon"></label></form>', "https://boards.greenhouse.io/acme/jobs/202");
    await env.tick();
    await settle();
    expect((await kept(env)).rows).toEqual(before.rows);
  });
  it("goes on after the panel was closed and opened", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    await env.beat();
    await finish(env);
    env.app.stop();
    env.app = await env.mount();
    await settle();
    env.field("why").value = "Typed by hand";
    await env.tick();
    await settle();
    expect(await row(env, "First name")).toMatchObject({ value: "Jordan", source: "bank" });
    expect(await row(env, WHY)).toMatchObject({ value: "Typed by hand", source: "user" });
  });
  it("a form that is empty again after the submission takes nothing away", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    await env.beat();
    await finish(env);
    env.field("first").value = "";
    await env.tick();
    await settle();
    expect(await row(env, "First name")).toMatchObject({ value: "Jordan" });
  });
});

describe("the watch", () => {
  it("starts at the hand-over on the run's tab, whichever tab is in front", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    await env.beat();
    expect(await watcher(env)).toBe(undefined);
    await finish(env, "limit");
    expect(await watcher(env)).toMatchObject({ job: "acme-ceo", origin: "https://boards.greenhouse.io", startedAt: env.clock.now, candidate: null });
  });
  it("does not start when the tab is gone or nothing was filled", async () => {
    const env = await startedEnv();
    await finish(env, "closed");
    expect(await watcher(env)).toBe(undefined);
  });
  it("nothing is recorded before the applicant confirms; then one tap records every page", async () => {
    const env = await startedEnv({ handlers: recorded });
    env.field("first").value = "Jordan";
    await env.beat();
    await finish(env);
    await submitted(env);
    expect(records(env)).toHaveLength(0);
    env.q("[data-action=record-watch]").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await settle();
    expect(records(env)).toHaveLength(1);
    expect(records(env)[0].body).toMatchObject({ job: "acme-ceo", basis: "pre-submit", fields: [{ label: "First name", value: "Jordan", source: "bank" }] });
  });
  it("a confirmation page that opened while the applicant still had the page is noticed too", async () => {
    const env = await startedEnv();
    env.field("first").value = "Jordan";
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    await env.load("<!doctype html><body><h1>Thank you for applying</h1></body>", `${FORM_URL}/confirmation`);
    await env.beat(4);
    expect(env.manager.log.at(-1)).toBe("cancel finished");
    await env.beat(3);
    await env.tick();
    await settle();
    expect((await watcher(env)).candidate).not.toBe(null);
  });
  it("Mark applied on the run's tab records all its pages, not only the one on screen", async () => {
    const env = await startedEnv({ handlers: recorded });
    env.field("first").value = "Jordan";
    env.manager.waitForPage();
    await env.beat();
    await env.go("apply-page");
    await env.load(page('<label>University <input name="uni"></label><label>Degree <input name="degree"></label>'));
    await env.beat(2);
    await finish(env);
    env.field("uni").value = "State";
    env.activate(env.runTab);
    await settle();
    const box = env.q("input[name=confirm]");
    box.checked = true;
    box.dispatchEvent(new window.Event("change", { bubbles: true }));
    env.q("[data-action=record]").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await settle();
    expect(records(env)).toHaveLength(1);
    expect(records(env)[0].body.fields.map((one) => one.label)).toEqual(["First name", "University"]);
  });
});
