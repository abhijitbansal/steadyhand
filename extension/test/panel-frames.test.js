// @vitest-environment jsdom
// The Acme page: the posting holds no field, the application form lives in a cross-origin iframe (Comeet). Fill, attach, read back and
// watch all work in that frame; the job match and the saved link stay on the posting's address.
import { describe, expect, it, vi } from "vitest";
import { LINKEDIN_TEXT } from "../src/fill-actions.js";
import { click, json, makeEnv, setChecked } from "./panel-env.js";
import { RESUME, TAILORED, banner, bytes, recordCalls, watcher } from "./watch-env.js";

const COMEET = "https://www.comeet.co/jobs/B1.002/2A.478/apply";
const VI_TOP = `<!doctype html><body><h1>Director</h1><iframe src="${COMEET}"></iframe></body>`;
const VI_FRAME = `<!doctype html><body><form>
  <label>First name <input name="firstName"></label>
  <label>Email <input type="email" name="email"></label>
  <div><label for="cv">Resume *</label><input type="file" id="cv" name="cv" accept=".pdf,.doc"></div>
  <label>Personal note <textarea name="note"></textarea></label>
</form></body>`;
const FRAME = { frameId: 7, url: COMEET, html: VI_FRAME };
const BY_LISTING = { ...TAILORED, apply_url: null, urls: ["https://boards.greenhouse.io/acme/jobs/101"] };

async function viPanel(options = {}) {
  const env = makeEnv({
    html: VI_TOP, frames: [FRAME], jobs: [options.job ?? TAILORED], grantOnRequest: true, ...options,
    handlers: { "POST /api/ext/file": bytes, ...(options.handlers ?? {}) },
  });
  env.app = await env.mount();
  return env;
}
const fillAttach = async (env) => {
  click(env.q("button[data-action=fill-attach]"));
  await vi.waitFor(() => expect(env.q("[data-role=attach-done], [data-role=attach-stopped]")).not.toBeNull());
  await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
};
const frameDoc = (env, id = 7) => env.frameDocs.get(id).dom.window.document;

describe("Fill and attach on a page whose form is in an iframe on a known ATS host", () => {
  it("asks for that origin once, in the click, fills the frame's fields and attaches the resume there", async () => {
    const env = await viPanel();
    await fillAttach(env);
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1);
    expect(env.chrome.permissions.request).toHaveBeenCalledWith({ origins: ["https://www.comeet.co/*"] });
    expect(env.pageValue("firstName", 7)).toBe("Jordan");
    expect(env.pageValue("email", 7)).toBe("a@example.test");
    expect(env.shims.get(7).filesOf(frameDoc(env).getElementById("cv")).map((f) => f.name)).toEqual([RESUME]);
    expect(env.app.state.fill.frameId).toBe(7);
  });

  it("writes nothing into the posting's own document", async () => {
    const env = await viPanel();
    await fillAttach(env);
    expect(env.page.window.document.querySelector("[data-jf-id]")).toBeNull(); // the scan did not even tag the top frame
  });

  it("every injection after the frame was found targets that frame, and the files are injected into every readable frame once", async () => {
    const env = await viPanel();
    await fillAttach(env);
    const writes = env.scripts.filter((call) => call.func && /applyPlan|applyAll|attachFile/.test(String(call.func)));
    expect(writes.length).toBeGreaterThan(0);
    for (const call of writes) expect(call.target).toEqual({ tabId: 11, frameIds: [7] });
    expect(env.scripts.filter((call) => call.target.allFrames).length).toBeGreaterThan(0);
  });

  it("the Review note that forms in iframes stay manual is gone", async () => {
    const env = await viPanel({ html: "<!doctype html><body><p>Nothing here</p></body>", frames: [] });
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.q("[data-role=few-fields]")).not.toBeNull());
    expect(env.q("[data-role=few-fields]").textContent).not.toMatch(/stay manual/i);
    expect(env.q("[data-role=review-section]").textContent).not.toMatch(/iframes stay manual/i);
  });

  it("Scan page also finds the frame, with the same single request", async () => {
    const env = await viPanel();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1);
    expect(env.qa("[data-role=plan-row]").map((row) => row.dataset.label)).toContain("First name");
    expect(env.app.state.fill.frameId).toBe(7);
  });

  it("a scan that finds the form back in the top frame resets the frame to 0", async () => {
    const env = await viPanel();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.app.state.fill.frameId).toBe(7));
    env.frameDocs.get(7).dom.window.document.body.replaceChildren(); // the frame's form is gone
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.app.state.fill.scanned).toBe(true));
    await vi.waitFor(() => expect(env.app.state.fill.busy).toBe(false));
    expect(env.app.state.fill.frameId).toBe(0);
  });
});

