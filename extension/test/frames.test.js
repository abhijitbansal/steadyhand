// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { countFormFields, listEmbeddedFrames, pickFormFrame } from "../src/frames.js";
import { createPage } from "../src/page.js";
import { makeEnv } from "./panel-env.js";

const top = (iframes) => `<!doctype html><body><p>Open role</p>${iframes}</body>`;
const COMEET = "https://www.comeet.co/jobs/B1.002/2A.478/apply";
const FORM = '<!doctype html><body><form><label>First name <input name="firstName"></label><label>Email <input type="email" name="email"></label><label>Phone <input name="phone"></label></form></body>';

describe("listEmbeddedFrames", () => {
  it("lists a 600 x 800 comeet.co iframe as a known ATS host", async () => {
    const env = makeEnv({ html: top(`<iframe src="${COMEET}"></iframe>`) });
    expect(await listEmbeddedFrames(env.chrome, 11)).toEqual([{ origin: "https://www.comeet.co", host: "www.comeet.co", known: true }]);
  });

  it("lists a large iframe on an unknown host as not known", async () => {
    const env = makeEnv({ html: top('<iframe src="https://forms.example.test/apply/1"></iframe>') });
    expect(await listEmbeddedFrames(env.chrome, 11)).toEqual([{ origin: "https://forms.example.test", host: "forms.example.test", known: false }]);
  });

  it.each([
    ["a captcha-sized 302 x 78 frame", '<iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>', { "google.com": [302, 78] }],
    ["an http frame", '<iframe src="http://www.comeet.co/apply"></iframe>', {}],
    ["a display:none frame", `<iframe src="${COMEET}" style="display:none"></iframe>`, {}],
    ["a visibility:hidden frame", `<iframe src="${COMEET}" style="visibility:hidden"></iframe>`, {}],
    ["a linkedin.com frame", '<iframe src="https://www.linkedin.com/embed/apply"></iframe>', {}],
    ["a licdn.com frame", '<iframe src="https://static.licdn.com/apply"></iframe>', {}],
    ["a frame with no address", "<iframe></iframe>", {}],
  ])("does not list %s", async (_name, markup, frameSizes) => {
    const env = makeEnv({ html: top(markup), frameSizes });
    expect(await listEmbeddedFrames(env.chrome, 11)).toEqual([]);
  });

  it("lists one entry per origin, and only the large ones of several", async () => {
    const env = makeEnv({
      html: top(`<iframe src="${COMEET}"></iframe><iframe src="https://www.comeet.co/other"></iframe><iframe src="https://ads.example.test/slot"></iframe>`),
      frameSizes: { "ads.example.test": [300, 250] },
    });
    expect((await listEmbeddedFrames(env.chrome, 11)).map((f) => f.host)).toEqual(["www.comeet.co"]);
  });

  it("answers nothing on a LinkedIn page, by the page's own address", async () => {
    const env = makeEnv({ tabUrl: "https://www.linkedin.com/jobs/view/1", html: top(`<iframe src="${COMEET}"></iframe>`) });
    expect(await listEmbeddedFrames(env.chrome, 11)).toEqual([]);
  });

  it("reads the top frame only and injects no file", async () => {
    const env = makeEnv({ html: top(`<iframe src="${COMEET}"></iframe>`) });
    await listEmbeddedFrames(env.chrome, 11);
    expect(env.scripts).toHaveLength(1);
    expect(env.scripts[0].target).toEqual({ tabId: 11, frameIds: [0] });
    expect(env.scripts[0].files).toBeUndefined();
    expect(env.scripts[0].func.toString()).not.toMatch(/click|dispatchEvent|submit|\.value\s*=/);
  });
});

describe("pickFormFrame", () => {
  const A = "https://www.comeet.co";
  const B = "https://hidden.example.test";
  it("is the listed candidate frame with the most fields", () => {
    expect(pickFormFrame([{ frameId: 0, count: 1, origin: "https://x.test" }, { frameId: 7, count: 8, origin: A }], [A])).toBe(7);
  });
  it("is the top frame on a tie", () => {
    expect(pickFormFrame([{ frameId: 0, count: 3, origin: "https://x.test" }, { frameId: 7, count: 3, origin: A }], [A])).toBe(0);
  });
  it("is the top frame when no frame has a field, or nothing was counted", () => {
    expect(pickFormFrame([{ frameId: 0, count: 0, origin: "" }, { frameId: 7, count: 0, origin: A }], [A])).toBe(0);
    expect(pickFormFrame([], [A])).toBe(0);
  });
  it("is the top frame when it has the most", () => {
    expect(pickFormFrame([{ frameId: 0, count: 9, origin: "" }, { frameId: 7, count: 2, origin: A }], [A])).toBe(0);
  });
  it("never picks a frame whose origin is not a listed candidate, even with the most fields", () => {
    const counts = [{ frameId: 0, count: 1, origin: "https://x.test" }, { frameId: 7, count: 3, origin: A }, { frameId: 9, count: 40, origin: B }];
    expect(pickFormFrame(counts, [A])).toBe(7);
    expect(pickFormFrame(counts, [])).toBe(0);
    expect(pickFormFrame(counts)).toBe(0); // no list: only the top frame
  });
  it("the top frame is judged too when a candidate frame ties with an unlisted one", () => {
    expect(pickFormFrame([{ frameId: 0, count: 0, origin: "" }, { frameId: 7, count: 5, origin: A }, { frameId: 9, count: 5, origin: B }], [A])).toBe(7);
  });
});

