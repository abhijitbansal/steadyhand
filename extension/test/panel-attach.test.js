// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { bindingKey, normalizeUrl } from "../src/match.js";
import { watchPage } from "./file-shim.js";
import { JOBS, TAB_URL, click, json, makeEnv, setValue } from "./panel-env.js";

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const MERGE = "Merge your branch (`gh pr merge <N> --squash --repo <owner>/<repo>`, or the Merge button on GitHub), wait for the deploy, then press Check again.";
const BYTES = (name) => new TextEncoder().encode(`bytes of ${name}`);

const FORM = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Email <input type="email" name="email"></label>
  <div><label for="resume">Resume/CV</label><input type="file" id="resume" accept=".pdf,.doc"></div>
  <div><label for="cover">Cover Letter</label><input type="file" id="cover" accept=".pdf,.txt"></div>
  <div><label for="photo">Photo</label><input type="file" id="photo"></div>
  <label><input type="checkbox" name="consent"> I agree to the privacy notice</label>
  <label>Expected salary <input name="salary"></label>
  <button type="submit">Submit application</button>
</form></body>`;

const TAILORED = { ...JOBS[0], materials: [RESUME, COVER_PDF, COVER_TXT, "cover.md", "resume.html", "fields.yaml"], link_live: true };
const upload = (refusal) => (body, parsed) => {
  const name = parsed.searchParams.get("name");
  if (refusal) return json(refusal.body, refusal.status);
  return new Response(BYTES(name), { status: 200, headers: { "content-type": "application/octet-stream" } });
};

async function mounted(options = {}) {
  const env = makeEnv({ html: FORM, jobs: [TAILORED], handlers: { "POST /api/ext/file": upload(options.refusal) }, ...options });
  await env.mount();
  return env;
}
const start = async (env) => {
  click(env.q("button[data-action=fill-attach]"));
  await vi.waitFor(() => expect(env.q("[data-role=attach-done], [data-role=attach-stopped]")).not.toBeNull());
  await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false)); // the run is over: the snapshot is saved
};
const doc = (env) => env.page.window.document;
const held = (env, id) => env.shim.filesOf(doc(env).getElementById(id));
const fileCalls = (env) => env.callsTo("/api/ext/file");
const reviewLabels = (env) => env.qa("[data-role=attach-review] li").map((li) => li.textContent);

describe("Fill and attach", () => {
  it("attaches the resume and the cover letter, fills exact matches, and leaves everything else alone", async () => {
    const env = await mounted();
    await start(env);
    expect(held(env, "resume").map((f) => f.name)).toEqual([RESUME]);
    expect(held(env, "cover").map((f) => f.name)).toEqual([COVER_PDF]); // the PDF is preferred over the text
    expect(await held(env, "resume")[0].text()).toBe(`bytes of ${RESUME}`);
    expect(held(env, "photo")).toEqual([]); // an unknown file input is never touched
    expect(env.pageValue("first")).toBe("Jordan");
    expect(env.pageValue("email")).toBe("a@example.test");
    expect(env.pageValue("salary")).toBe(""); // copy-only
    expect(doc(env).querySelector("[name=consent]").checked).toBe(false);
    expect(env.q("[data-role=attach-done]").textContent).toBe("Not submitted. Review, then press Submit yourself.");
    expect(reviewLabels(env).join(" ")).toContain("Photo");
    expect(env.q("[data-role=attach-attached]").textContent).toContain(RESUME);
    expect(env.q("[data-role=attach-next-step]").textContent).toMatch(/click Fill and attach again on the next step/i);
  });

  it("asks the server for exactly the two files, with purpose=upload, before it plans the fill", async () => {
    const env = await mounted();
    await start(env);
    expect(fileCalls(env).map((c) => [c.method, c.search])).toEqual([
      ["POST", `?job=acme-ceo&name=${RESUME}&purpose=upload`],
      ["POST", `?job=acme-ceo&name=${COVER_PDF}&purpose=upload`],
    ]);
    const order = env.calls.map((c) => c.path);
    expect(order.lastIndexOf("/api/ext/file")).toBeLessThan(order.lastIndexOf("/api/ext/fillplan"));
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1); // one plan, after the rescan
  });

  it("waits for the page to parse the resume, then rescans before filling", async () => {
    const env = await mounted();
    await start(env);
    expect(env.sleeps.some((ms) => ms >= 1000)).toBe(true);
  });

  it("does not overwrite a value the resume parse put on the page, and records it as what the page holds: user, read back", async () => {
    const env = await mounted();
    // the page parses the resume: it fills First name with something else and Email with the same address the bank holds
    const input = (name) => doc(env).querySelector(`[name=${name}]`);
    doc(env).getElementById("resume").addEventListener("change", () => {
      input("first").value = "Parsed Name";
      input("email").value = "a@example.test";
    });
    await start(env);
    expect(env.pageValue("first")).toBe("Parsed Name");
    expect(env.qa("[data-role=skipped] li").map((li) => li.textContent).join(" ")).toMatch(/First name.*already/);
    expect(env.qa("[data-role=filled] li").map((li) => li.textContent)).not.toContain("Email");
    const snapshot = env.session.data.recordSnapshots[11];
    const byLabel = Object.fromEntries(snapshot.rows.map((r) => [r.label, r]));
    expect(byLabel.Email).toMatchObject({ source: "user", read_back: true, value: "a@example.test" });
    expect(byLabel["First name"]).toMatchObject({ source: "user", read_back: true, value: "Parsed Name" });
    expect(snapshot.filledLabels).not.toContain("Email");
  });

  it("a parsed value that is then Overwritten with the bank answer is recorded as a bank row", async () => {
    const env = await mounted();
    doc(env).getElementById("resume").addEventListener("change", () => { doc(env).querySelector("[name=first]").value = "Parsed Name"; });
    await start(env);
    click(env.q("[data-role=skipped] button[data-action=overwrite]"));
    await vi.waitFor(() => expect(env.pageValue("first")).toBe("Jordan"));
    await vi.waitFor(() => expect(env.q("[data-role=filled]")?.textContent ?? "").toContain("First name"));
    const confirm = env.q("input[name=confirm]");
    confirm.checked = true;
    confirm.dispatchEvent(new window.Event("change", { bubbles: true }));
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    const rows = Object.fromEntries(env.callsTo("/api/ext/record")[0].body.fields.map((r) => [r.label, r]));
    expect(rows["First name"]).toMatchObject({ source: "bank", read_back: true, value: "Jordan" });
  });

  it("a value the extension wrote and the applicant then corrected is recorded as theirs", async () => {
    const env = await mounted();
    await start(env);
    env.typeInPage("email", "corrected@example.test");
    const confirm = env.q("input[name=confirm]");
    confirm.checked = true;
    confirm.dispatchEvent(new window.Event("change", { bubbles: true }));
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    const rows = Object.fromEntries(env.callsTo("/api/ext/record")[0].body.fields.map((r) => [r.label, r]));
    expect(rows.Email).toMatchObject({ source: "user", read_back: true, value: "corrected@example.test" });
    expect(rows["First name"]).toMatchObject({ source: "bank" });
  });

  it("keeps a session snapshot for the record step: job, URL, ats, redacted rows, filled labels, uploaded names", async () => {
    const env = await mounted();
    await start(env);
    const snapshot = env.session.data.recordSnapshots[11];
    expect(Object.keys(snapshot).sort()).toEqual(["ats", "filledLabels", "how", "job", "rows", "tabUrl", "uploadedNames"]);
    expect(snapshot).toMatchObject({ job: "acme-ceo", how: "apply_url", ats: "greenhouse", uploadedNames: [RESUME, COVER_PDF] });
    expect(snapshot.tabUrl).not.toContain("#");
    expect(snapshot.filledLabels.sort()).toEqual(["Email", "First name"]);
    const byLabel = Object.fromEntries(snapshot.rows.map((r) => [r.label, r]));
    expect(byLabel["First name"]).toMatchObject({ source: "bank", read_back: true });
    expect(byLabel["Resume/CV"]).toMatchObject({ type: "file", value: RESUME });
    expect(JSON.stringify(env.local.data)).not.toContain("Jordan"); // local storage never holds a value
  });

  it("the record flow still works afterwards: a later Mark applied sees the filled answers as bank answers", async () => {
    const env = await mounted();
    await start(env);
    const confirm = env.q("input[name=confirm]");
    confirm.checked = true;
    confirm.dispatchEvent(new window.Event("change", { bubbles: true }));
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    const rows = Object.fromEntries(env.callsTo("/api/ext/record")[0].body.fields.map((r) => [r.label, r]));
    expect(rows["First name"]).toMatchObject({ source: "bank" });
    expect(env.callsTo("/api/ext/record")[0].body.cover_letter).toBe("file");
  });

  it("skips the cover letter only, and says so, when Skip the cover letter is ticked", async () => {
    const env = await mounted();
    env.q("input[name=skip-cover]").click();
    await start(env);
    expect(held(env, "resume")).toHaveLength(1);
    expect(held(env, "cover")).toEqual([]);
    expect(fileCalls(env).map((c) => c.search)).toEqual([`?job=acme-ceo&name=${RESUME}&purpose=upload`]);
    expect(reviewLabels(env).join(" ")).toMatch(/Cover Letter.*skip/i);
  });

  it("a cover field that accepts only PDF while the job has only the text is left alone (never converted)", async () => {
    const job = { ...TAILORED, materials: [RESUME, COVER_TXT] };
    const html = FORM.replace('accept=".pdf,.txt"', 'accept=".pdf"');
    const env = makeEnv({ html, jobs: [job], handlers: { "POST /api/ext/file": upload() } });
    await env.mount();
    await start(env);
    expect(held(env, "cover")).toEqual([]);
    expect(fileCalls(env).map((c) => c.search)).toEqual([`?job=acme-ceo&name=${RESUME}&purpose=upload`]);
    expect(reviewLabels(env).join(" ")).toMatch(/Cover Letter.*does not accept/);
  });

  it("with no resume in the job folder nothing is attached, nothing is requested, and the list says what is missing", async () => {
    const job = { ...TAILORED, materials: ["cover.md"] };
    const env = makeEnv({ html: FORM, jobs: [job], handlers: { "POST /api/ext/file": upload() } });
    await env.mount();
    await start(env);
    expect(fileCalls(env)).toEqual([]);
    expect(held(env, "resume")).toEqual([]);
    expect(reviewLabels(env).join(" ")).toMatch(/no resume PDF/);
    expect(env.pageValue("first")).toBe("Jordan"); // the fill still happened
  });

  it("when the server refuses (link not live) nothing is attached, the fill still happens, and the reminder with Check again shows", async () => {
    const refusal = { status: 409, body: { error: `The case-study link is not live yet (case-study page not live (HTTP 404)). ${MERGE}`, code: "link-not-live" } };
    const env = await mounted({ refusal });
    await start(env);
    expect(held(env, "resume")).toEqual([]);
    expect(held(env, "cover")).toEqual([]);
    expect(fileCalls(env)).toHaveLength(1); // the cover is not even asked for: same gate
    expect(env.pageValue("first")).toBe("Jordan");
    expect(env.q("[data-role=attach-refusal]").textContent).toContain(MERGE);
    expect(env.q("[data-role=attach-done]").textContent).toBe("Not submitted. Review, then press Submit yourself.");
    expect(env.q("[data-role=attach-attached]")).toBeNull();
    expect(env.q("button[data-action=check-link]")).not.toBeNull();
  });

  it("Check again asks the server, shows the answer and attaches nothing by itself", async () => {
    const refusal = { status: 409, body: { error: `not live. ${MERGE}`, code: "link-not-live" } };
    const env = await mounted({ refusal, handlers: { "POST /api/ext/link-check": () => json({ live: true, reason: "live" }), "POST /api/ext/file": upload(refusal) } });
    await start(env);
    click(env.q("button[data-action=check-link]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/link-check")).toHaveLength(1));
    expect(env.callsTo("/api/ext/link-check")[0].body).toEqual({ job: "acme-ceo" });
    await vi.waitFor(() => expect(env.q("[data-role=link-check-result]")?.textContent ?? "").toMatch(/live.*press Fill and attach again/i));
    expect(fileCalls(env)).toHaveLength(1);
    expect(held(env, "resume")).toEqual([]);
  });

  it("Check again says when the link is still not live", async () => {
    const refusal = { status: 409, body: { error: `not live. ${MERGE}`, code: "link-not-live" } };
    const env = await mounted({ refusal, handlers: { "POST /api/ext/link-check": () => json({ live: false, reason: "case-study page not live (HTTP 404)" }), "POST /api/ext/file": upload(refusal) } });
    await start(env);
    click(env.q("button[data-action=check-link]"));
    await vi.waitFor(() => expect(env.q("[data-role=link-check-result]")?.textContent ?? "").toMatch(/not live/i));
    expect(env.q("[data-role=link-check-result]").textContent).toContain("HTTP 404");
  });

  it("lists what is missing when the server says the documents are not ready", async () => {
    const refusal = { status: 409, body: { error: "The documents are not ready for this job.", code: "not-ready", missing: ["resume PDF (Jordan-Example-Resume-*.pdf)"] } };
    const env = await mounted({ refusal });
    await start(env);
    expect(held(env, "resume")).toEqual([]);
    expect(env.q("[data-role=attach-refusal]").textContent).toContain("not ready");
    expect(env.qa("[data-role=attach-missing] li").map((li) => li.textContent)).toEqual(["resume PDF (Jordan-Example-Resume-*.pdf)"]);
  });

  it("refuses a job that is not tailored with the server's words", async () => {
    const refusal = { status: 409, body: { error: 'This job is "pursue", not tailored. Approve its documents first.', code: "not-tailored" } };
    const env = await mounted({ refusal });
    await start(env);
    expect(env.q("[data-role=attach-refusal]").textContent).toContain("not tailored");
  });

  it("a file the server cannot find is listed as not available and nothing is attached for it", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/file": () => new Response("not found", { status: 404 }) } });
    await start(env);
    expect(held(env, "resume")).toEqual([]);
    expect(held(env, "cover")).toEqual([]);
    expect(reviewLabels(env).join(" ")).toMatch(/Resume\/CV.*not available/);
    expect(env.pageValue("first")).toBe("Jordan");
  });

  it("is off on LinkedIn: no page access, no file request, no fill, and it says why", async () => {
    const env = await mounted({ tabUrl: "https://www.linkedin.com/jobs/view/123/", jobs: [{ ...TAILORED, urls: ["https://www.linkedin.com/jobs/view/123/"], apply_url: "https://www.linkedin.com/jobs/view/123/" }] });
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-stopped]")).not.toBeNull());
    expect(env.q("[data-role=attach-stopped]").textContent).toMatch(/LinkedIn/);
    expect(env.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(fileCalls(env)).toEqual([]);
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
  });

  describe("saving the application link", () => {
    // Matched by its ATS job id (the stored listing carries ?gh_jid, the tab does not): the only match that saves.
    const NO_LINK = { ...TAILORED, apply_url: null, urls: ["https://boards.greenhouse.io/acme/jobs/101?gh_jid=101"] };
    const BY_COMPANY = { ...TAILORED, apply_url: null, urls: [] }; // only the company name matches
    const STEP_2 = "https://boards.greenhouse.io/acme/jobs/101?step=2";
    const bindCalls = (env) => env.callsTo("/api/ext/bind");
    const emptyUploads = (env) => { for (const id of ["resume", "cover"]) doc(env).getElementById(id).files = []; };
    const goTo = async (env, url) => {
      env.navigate(url);
      env.chrome.tabs.onUpdated.emit(11, { url });
      await vi.waitFor(() => expect(env.q("[data-role=attach-done]")).toBeNull());
    };

    it("Fill and attach saves the tab url as the application link when none is set", async () => {
      const env = await mounted({ jobs: [NO_LINK] });
      expect(bindCalls(env)).toEqual([]); // not on page load
      await start(env);
      expect(bindCalls(env)).toHaveLength(1);
      expect(bindCalls(env)[0].body).toEqual({ job: "acme-ceo", url: normalizeUrl(TAB_URL), source: "extension" });
      expect(env.q("[data-role=link-not-saved]")).toBeNull();
      expect(env.q("[data-role=attach-done]")).not.toBeNull();
    });

    it("a page that is one of the job's stored posting urls (the commonest match) saves too", async () => {
      const env = await mounted({ jobs: [{ ...NO_LINK, urls: [TAB_URL] }] });
      await start(env);
      expect(bindCalls(env)).toHaveLength(1);
      expect(bindCalls(env)[0].body).toEqual({ job: "acme-ceo", url: normalizeUrl(TAB_URL), source: "extension" });
    });

    it("it does not save on LinkedIn, when a link exists, when nothing was attached, or for a manual pick", async () => {
      const linkedin = "https://www.linkedin.com/jobs/view/123/";
      const onLinkedIn = await mounted({ tabUrl: linkedin, jobs: [{ ...NO_LINK, urls: [linkedin] }] });
      click(onLinkedIn.q("button[data-action=fill-attach]"));
      await vi.waitFor(() => expect(onLinkedIn.q("[data-role=attach-stopped]")).not.toBeNull());
      expect(bindCalls(onLinkedIn)).toEqual([]);

      const hasLink = await mounted({ jobs: [{ ...NO_LINK, apply_url: "https://boards.greenhouse.io/acme/jobs/101" }] });
      await start(hasLink);
      expect(held(hasLink, "resume")).toHaveLength(1);
      expect(bindCalls(hasLink)).toEqual([]);

      const nothing = await mounted({ jobs: [NO_LINK], fileShim: { keep: false } });
      await start(nothing);
      expect(held(nothing, "resume")).toEqual([]);
      expect(bindCalls(nothing)).toEqual([]);

      const refused = await mounted({ jobs: [NO_LINK], refusal: { status: 409, body: { error: "not live", code: "link-not-live" } } });
      await start(refused);
      expect(bindCalls(refused)).toEqual([]);

      const picked = await mounted({ jobs: [NO_LINK], local: { urlBindings: { [bindingKey(TAB_URL)]: "acme-ceo" } } });
      await start(picked);
      expect(held(picked, "resume")).toHaveLength(1);
      expect(bindCalls(picked)).toEqual([]);
    });

    it("a page matched only by the company name does not save", async () => {
      const env = await mounted({ jobs: [BY_COMPANY] });
      await start(env);
      expect(env.q("[data-role=job]")?.textContent ?? env.text()).toMatch(/company/i);
      expect(held(env, "resume")).toHaveLength(1);
      expect(bindCalls(env)).toEqual([]);
    });

    it("a tab that is not a web page never matches, so nothing is saved", async () => {
      const env = await mounted({ tabUrl: "about:blank", jobs: [NO_LINK] });
      expect(env.q("button[data-action=fill-attach]")).toBeNull();
      expect(bindCalls(env)).toEqual([]);
    });

    it("the save is asked once per job: a second attach on the same page, and on another URL of the job, does not bind again", async () => {
      const env = await mounted({ jobs: [NO_LINK] });
      await start(env);
      expect(bindCalls(env)).toHaveLength(1);
      emptyUploads(env); // a second click that attaches a file again
      await start(env);
      expect(held(env, "resume")).toHaveLength(1);
      expect(bindCalls(env)).toHaveLength(1);
      // another URL of the same job: the job list is re-read from the (stale) fake manager, which still shows no link
      emptyUploads(env);
      await goTo(env, STEP_2);
      await start(env);
      expect(held(env, "resume")).toHaveLength(1);
      expect(bindCalls(env)).toHaveLength(1);
    });

    it("a manager that kept an existing link (saved false) is not asked again, and the panel does not claim a save", async () => {
      const handlers = { "POST /api/ext/bind": () => json({ ok: true, saved: false, reason: "already-set" }) };
      const env = await mounted({ jobs: [NO_LINK], handlers });
      await start(env);
      expect(env.q("[data-role=link-not-saved]")).toBeNull();
      emptyUploads(env);
      await goTo(env, STEP_2);
      await start(env);
      expect(held(env, "resume")).toHaveLength(1);
      expect(bindCalls(env)).toHaveLength(1);
    });

    it("after a save the panel's own copy of the job has the link; after a kept link (saved false) it does not claim one", async () => {
      const saved = makeEnv({ html: FORM, jobs: [NO_LINK], handlers: { "POST /api/ext/file": upload() } });
      const savedApp = await saved.mount();
      await start(saved);
      expect(savedApp.state.match.job.apply_url).toBe(normalizeUrl(TAB_URL));
      expect(savedApp.state.jobs.find((j) => j.id === "acme-ceo").apply_url).toBe(normalizeUrl(TAB_URL));

      const kept = makeEnv({ html: FORM, jobs: [NO_LINK], handlers: { "POST /api/ext/file": upload(), "POST /api/ext/bind": () => json({ ok: true, saved: false, reason: "already-set" }) } });
      const keptApp = await kept.mount();
      await start(kept);
      expect(keptApp.state.match.job.apply_url).toBeNull();
    });

    it("a tab change between the attach and the save writes nothing", async () => {
      const env = await mounted({ jobs: [NO_LINK] });
      const set = env.session.set.bind(env.session);
      env.session.set = async (obj) => {
        await set(obj);
        if ("recordSnapshots" in obj && env.tab.url === TAB_URL) { // the snapshot is the last write before the save
          env.navigate("https://elsewhere.example.test/x");
          env.chrome.tabs.onUpdated.emit(11, { url: env.tab.url });
          await new Promise((resolve) => setTimeout(resolve, 20)); // the panel processes the move
        }
      };
      click(env.q("button[data-action=fill-attach]"));
      await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]")?.disabled ?? false).toBe(false));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(held(env, "resume")).toHaveLength(1); // the files went in before the move
      expect(bindCalls(env)).toEqual([]);
    });

    it("a failed save shows a muted line and never blocks the attach result", async () => {
      const env = await mounted({ jobs: [NO_LINK], handlers: { "POST /api/ext/bind": () => json({ error: "x" }, 502) } });
      await start(env);
      expect(env.q("[data-role=link-not-saved]").textContent).toBe("The application link was not saved; set it in the manager.");
      expect(env.q("[data-role=link-not-saved]").className).toContain("meta");
      expect(held(env, "resume")).toHaveLength(1);
      expect(env.q("[data-role=attach-done]").textContent).toBe("Not submitted. Review, then press Submit yourself.");
      expect(env.q("[data-role=attach-problem]")).toBeNull();
    });

    it("a failed save is tried again on the next attach (it is not remembered as saved)", async () => {
      const env = await mounted({ jobs: [NO_LINK], handlers: { "POST /api/ext/bind": () => json({ error: "x" }, 502) } });
      await start(env);
      emptyUploads(env);
      await start(env);
      expect(bindCalls(env)).toHaveLength(2);
    });

    it("a save refused because a Claude run holds the write lock says so, in its own words", async () => {
      const env = await mounted({ jobs: [NO_LINK], handlers: { "POST /api/ext/bind": () => json({ error: "A Claude run is working." }, 409) } });
      await start(env);
      expect(env.q("[data-role=link-not-saved]").textContent).toBe("The application link was not saved while Claude is working; set it in the manager later.");
      expect(env.q("[data-role=link-not-saved]").className).toContain("meta");
      expect(env.q("[data-role=attach-done]")).not.toBeNull();
    });

    it("a save the manager reports as not ok is also shown as not saved", async () => {
      const env = await mounted({ jobs: [NO_LINK], handlers: { "POST /api/ext/bind": () => json({ ok: false, validate: 2, lines: [] }) } });
      await start(env);
      expect(env.q("[data-role=link-not-saved]").textContent).toBe("The application link was not saved; set it in the manager.");
    });
  });

  it("says so when the step has no resume or cover letter field", async () => {
    const html = "<!doctype html><body><form><label>First name <input name='first'></label></form></body>";
    const env = makeEnv({ html, jobs: [TAILORED], handlers: { "POST /api/ext/file": upload() } });
    await env.mount();
    await start(env);
    expect(fileCalls(env)).toEqual([]);
    expect(env.q("[data-role=attach-none]").textContent).toMatch(/no resume or cover letter/i);
    expect(env.pageValue("first")).toBe("Jordan");
  });

  it("a page that keeps nothing reports the file as not attached, not as done", async () => {
    const env = await mounted({ fileShim: { keep: false } });
    await start(env);
    expect(env.q("[data-role=attach-attached]")).toBeNull();
    expect(reviewLabels(env).join(" ")).toMatch(/Resume\/CV.*did not keep/);
  });

  it("a drop-only dropzone gets one drop, and an unverifiable one is listed for a look by eye", async () => {
    const html = FORM.replace('<div><label for="resume">', '<div class="dropzone"><label for="resume">');
    const env = makeEnv({ html, jobs: [TAILORED], handlers: { "POST /api/ext/file": upload() }, fileShim: { keep: false } });
    await env.mount();
    await start(env);
    expect(reviewLabels(env).join(" ")).toMatch(/Resume\/CV.*check that the page shows/i);
  });

  it("never clicks, submits or sends a key; the only events are input, change, blur, focusout and the drop sequence", async () => {
    const env = await mounted();
    const watcher = watchPage(env.page.window);
    const trap = vi.fn();
    for (const type of ["click", "submit", "keydown", "keyup", "keypress"]) doc(env).addEventListener(type, trap, true);
    await start(env);
    expect(watcher.forbidden).toEqual([]);
    expect(trap).not.toHaveBeenCalled();
    const allowed = new Set(["input", "change", "blur", "focusout", "dragenter", "dragover", "drop"]);
    expect(watcher.types.filter((t) => !allowed.has(t))).toEqual([]);
    expect(watcher.types).toContain("change");
    watcher.restore();
  });

  it("the page's submit button is never pressed and the consent box is never ticked", async () => {
    const env = await mounted();
    const submitted = vi.fn();
    doc(env).querySelector("form").addEventListener("submit", submitted);
    await start(env);
    expect(submitted).not.toHaveBeenCalled();
    expect(doc(env).querySelector("[name=consent]").checked).toBe(false);
  });

  // The plan below is what a faulty server could send: "fill" for the real consent checkbox and the real photo upload, and
  // a salary figure on a copy-only item. The real page script decides; nothing here mocks its refusal.
  it("a plan that says fill for the consent checkbox does not tick it, and a copy-only salary is not written", async () => {
    const planSpec = {
      "First name": { action: "fill", key: "first-name", value: "Jordan" },
      "I agree to the privacy notice": { action: "fill", key: "consent", value: "true" },
      Photo: { action: "fill", key: "photo", value: "x" },
      "Expected salary": { action: "copy", key: "salary-expectation", value: "250000" },
    };
    const env = await mounted({ planSpec });
    await start(env);
    const consent = doc(env).querySelector("[name=consent]");
    expect(consent.checked).toBe(false);
    expect(consent.value).toBe("on");
    expect(env.pageValue("salary")).toBe("");
    expect(held(env, "photo")).toEqual([]);
    expect(env.qa("[data-role=filled] li").map((li) => li.textContent)).toEqual(["First name"]);
    expect(env.qa("[data-role=skipped] li").map((li) => li.textContent).join(" ")).toMatch(/privacy notice: widget "checkbox" is never autofilled/);
  });

  it("a tab switch before the files are placed stops the action and attaches nothing", async () => {
    const env = await mounted();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      const out = await execute(injection);
      if (injection.func && /fileInfo/.test(String(injection.func))) {
        env.tab.url = "https://elsewhere.example.test/x";
        env.chrome.tabs.onUpdated.emit(11, { url: env.tab.url });
      }
      return out;
    });
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=tab-changed]")).not.toBeNull());
    expect(held(env, "resume")).toEqual([]);
    expect(held(env, "cover")).toEqual([]);
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
    expect(env.pageValue("first")).toBe("");
  });

  it("renders server refusal text as text, never as markup", async () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    const env = await mounted({ refusal: { status: 409, body: { error: evil, code: "link-not-live" } } });
    await start(env);
    expect(env.root.querySelector("img")).toBeNull();
    expect(env.q("[data-role=attach-refusal]").textContent).toContain(evil);
    expect(window.__pwned).toBeUndefined();
  });
});