describe("which readable frame is the form", () => {
  const HIDDEN = "https://hidden.example.test/x";
  const BIG = `<!doctype html><body><form>${Array.from({ length: 12 }, (_, i) => `<label>Question ${i} <input name="q${i}"></label>`).join("")}</form></body>`;

  it("a readable frame the posting does not list as a candidate is never the form, even with more fields", async () => {
    const env = await viPanel({
      html: `<!doctype html><body><h1>Director</h1><iframe src="${COMEET}"></iframe><iframe src="${HIDDEN}" style="display:none"></iframe></body>`,
      frames: [FRAME, { frameId: 9, url: HIDDEN, html: BIG }],
      hasAccess: true, // every frame is readable: only the candidate list may decide
    });
    await fillAttach(env);
    expect(env.app.state.fill.frameId).toBe(7);
    expect(env.pageValue("firstName", 7)).toBe("Jordan");
    expect(env.pageValue("q0", 9)).toBe("");
  });

  it("a frame that is not an iframe of the posting at all (a hidden one) is not the form either", async () => {
    const env = await viPanel({ html: VI_TOP, frames: [FRAME, { frameId: 9, url: HIDDEN, html: BIG }], hasAccess: true });
    await fillAttach(env);
    expect(env.app.state.fill.frameId).toBe(7);
  });

  it("a listed candidate that reports a tiny viewport from inside is skipped", async () => {
    const env = await viPanel({ frames: [FRAME], hasAccess: true });
    Object.defineProperty(frameDoc(env).defaultView, "innerHeight", { value: 0, configurable: true });
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.app.state.fill.scanTried).toBe(true));
    await vi.waitFor(() => expect(env.app.state.fill.busy).toBe(false));
    expect(env.app.state.fill.frameId).toBe(0);
  });
});

describe("asking Chrome for the embedded frames' origins", () => {
  const LEVER = "https://jobs.lever.co/acme/1/apply";
  const TWO = `<!doctype html><body><iframe src="${COMEET}"></iframe><iframe src="${LEVER}"></iframe></body>`;

  it("two known ATS frames are requested in a single call", async () => {
    const env = await viPanel({ html: TWO, frames: [FRAME, { frameId: 8, url: LEVER, html: "<!doctype html><body><form><label>Email <input name=email2></label></form></body>" }] });
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.app.state.fill.scanTried).toBe(true));
    await vi.waitFor(() => expect(env.app.state.fill.busy).toBe(false));
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1);
    expect(env.chrome.permissions.request.mock.calls[0][0].origins.sort()).toEqual(["https://jobs.lever.co/*", "https://www.comeet.co/*"]);
  });

  it("an origin that is already granted is not asked for again", async () => {
    const env = await viPanel({ html: TWO, frames: [FRAME, { frameId: 8, url: LEVER, html: "<!doctype html><body><form></form></body>" }] });
    env.chrome.permissions.contains.mockImplementation(async (query) => query.origins.every((o) => o === "https://jobs.lever.co/*") || (env.chrome.permissions.request.mock.calls.flatMap((c) => c[0].origins).includes(query.origins[0])));
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.app.state.fill.scanTried).toBe(true));
    await vi.waitFor(() => expect(env.app.state.fill.busy).toBe(false));
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1);
    expect(env.chrome.permissions.request).toHaveBeenCalledWith({ origins: ["https://www.comeet.co/*"] });
  });

  it("when the page itself needs a grant first, a frame request that Chrome refuses for a lost click leaves the Allow button right away", async () => {
    const env = await viPanel({ topNeedsGrant: true });
    // the first request (the page's own origin) is granted; the second (the frame's) rejects as Chrome does after the click's activation is spent
    const granted = env.chrome.permissions.request.getMockImplementation();
    env.chrome.permissions.request.mockImplementationOnce(granted);
    env.chrome.permissions.request.mockImplementationOnce(async () => { throw new Error("This function must be called during a user gesture"); });
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.app.state.fill.scanTried).toBe(true));
    await vi.waitFor(() => expect(env.app.state.fill.busy).toBe(false));
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(2);
    expect(env.q("[data-role=embedded-frames]").textContent).toContain("www.comeet.co");
    expect(env.q("[data-action=allow-frame]").textContent).toBe("Allow www.comeet.co");
    expect(env.q("[data-role=fill-error]")).toBeNull();
  });
});