describe("countFormFields", () => {
  const withFrame = (extra = {}) => makeEnv({ html: top(`<iframe src="${COMEET}"></iframe>`), frames: [{ frameId: 7, url: COMEET, html: FORM }], ...extra });

  it("injects the page files into every frame it may read, then counts the fields of each", async () => {
    const env = withFrame({ hasAccess: true });
    expect(await countFormFields(env.chrome, 11)).toEqual([{ frameId: 0, count: 0, origin: "https://boards.greenhouse.io" }, { frameId: 7, count: 3, origin: "https://www.comeet.co" }]);
    expect(env.scripts[0].target).toEqual({ tabId: 11, allFrames: true });
    expect(env.scripts[0].files).toEqual(["src/dom.js", "src/question.js", "src/labels.js", "src/fill.js", "src/press.js", "src/combo.js", "src/attach.js"]);
  });

  it("skips a frame the extension holds no access to (Chrome skips it too)", async () => {
    const env = withFrame();
    expect(await countFormFields(env.chrome, 11)).toEqual([{ frameId: 0, count: 0, origin: "https://boards.greenhouse.io" }]);
  });

  it("counts 0 in a frame that reports a hidden page or a tiny viewport, and keeps counting the top frame whatever it reports", async () => {
    const env = withFrame({ hasAccess: true });
    const frame = env.frameDocs.get(7).dom.window;
    Object.defineProperty(frame.document, "visibilityState", { value: "hidden", configurable: true });
    expect((await countFormFields(env.chrome, 11)).find((entry) => entry.frameId === 7).count).toBe(0);
    Object.defineProperty(frame.document, "visibilityState", { value: "visible", configurable: true });
    expect((await countFormFields(env.chrome, 11)).find((entry) => entry.frameId === 7).count).toBe(3);
    Object.defineProperty(frame, "innerHeight", { value: 0, configurable: true });
    expect((await countFormFields(env.chrome, 11)).find((entry) => entry.frameId === 7).count).toBe(0);
    Object.defineProperty(frame, "innerHeight", { value: 768, configurable: true });
    Object.defineProperty(frame, "innerWidth", { value: 40, configurable: true });
    expect((await countFormFields(env.chrome, 11)).find((entry) => entry.frameId === 7).count).toBe(0);
  });

  it("counts 0 in a LinkedIn frame, by the frame's own address", async () => {
    const env = makeEnv({
      html: top(""), hasAccess: true,
      frames: [{ frameId: 7, url: "https://www.linkedin.com/embed/apply", html: FORM }],
    });
    expect(await countFormFields(env.chrome, 11)).toEqual([{ frameId: 0, count: 0, origin: "https://boards.greenhouse.io" }, { frameId: 7, count: 0, origin: "https://www.linkedin.com" }]);
  });
});

describe("createPage with a frame id", () => {
  it("every injection of the page object targets that frame", async () => {
    const env = makeEnv({ html: top(`<iframe src="${COMEET}"></iframe>`), frames: [{ frameId: 7, url: COMEET, html: FORM }], hasAccess: true });
    const page = createPage(env.chrome, { id: 11, url: "https://example.test/posting" }, { frameId: 7 });
    const fields = await page.scan();
    expect(fields.map((f) => f.label)).toEqual(["First name", "Email", "Phone"]);
    expect(env.scripts.length).toBeGreaterThan(1);
    for (const call of env.scripts) expect(call.target).toEqual({ tabId: 11, frameIds: [7] });
  });

  it("the default is the top frame", async () => {
    const env = makeEnv({ hasAccess: true });
    await createPage(env.chrome, { id: 11, url: "https://example.test/posting" }).scan();
    for (const call of env.scripts) expect(call.target).toEqual({ tabId: 11, frameIds: [0] });
  });

  it("a frame the extension may not read is said so and the top origin is not asked for", async () => {
    const env = makeEnv({ html: top(`<iframe src="${COMEET}"></iframe>`), frames: [{ frameId: 7, url: COMEET, html: FORM }] });
    const page = createPage(env.chrome, { id: 11, url: "https://example.test/posting" }, { frameId: 7 });
    await expect(page.scan()).rejects.toThrow(/embedded from a site the extension may not read/);
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
  });
});
