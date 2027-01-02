// @vitest-environment jsdom
// The submission watch in the panel: Fill and attach starts it, the poll and the tab events raise a candidate, the banner
// says "Looks submitted", and ONE tap records from the saved snapshot. Detection alone never records.
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, json, makeEnv, setValue } from "./panel-env.js";
import { CONFIRMATION, COVER_PDF, COVER_TXT, FORM, FORM_URL, RESUME, TAILORED, THIRTY_MINUTES, banner, bytes, expectNothingRecorded, filled, looksSubmitted, recordCalls, settle, stored, tap, watcher } from "./watch-env.js";

describe("starting the watch", () => {
  it("Fill and attach starts it: the job, the site only, a 30 minute deadline, and no page address", async () => {
    const env = await filled();
    expect(watcher(env)).toMatchObject({ job: "acme-ceo", origin: "https://boards.greenhouse.io", startedAt: env.clock.now, deadline: env.clock.now + THIRTY_MINUTES, candidate: null, ignore: [] });
    expect(JSON.stringify(stored(env).submitWatch)).not.toMatch(/gh_src|abc|apply|jobs\/101/);
    expect(stored(env).recordSnapshots[11]).toBeTruthy();
    expect(banner(env)).toBeNull(); // no signal, no banner
  });

  it("a plain Scan and Fill does not start one (there is no snapshot to record from)", async () => {
    const env = makeEnv({ html: FORM, jobs: [TAILORED] });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=filled] li").length).toBeGreaterThan(0));
    expect(watcher(env)).toBeUndefined();
  });

  it("takes the baseline before it writes: signals the page already showed are stored and ignored later", async () => {
    const env = await filled({ tabUrl: "https://boards.greenhouse.io/acme/jobs/101?status=success", html: FORM.replace("<form>", "<form><p>Thank you for applying to Acme!</p>") });
    expect(watcher(env).baseline.map((key) => key.replace(/@[0-9a-f]+$/, "")).sort()).toEqual(["text:thank you for applying", "url:query:success"]);
    await env.tick();
    expect(banner(env)).toBeNull();
    expect(stored(env).submitWatch[11].candidate).toBeNull();
  });

  it("a run that fails before the snapshot leaves no watch, and a rerun replaces the old one", async () => {
    const env = await filled();
    const first = watcher(env);
    env.clock.now += 5000;
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (injection.func && /scanForm/.test(injection.func.toString())) throw new Error("The tab was closed.");
      return execute(injection);
    });
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
    expect(watcher(env)).toBeUndefined(); // the old watch was dropped at the start of the run
    expect(stored(env).recordSnapshots[11]).toBeUndefined();
    env.chrome.scripting.executeScript.mockImplementation(execute);
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(watcher(env)).toBeTruthy());
    expect(watcher(env).startedAt).toBe(first.startedAt + 5000);
  });

  it("without a text baseline (the page could not be read) the page text is never read later", async () => {
    const env = makeEnv({ html: FORM, jobs: [TAILORED], hasAccess: true, handlers: { "POST /api/ext/file": bytes } });
    await env.mount();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    let probes = 0;
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (injection.func && /innerText|textContent/.test(injection.func.toString())) {
        probes += 1;
        if (probes === 1) throw new Error("no text"); // the baseline probe fails; later ones would work
      }
      return execute(injection);
    });
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(watcher(env)).toBeTruthy());
    expect(watcher(env).textWatch).toBe(false);
    env.page.window.document.body.textContent = "Your application has been submitted.";
    await env.tick();
    expect(probes).toBe(1); // the page text is not read again
    expect(banner(env)).toBeNull();
  });
});