describe("a large frame on a host that is not on the ATS list", () => {
  const UNKNOWN = "https://forms.example.test/apply/1";
  const unknown = (options = {}) => viPanel({ html: `<!doctype html><body><iframe src="${UNKNOWN}"></iframe></body>`, frames: [{ frameId: 9, url: UNKNOWN, html: VI_FRAME }], ...options });

  it("is never requested by Fill and attach; the panel offers an Allow button for it", async () => {
    const env = await unknown();
    await fillAttach(env);
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    expect(env.q("[data-role=embedded-frames]").textContent).toContain("This page embeds a form from forms.example.test");
    expect(env.q("[data-action=allow-frame]").textContent).toBe("Allow forms.example.test");
    expect(env.pageValue("firstName", 9)).toBe("");
  });

  it("the Allow click requests that origin and scans again", async () => {
    const env = await unknown();
    await fillAttach(env);
    click(env.q("[data-action=allow-frame]"));
    await vi.waitFor(() => expect(env.chrome.permissions.request).toHaveBeenCalledWith({ origins: ["https://forms.example.test/*"] }));
    await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1);
    expect(env.app.state.fill.frameId).toBe(9);
    expect(env.q("[data-role=embedded-frames]")).toBeNull();
  });

  it("an Allow that Chrome refuses says so and leaves the frame unread", async () => {
    const env = await unknown({ grantOnRequest: false });
    await fillAttach(env);
    click(env.q("[data-action=allow-frame]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    expect(env.q("[data-role=fill-error]").textContent).toContain("forms.example.test");
    expect(env.app.state.fill.frameId).toBe(0);
  });

  it("a captcha-sized frame next to the form is neither requested nor offered", async () => {
    const env = await viPanel({
      html: `<!doctype html><body><iframe src="${COMEET}"></iframe><iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe></body>`,
      frameSizes: { "google.com": [302, 78] },
    });
    await fillAttach(env);
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1);
    expect(env.q("[data-role=embedded-frames]")).toBeNull();
  });
});

describe("a LinkedIn page with an ATS frame", () => {
  it("requests, fills and attaches nothing", async () => {
    const env = await viPanel({ tabUrl: "https://www.linkedin.com/jobs/view/123", job: { ...TAILORED, apply_url: "https://www.linkedin.com/jobs/view/123" } });
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-stopped]")).not.toBeNull());
    expect(env.q("[data-role=attach-stopped]").textContent).toBe(LINKEDIN_TEXT);
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    expect(env.scripts).toEqual([]);
    expect(env.pageValue("firstName", 7)).toBe("");
  });
});

describe("Mark applied and the application link with the form in a frame", () => {
  it("reads the frame's fields back; the saved link and the form address stay the posting's", async () => {
    const env = await viPanel({ job: BY_LISTING });
    await fillAttach(env);
    env.typeInPage("note", "Hello from the frame.", 7);
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    const body = recordCalls(env)[0].body;
    const byLabel = Object.fromEntries(body.fields.map((r) => [r.label, r]));
    expect(byLabel["First name"]).toMatchObject({ value: "Jordan", source: "bank", read_back: true });
    expect(byLabel["Personal note"]).toMatchObject({ value: "Hello from the frame.", source: "user", read_back: true });
    expect(body.form_url).toBe("https://boards.greenhouse.io/acme/jobs/101");
    expect(env.callsTo("/api/ext/bind")[0].body.url).toBe("https://boards.greenhouse.io/acme/jobs/101");
  });
});

describe("the submission watch on a frame", () => {
  it("is started on the form frame, polls that frame's text where its own origin was granted, and records nothing by itself", async () => {
    const env = await viPanel();
    await fillAttach(env);
    expect(watcher(env)).toMatchObject({ frameId: 7, frameOrigin: "https://www.comeet.co" });
    const before = env.scripts.length;
    frameDoc(env).body.textContent = "Thank you for applying! We have received your application.";
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
    for (const call of env.scripts.slice(before)) {
      expect(call.files).toBeUndefined(); // the poll injects nothing
      expect(call.target).toEqual({ tabId: 11, frameIds: [7] });
    }
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1); // the Fill and attach click's own; the poll asks for nothing
    expect(recordCalls(env)).toEqual([]);
  });

  const THANKS = "Thank you for applying! We have received your application.";

  it("also reads the top frame where its origin was granted: a thank-you page in the top document raises the banner when the form frame is gone", async () => {
    const env = await viPanel({ hasAccess: true });
    await fillAttach(env);
    expect(watcher(env)).toMatchObject({ frameId: 7 });
    env.frameDocs.delete(7); // the form's iframe is removed after Submit
    env.page.window.document.body.textContent = THANKS;
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
    expect(recordCalls(env)).toEqual([]); // detection alone never records
  });

  it("reads both: the top frame's own text and the form frame's, each where granted", async () => {
    const env = await viPanel({ hasAccess: true });
    await fillAttach(env);
    const before = env.scripts.length;
    await env.tick();
    const targets = env.scripts.slice(before).map((call) => call.target.frameIds[0]);
    expect([...new Set(targets)].sort()).toEqual([0, 7]);
  });

  it("a form frame that is gone does not hide the top frame's text, and the top frame text already there at the start is no news", async () => {
    const env = await viPanel({ hasAccess: true, html: `<!doctype html><body><h1>Director</h1><p>${THANKS}</p><iframe src="${COMEET}"></iframe></body>` });
    await fillAttach(env);
    env.frameDocs.delete(7);
    await env.tick();
    await env.tick();
    expect(banner(env)).toBeNull(); // the phrase was on the posting before the fill: baseline
  });

  it("does not read the top frame where only the form frame's origin was granted", async () => {
    const env = await viPanel();
    await fillAttach(env);
    const before = env.scripts.length;
    env.page.window.document.body.textContent = THANKS;
    await env.tick();
    for (const call of env.scripts.slice(before)) expect(call.target.frameIds).toEqual([7]);
    expect(banner(env)).toBeNull();
  });

  it("Not now keeps a top-frame thank-you page quiet", async () => {
    const env = await viPanel({ hasAccess: true });
    await fillAttach(env);
    env.frameDocs.delete(7);
    env.page.window.document.body.textContent = THANKS;
    await env.tick();
    await vi.waitFor(() => expect(banner(env)).not.toBeNull());
    click(env.q("button[data-action=dismiss-watch]"));
    await vi.waitFor(() => expect(banner(env)).toBeNull());
    await env.tick();
    await env.tick();
    expect(banner(env)).toBeNull();
  });

  it("a watch on the top frame has no frame id or origin stored", async () => {
    const env = makeEnv({ html: "<!doctype html><body><label>First name <input name=first></label></body>", jobs: [TAILORED], handlers: { "POST /api/ext/file": bytes, "POST /api/ext/jobs": () => json({ jobs: [TAILORED] }) } });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(watcher(env)).toBeTruthy());
    expect(watcher(env).frameId ?? 0).toBe(0);
    expect(watcher(env).frameOrigin ?? "").toBe("");
  });
});