describe("detecting a submission (nothing is recorded by detection)", () => {
  it("shows no banner while the tab is still on the form or moves between steps", async () => {
    const env = await filled();
    await env.tick();
    env.navigate("https://boards.greenhouse.io/acme/jobs/101/apply/step-2", "Apply: step 2");
    await env.tick();
    expect(banner(env)).toBeNull();
    expect(stored(env).submitWatch[11].candidate).toBeNull();
    await expectNothingRecorded(env);
  });

  it("the poll finds a confirmation address and the banner says which signal, without the page's own address", async () => {
    const env = await filled();
    await looksSubmitted(env);
    expect(env.q("[data-role=watch-signal]").textContent).toContain("the page address has “confirmation” in its path");
    expect(banner(env).textContent).not.toContain("abc123");
    expect(JSON.stringify(stored(env))).not.toContain("abc123");
    await expectNothingRecorded(env); // spy: detection never records
    expect(env.chrome.tabs.get).toHaveBeenCalled();
  });

  it("a title that says the application was submitted raises the signal", async () => {
    const env = await filled();
    await looksSubmitted(env, "https://boards.greenhouse.io/acme/jobs/101/apply/done", "Application submitted | Acme");
    expect(env.q("[data-role=watch-signal]").textContent).toContain("the page title says “application submitted”");
    await expectNothingRecorded(env);
  });

  it("the page text is read only where access was already granted: not granted means address and title only, and no request", async () => {
    const env = await filled();
    env.page.window.document.body.textContent = "Your application has been submitted.";
    const before = env.scripts.length;
    await env.tick();
    await env.tick();
    expect(banner(env)).toBeNull();
    expect(env.scripts.length).toBe(before); // not one injected function after the fill
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    expect(env.chrome.permissions.contains).toHaveBeenCalled();
  });

  it("with access already granted the poll reads the text with one read-only function and finds the phrase", async () => {
    const env = await filled({ hasAccess: true });
    env.page.window.document.body.textContent = "Thank you for applying! We have received your application.";
    const before = env.scripts.length;
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
    const injected = env.scripts.slice(before);
    expect(injected.length).toBeGreaterThan(0);
    for (const call of injected) {
      expect(call.files).toBeUndefined(); // no page script is injected for the probe
      expect(call.func.toString()).toMatch(/innerText|textContent/);
      expect(call.func.toString()).not.toMatch(/click|dispatchEvent|submit|\.value\s*=/);
      expect(call.target).toEqual({ tabId: 11, frameIds: [0] });
    }
    expect(env.q("[data-role=watch-signal]").textContent).toContain("the page says");
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    await expectNothingRecorded(env);
  });

  it("does not raise a text signal that the form page already had", async () => {
    const html = FORM.replace("<form>", "<form><p>Thank you for applying to Acme!</p>");
    const env = await filled({ html, hasAccess: true });
    await env.tick();
    expect(banner(env)).toBeNull();
  });

  it("a pre-submit review page does not raise one", async () => {
    const env = await filled({ hasAccess: true });
    env.page.window.document.body.textContent = "Review your application. Once you submit your application you cannot change it. Submit your application";
    env.navigate("https://boards.greenhouse.io/acme/jobs/101/apply/review", "Review your application");
    await env.tick();
    expect(banner(env)).toBeNull();
  });

  it("the banner appears even when the confirmation page matches no job (the Record section is empty then)", async () => {
    const env = await filled();
    await looksSubmitted(env, "https://boards.greenhouse.io/embed/job_app/confirmation?for=acme");
    expect(env.q("[data-section=record]").children).toHaveLength(0);
    expect(env.q("[data-section=fill]").children).toHaveLength(0);
    expect(banner(env).textContent).toContain("Acme");
  });

  it("a candidate stored by the service worker shows without waiting for the poll", async () => {
    const env = await filled();
    const all = structuredClone(stored(env).submitWatch);
    all[11].candidate = { id: "url:path:thank", source: "url", describe: "the page address has “thank” in its path" };
    await env.session.set({ submitWatch: all });
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
    await expectNothingRecorded(env);
  });

  it("the watch ends after 30 minutes: the next poll drops it, the snapshot and the flags, and shows nothing", async () => {
    const env = await filled();
    await env.tick(THIRTY_MINUTES + 1);
    env.navigate(CONFIRMATION);
    await env.tick();
    expect(banner(env)).toBeNull();
    expect(stored(env).submitWatch).toEqual({});
    expect(stored(env).recordSnapshots).toEqual({});
    expect(stored(env).tabSessions).toEqual({});
    await expectNothingRecorded(env);
  });

  it("a watch past its deadline is cleared by the next read of storage, even before a poll", async () => {
    const env = await filled();
    env.clock.now += THIRTY_MINUTES + 1;
    await env.session.set({ unrelated: 1 }); // any storage change makes the panel read the watches again
    await vi.waitFor(() => expect(stored(env).submitWatch).toEqual({}));
    expect(stored(env).recordSnapshots).toEqual({});
  });

  it("the watch ends when the tab goes to another site", async () => {
    const env = await filled();
    env.navigate("https://other.example.test/thank-you");
    await env.tick();
    expect(stored(env).submitWatch).toEqual({});
    expect(stored(env).recordSnapshots).toEqual({});
    expect(banner(env)).toBeNull();
  });

  it("the watch ends when the tab is gone", async () => {
    const env = await filled();
    env.tabs.length = 0;
    await env.tick();
    expect(stored(env).submitWatch).toEqual({});
    expect(stored(env).recordSnapshots).toEqual({});
  });
});

describe("dismissing", () => {
  it("hides the banner, keeps the watch going, and the same signal never comes back", async () => {
    const env = await filled();
    await looksSubmitted(env);
    click(env.q("button[data-action=dismiss-watch]"));
    await vi.waitFor(() => expect(banner(env)).toBeNull());
    expect(watcher(env).candidate).toBeNull();
    expect(watcher(env).ignore.map((key) => key.replace(/@[0-9a-f]+$/, ""))).toEqual(["url:path:confirmation"]);
    expect(stored(env).recordSnapshots[11]).toBeTruthy();
    await env.tick();
    await env.tick();
    expect(banner(env)).toBeNull();
    env.navigate("https://boards.greenhouse.io/acme/jobs/101/thank-you");
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull()); // a different signal can still raise it
    await expectNothingRecorded(env);
  });
});

describe("the one tap", () => {
  it("asks the manager not to save the page as the job's link when the job was matched by company name only, and otherwise sends no such key", async () => {
    const byCompany = await filled({ job: { ...TAILORED, apply_url: null, urls: [] } });
    expect(stored(byCompany).recordSnapshots[11].how).toBe("company");
    await looksSubmitted(byCompany);
    tap(byCompany);
    await vi.waitFor(() => expect(recordCalls(byCompany)).toHaveLength(1));
    expect(recordCalls(byCompany)[0].body.save_link).toBe(false);

    const byAddress = await filled();
    expect(stored(byAddress).recordSnapshots[11].how).toBe("apply_url");
    await looksSubmitted(byAddress);
    tap(byAddress);
    await vi.waitFor(() => expect(recordCalls(byAddress)).toHaveLength(1));
    expect("save_link" in recordCalls(byAddress)[0].body).toBe(false);
  });

  it("records once from the saved snapshot: no page access, no re-scan, the form's own address, and the git hint", async () => {
    const env = await filled();
    await looksSubmitted(env);
    const scriptsBefore = env.scripts.length;
    const planCalls = env.callsTo("/api/ext/fillplan").length;
    tap(env);
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    const body = recordCalls(env)[0].body;
    expect(body).toMatchObject({ job: "acme-ceo", method: "ats", ats: "greenhouse", cover_letter: "file", form_url: "https://boards.greenhouse.io/acme/jobs/101" });
    expect(body.form_url).not.toContain("confirmation");
    const byLabel = Object.fromEntries(body.fields.map((r) => [r.label, r]));
    expect(byLabel["First name"]).toMatchObject({ source: "bank", read_back: true, value: "Jordan" });
    expect(byLabel["Resume/CV"]).toMatchObject({ type: "file", value: RESUME });
    expect(env.scripts.length).toBe(scriptsBefore); // nothing was injected: the page is not read
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(planCalls); // no re-scan, no new plan
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
    expect(env.q("[data-role=watch-lines]").textContent).toContain("recorded 4 fields");
    expect(env.q("[data-role=watch-reminder]").textContent).toContain("git add tracker/jobs/acme-ceo tracker/INDEX.md");
    expect(env.q("[data-role=watch-reminder]").textContent).toMatch(/not committed/i);
  });

  it("tells the applicant before the tap that the rows are the pre-submit read-back, and that nothing is committed", async () => {
    const env = await filled();
    await looksSubmitted(env);
    expect(env.q("[data-role=watch-basis]").textContent).toMatch(/before you submitted/i);
    expect(env.q("[data-role=watch-basis]").textContent).toMatch(/not read from this page/i);
    expect(env.q("[data-role=watch-commit]").textContent).toContain("git add tracker/jobs/acme-ceo tracker/INDEX.md");
    expect(env.q("[data-role=watch-commit]").textContent).toMatch(/not committed/i);
    await expectNothingRecorded(env);
  });

  it("a second tap does nothing: while the first is in flight and after it finished", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const env = await filled({ handlers: { "POST /api/ext/record": async () => { await gate; return json({ ok: true, validate: 0, lines: ["recorded 4 fields"] }); } } });
    await looksSubmitted(env);
    tap(env);
    tap(env);
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    expect(env.q("button[data-action=record-watch]").disabled).toBe(true);
    release();
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
    expect(env.q("button[data-action=record-watch]")).toBeNull(); // nothing left to press
    await env.app.actions.recordWatched(11);
    await env.app.actions.recordWatched(11);
    await env.tick();
    await settle();
    expect(recordCalls(env)).toHaveLength(1);
  });

  it("if the clean-up after the record fails, a second tap still posts nothing", async () => {
    const env = await filled();
    await looksSubmitted(env);
    env.session.set = async () => { throw new Error("storage is full"); };
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
    expect(watcher(env)).toBeTruthy(); // the watch is still there ...
    await env.app.actions.recordWatched(11);
    await env.app.actions.recordWatched(11);
    await settle();
    expect(recordCalls(env)).toHaveLength(1); // ... and one record was made
  });

  it("the record ends the watch and drops the snapshot and the flags; a tap after the tab moves on posts nothing", async () => {
    let env;
    // the manager has the job applied once the record is made (the tap's own refresh then shows it)
    env = await filled({ handlers: { "POST /api/ext/record": () => { env.jobs.current = [{ ...TAILORED, status: "applied" }]; return json({ ok: true, validate: 0, lines: ["recorded 4 fields"] }); } } });
    await looksSubmitted(env);
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
    expect(stored(env).submitWatch).toEqual({});
    expect(stored(env).recordSnapshots).toEqual({});
    expect(stored(env).tabSessions).toEqual({});
    env.navigate("https://boards.greenhouse.io/acme/jobs/101/confirmation?again=1");
    env.chrome.tabs.onUpdated.emit(11, { url: "https://boards.greenhouse.io/acme/jobs/101/confirmation?again=1" }, env.tab);
    await env.tick();
    await env.app.actions.recordWatched(11);
    await settle();
    expect(recordCalls(env)).toHaveLength(1);
  });

  it("does not offer the tap for a job that is already recorded", async () => {
    const env = await filled();
    await looksSubmitted(env);
    env.jobs.current = [{ ...TAILORED, status: "applied" }];
    env.chrome.tabs.onUpdated.emit(11, { status: "complete" }, env.tab);
    await vi.waitFor(() => expect(env.q("button[data-action=record-watch]")?.disabled ?? true).toBe(true));
    tap(env);
    await env.app.actions.recordWatched(11); // and the action itself refuses
    await settle();
    await expectNothingRecorded(env);
    expect(banner(env).textContent).toMatch(/already recorded as applied/i);
  });

  it("copies nothing the extension withheld: pay and copy-only rows are not sent, and are listed as not captured", async () => {
    const env = await filled({ beforeFill: (e) => e.typeInPage("salary", "250000") });
    expect(stored(env).recordSnapshots[11].rows.find((r) => r.label === "Expected salary").value).toBe("[withheld]");
    await looksSubmitted(env);
    expect(env.q("[data-role=watch-not-captured]").textContent).toMatch(/not captured/i);
    expect(env.qa("[data-role=watch-not-captured-list] li").map((li) => li.textContent)).toEqual(["Expected salary"]);
    expect(env.q("[data-role=watch-not-captured]").textContent).toMatch(/typed by hand|after the fill/i);
    tap(env);
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    const sent = JSON.stringify(recordCalls(env)[0].body);
    expect(sent).not.toContain("[withheld]");
    expect(sent).not.toContain("250000");
    expect(recordCalls(env)[0].body.fields.map((r) => r.label)).not.toContain("Expected salary");
  });

  it("counts what will be recorded", async () => {
    const env = await filled();
    await looksSubmitted(env);
    const n = stored(env).recordSnapshots[11].rows.length;
    expect(env.q("[data-role=watch-count]").textContent).toContain(`${n} answers`);
  });

  it("the server's readiness refusal shows as the Record section shows it, and the tap can be tried again", async () => {
    let refuse = true;
    const env = await filled({ handlers: { "POST /api/ext/record": () => (refuse ? json({ error: "not ready", missing: ["resume.pdf", "cover.md"] }, 409) : json({ ok: true, validate: 0, lines: ["recorded"] })) } });
    await looksSubmitted(env);
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-missing]")).not.toBeNull());
    expect(env.qa("[data-role=watch-missing-list] li").map((li) => li.textContent)).toEqual(["resume.pdf", "cover.md"]);
    expect(stored(env).recordSnapshots[11]).toBeTruthy(); // nothing was dropped
    expect(watcher(env)).toBeTruthy();
    refuse = false;
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
    expect(recordCalls(env)).toHaveLength(2);
  });

  it("a jf rejection shows its message and lines", async () => {
    const env = await filled({ handlers: { "POST /api/ext/record": () => json({ error: "jf rejected the record", lines: ["field x"] }, 422) } });
    await looksSubmitted(env);
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-error]")).not.toBeNull());
    expect(env.q("[data-role=watch-error]").textContent).toContain("jf rejected the record");
    expect(env.q("[data-role=watch-error]").textContent).toContain("field x");
  });

  it("an unreachable manager shows a fixed message and the tap can be tried again", async () => {
    let down = true;
    const env = await filled({ handlers: { "POST /api/ext/record": () => { if (down) throw new TypeError("fetch failed"); return json({ ok: true, validate: 0, lines: ["recorded"] }); } } });
    await looksSubmitted(env);
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-error]")).not.toBeNull());
    expect(env.q("[data-role=watch-error]").textContent).toMatch(/jf local did not answer/);
    down = false;
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
  });

  it("says so, and posts nothing, when the saved answers are gone", async () => {
    const env = await filled();
    await looksSubmitted(env);
    await env.session.set({ recordSnapshots: {} });
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-error]")).not.toBeNull());
    expect(env.q("[data-role=watch-error]").textContent).toMatch(/saved answers are gone/i);
    await expectNothingRecorded(env);
  });

  it("says so, and posts nothing, when every saved answer was withheld", async () => {
    const env = await filled();
    await looksSubmitted(env);
    const snapshot = stored(env).recordSnapshots[11];
    await env.session.set({ recordSnapshots: { 11: { ...snapshot, rows: [{ label: "Expected salary", type: "text", value: "[withheld]", source: "user", read_back: true }] } } });
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-error]")).not.toBeNull());
    await expectNothingRecorded(env);
  });

  it("uses the method and the cover letter chosen in the banner", async () => {
    const env = await filled();
    await looksSubmitted(env);
    expect(env.q("select[name=watch-method]").value).toBe("ats");
    expect(env.q("select[name=watch-cover]").value).toBe("file");
    setValue(env.q("select[name=watch-method]"), "referral");
    setValue(env.q("select[name=watch-cover]"), "pasted");
    tap(env);
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    expect(recordCalls(env)[0].body).toMatchObject({ method: "referral", cover_letter: "pasted" });
  });

  it("starts the cover letter on none when none was attached", async () => {
    const env = await filled({ job: { ...TAILORED, materials: [RESUME, "cover.md"] } });
    await looksSubmitted(env);
    expect(env.q("select[name=watch-cover]").value).toBe("none");
  });

  it("keeps the method the applicant had chosen in the Record form", async () => {
    const env = await filled({ beforeFill: (e) => setValue(e.q("select[name=method]"), "recruiter") });
    await looksSubmitted(env);
    expect(env.q("select[name=watch-method]").value).toBe("recruiter");
  });
});

describe("the service worker and the panel together", () => {
  it("a tab event handled by the real service worker code raises the banner; nothing records until the tap", async () => {
    const env = await filled();
    vi.spyOn(Date, "now").mockReturnValue(env.clock.now);
    vi.resetModules();
    globalThis.chrome = Object.assign(env.chrome, { sidePanel: { setPanelBehavior: vi.fn(async () => undefined) }, runtime: { onMessageExternal: { addListener: () => undefined }, onMessage: { addListener: () => undefined } } });
    try {
      await import("../src/background.js");
      env.navigate(CONFIRMATION, "Acme");
      env.chrome.tabs.onUpdated.emit(11, { url: CONFIRMATION }, { ...env.tab });
      await vi.waitFor(() => expect(banner(env)).not.toBeNull());
      await expectNothingRecorded(env);
      tap(env);
      await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    } finally {
      delete globalThis.chrome;
      vi.restoreAllMocks();
    }
  });
});
