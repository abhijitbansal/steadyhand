import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { installFileShim, watchPage } from "./file-shim.js";
import { loadPage } from "./helpers.js";
import { LINKEDIN_HOSTS, NOT_LINKEDIN_HOSTS } from "./linkedin-hosts.js";
import { COVER_NAME, RESUME_NAME } from "../src/attach-slots.js";

// Page-script hardening from the S3 security review: a replaced input node, a hidden honeypot, the dropzone word match,
// accept="*/*", LinkedIn and the upload name rules. The base behaviour is in attach.test.js.

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const b64 = (text) => Buffer.from(text).toString("base64");
const spec = (name, label, over = {}) => ({ name, label, type: name.endsWith(".pdf") ? "application/pdf" : "text/plain", base64: b64("content of " + name), ...over });

const FORM = `<!doctype html><body><form>
  <div class="field"><label for="resume">Resume/CV</label><input type="file" id="resume" name="resume" accept=".pdf,.doc,.docx"></div>
  <div class="field"><label for="cover">Cover Letter</label><input type="file" id="cover" name="cover_letter" accept="application/pdf,text/plain"></div>
</form></body>`;

function setup(html = FORM, shimOptions, url) {
  const page = loadPage(html, url ? { url } : undefined);
  const shim = installFileShim(page.win, shimOptions);
  const fields = page.jf.scanForm(page.doc);
  const field = (label) => fields.find((f) => f.label === label);
  const input = (id) => page.doc.getElementById(id);
  return { ...page, shim, fields, field, input };
}

describe("replaced input nodes", () => {
  const replaceOnChange = (doc, make) => doc.getElementById("resume").addEventListener("change", (event) => {
    const old = event.target;
    const next = make(old);
    if (next) old.replaceWith(next);
    else old.remove();
  });
  const fresh = (doc) => {
    const next = doc.createElement("input");
    next.type = "file";
    next.id = "resume";
    next.name = "resume";
    return next;
  };

  it("a page that swaps in a fresh, empty input after the change event is not an attach", () => {
    const { jf, doc, field } = setup();
    replaceOnChange(doc, () => fresh(doc));
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "not-kept" });
  });

  it("a page that removes the input is reported as replaced, not as attached", () => {
    const { jf, doc, field } = setup();
    replaceOnChange(doc, () => null);
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "replaced" });
  });

  it("reads the live node: a replacement that holds the file counts, found by its id", () => {
    const { jf, doc, field, win } = setup();
    replaceOnChange(doc, () => {
      const next = fresh(doc);
      next.files = [new win.File(["x"], RESUME)];
      return next;
    });
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: true, name: RESUME, via: "input" });
  });

  it("finds a replacement by name when it has no id; two candidates by name are not guessed", () => {
    const html = FORM.replace('id="resume" name="resume"', 'id="resume" name="resume_file"');
    const one = setup(html);
    one.input("resume").addEventListener("change", (event) => {
      const next = one.doc.createElement("input");
      next.type = "file";
      next.name = "resume_file";
      next.files = [new one.win.File(["x"], RESUME)];
      event.target.replaceWith(next);
    });
    expect(one.jf.attachFile(one.doc, one.field("Resume/CV").id, spec(RESUME, "Resume/CV")).ok).toBe(true);

    const two = setup(html);
    two.input("resume").addEventListener("change", (event) => {
      for (let i = 0; i < 2; i += 1) {
        const next = two.doc.createElement("input");
        next.type = "file";
        next.name = "resume_file";
        next.files = [new two.win.File(["x"], RESUME)];
        event.target.before(next);
      }
      event.target.remove();
    });
    expect(two.jf.attachFile(two.doc, two.field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "replaced" });
  });
});

describe("a node swapped in while attaching is checked like the one that was scanned", () => {
  // The page replaces the input in its change handler and the upload widget swallows files.assign, so attach.js goes on to
  // drop the file on the dropzone of the node that is in the page now. That node gets the same checks as the original
  // (disabled, hidden with no twin, same field, already has a file, accept) before anything is dropped on it.
  const DZ = FORM.replace('<div class="field"><label for="resume">', '<div class="field dropzone"><label for="resume">');
  const swapIn = (make) => {
    const page = setup(DZ, { keep: false });
    const watcher = watchPage(page.win);
    page.input("resume").addEventListener("change", (event) => event.target.replaceWith(make(page)));
    return { ...page, watcher, run: () => page.jf.attachFile(page.doc, page.field("Resume/CV").id, spec(RESUME, "Resume/CV")) };
  };
  const fresh = (page, set = {}) => {
    const next = page.doc.createElement("input");
    next.type = "file";
    next.id = "resume";
    next.name = "resume";
    next.setAttribute("accept", ".pdf");
    for (const [key, value] of Object.entries(set)) next.setAttribute(key, value);
    return next;
  };
  const dropped = (watcher) => watcher.types.includes("drop");

  it.each([
    ["a disabled replacement", (page) => fresh(page, { disabled: "" }), "disabled"],
    ["a replacement that does not accept the file", (page) => fresh(page, { accept: ".docx" }), "not-accepted"],
    ["a replacement the page re-used for another question", (page) => fresh(page, { id: "other", name: "resume", "aria-label": "Writing sample" }), "stale-field"],
    ["a replacement that already holds a different file", (page) => {
      const next = fresh(page);
      Object.defineProperty(next, "files", { value: [new page.win.File(["x"], "other.pdf")] });
      return next;
    }, "has-file"],
    ["a hidden replacement in a hidden dropzone with nothing visible for it", (page) => {
      const zone = page.doc.createElement("div");
      zone.className = "dropzone";
      zone.style.display = "none";
      zone.append(fresh(page, { id: "decoy", style: "display:none" })); // another id: the visible <label for="resume"> is not its twin
      page.doc.body.append(zone);
      return page.doc.createComment("moved");
    }, "hidden-field"],
  ])("%s: nothing is dropped on it", (_name, make, reason) => {
    const { run, watcher } = swapIn(make);
    expect(run()).toEqual({ ok: false, reason });
    expect(dropped(watcher)).toBe(false);
  });

  it("a replacement that passes every check still gets the drop (the control for the cases above)", () => {
    const { run, watcher } = swapIn((page) => fresh(page));
    expect(run()).toEqual({ ok: false, reason: "drop-unverified" });
    expect(dropped(watcher)).toBe(true);
  });
});

describe("hidden upload fields with no visible twin", () => {
  const HIDDEN = FORM.replace(
    '<div class="field"><label for="resume">Resume/CV</label><input type="file" id="resume" name="resume" accept=".pdf,.doc,.docx"></div>',
    '<input type="file" id="resume" name="resume" aria-label="Resume" style="display:none" accept=".pdf,.doc,.docx">',
  );

  it("fileInfo flags it, and attachFile refuses it (a honeypot is not a resume field)", () => {
    const { jf, doc, input, fields, shim } = setup(HIDDEN);
    const field = fields.find((f) => f.label === "Resume");
    expect(jf.fileInfo(doc, [field.id])[field.id].hiddenNoTwin).toBe(true);
    expect(jf.attachFile(doc, field.id, spec(RESUME, "Resume"))).toEqual({ ok: false, reason: "hidden-field" });
    expect(shim.filesOf(input("resume"))).toEqual([]);
  });

  it("a hidden input with a visible label is a real, styled-away field", () => {
    const { jf, doc, field } = setup(FORM.replace('<input type="file" id="resume"', '<input type="file" style="display:none" id="resume"'));
    expect(jf.fileInfo(doc, [field("Resume/CV").id])[field("Resume/CV").id].hiddenNoTwin).toBe(false);
  });

  it("a hidden input inside a visible dropzone is a real field too", () => {
    const html = HIDDEN.replace('<input type="file" id="resume"', '<div class="dropzone"><input type="file" id="resume"').replace('accept=".pdf,.doc,.docx">', 'accept=".pdf,.doc,.docx"></div>');
    const { jf, doc, fields } = setup(html);
    const found = fields.find((x) => x.label === "Resume");
    expect(jf.fileInfo(doc, [found.id])[found.id].hiddenNoTwin).toBe(false);
  });

  it("a label that is itself hidden is no twin", () => {
    const html = FORM.replace('<input type="file" id="resume"', '<input type="file" style="display:none" id="resume"').replace('<label for="resume">', '<label for="resume" style="display:none">');
    const { jf, doc, fields } = setup(html);
    const found = fields.find((x) => x.label === "Resume/CV");
    expect(jf.fileInfo(doc, [found.id])[found.id].hiddenNoTwin).toBe(true);
  });

  it("a visible input is never flagged", () => {
    const { jf, doc, field } = setup();
    expect(jf.fileInfo(doc, [field("Resume/CV").id])[field("Resume/CV").id].hiddenNoTwin).toBe(false);
  });
});

describe("invisible decoys that display and visibility do not catch", () => {
  // jsdom does no layout: every getBoundingClientRect is 0x0 and no computed style comes from a stylesheet. The geometry
  // checks are therefore tested with stubbed rects and styles (win.getComputedStyle, Element.getBoundingClientRect).
  // Page side, a stub says what a real browser would. attach.js treats "the document element has no size" as "no layout
  // engine" and skips the rect checks, which is what keeps every other jsdom test in this suite unaffected.
  const BARE = '<input type="file" id="resume" name="resume" aria-label="Resume" accept=".pdf">';
  const WITH_LABEL = '<label for="resume" id="lab">Resume</label><input type="file" id="resume" name="resume" accept=".pdf">';
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  const SEEN = rect(10, 10, 200, 30);

  /** rects/styles: element id -> rect / extra computed style. Everything else is a normal visible box. */
  function stubLayout(win, { rects = {}, styles = {}, layout = true } = {}) {
    win.Element.prototype.getBoundingClientRect = function () {
      if (this === win.document.documentElement) return layout ? rect(0, 0, 1000, 800) : rect(0, 0, 0, 0);
      return rects[this.id] ?? (layout ? SEEN : rect(0, 0, 0, 0));
    };
    const real = win.getComputedStyle.bind(win);
    win.getComputedStyle = (el, ...rest) => {
      const base = real(el, ...rest);
      const extra = styles[el.id];
      if (!extra) return base;
      return new Proxy(base, { get: (target, key) => (key in extra ? extra[key] : typeof target[key] === "function" ? target[key].bind(target) : target[key]) });
    };
  }

  function check(html, layoutOptions) {
    const page = loadPage(`<!doctype html><body>${html}</body>`);
    const shim = installFileShim(page.win);
    stubLayout(page.win, layoutOptions);
    const fields = page.jf.scanForm(page.doc);
    const field = fields.find((f) => f.widget === "file");
    return { ...page, shim, field, info: page.jf.fileInfo(page.doc, [field.id])[field.id] };
  }

  const DECOYS = {
    "off-screen far to the left": { rects: { resume: rect(-9999, 0, 200, 30) } },
    "off-screen far above": { rects: { resume: rect(0, -9999, 200, 30) } },
    "zero by zero": { rects: { resume: rect(10, 10, 0, 0) } },
    "one pixel square": { rects: { resume: rect(10, 10, 1, 1) } },
    "zero width": { rects: { resume: rect(10, 10, 0, 30) } },
    "opacity 0": { styles: { resume: { opacity: "0" } } },
    "clip rect(0 0 0 0)": { styles: { resume: { clip: "rect(0px, 0px, 0px, 0px)" } } },
    "clip rect(1px, 1px, 1px, 1px)": { styles: { resume: { clip: "rect(1px, 1px, 1px, 1px)" } } },
    "clip-path inset(50%)": { styles: { resume: { clipPath: "inset(50%)" } } },
    "clip-path inset(100%)": { styles: { resume: { clipPath: "inset(100%)" } } },
  };

  it.each(Object.entries(DECOYS))("%s with nothing visible to go with it is a honeypot: flagged and refused", (_name, options) => {
    const { jf, doc, field, info, shim } = check(BARE, options);
    expect(info.hiddenNoTwin).toBe(true);
    expect(jf.attachFile(doc, field.id, spec(RESUME, "Resume"))).toEqual({ ok: false, reason: "hidden-field" });
    expect(shim.filesOf(doc.getElementById("resume"))).toEqual([]);
  });

  it("an ancestor with opacity 0 hides the input too", () => {
    const { info } = check(`<div id="wrap">${BARE}</div>`, { styles: { wrap: { opacity: "0" } } });
    expect(info.hiddenNoTwin).toBe(true);
  });

  it.each(Object.entries(DECOYS))("%s but with a visible label for it is a real, styled-away field", (_name, options) => {
    const { info } = check(WITH_LABEL, options);
    expect(info.hiddenNoTwin).toBe(false);
  });

  it.each([
    ["the label is itself off-screen", { rects: { lab: rect(-9999, 0, 100, 20) } }],
    ["the label has opacity 0", { styles: { lab: { opacity: "0" } } }],
    ["the label is clipped away", { styles: { lab: { clip: "rect(0 0 0 0)" } } }],
    ["the label is 0 by 0", { rects: { lab: rect(0, 0, 0, 0) } }],
  ])("a decoy input whose only label is invisible too: %s", (_name, extra) => {
    const options = { rects: { resume: rect(-9999, 0, 200, 30), ...extra.rects }, styles: extra.styles ?? {} };
    expect(check(WITH_LABEL, options).info.hiddenNoTwin).toBe(true);
  });

  it("a normal visible input, a visually-hidden one with a label, and any input on a page with no layout are not flagged", () => {
    expect(check(BARE).info.hiddenNoTwin).toBe(false);
    expect(check(BARE, { layout: false }).info.hiddenNoTwin).toBe(false); // jsdom: no rect says nothing
    expect(check(WITH_LABEL, { rects: { resume: rect(0, 0, 1, 1) }, styles: { resume: { clip: "rect(0 0 0 0)" } } }).info.hiddenNoTwin).toBe(false);
  });

  it("an input a little above the viewport top (scrolled past) is not off-screen", () => {
    expect(check(BARE, { rects: { resume: rect(10, -300, 200, 30) } }).info.hiddenNoTwin).toBe(false);
  });

  it("real jsdom styles are read too: inline opacity:0 on the input, no stub", () => {
    const page = loadPage(`<!doctype html><body><input type="file" id="resume" aria-label="Resume" style="opacity:0"></body>`);
    const field = page.jf.scanForm(page.doc).find((f) => f.widget === "file");
    expect(page.jf.fileInfo(page.doc, [field.id])[field.id].hiddenNoTwin).toBe(true);
  });
});

describe("dropzoneFor is a word match", () => {
  const attachOn = (cls) => {
    const html = FORM.replace('<div class="field"><label for="resume">', `<div class="${cls}"><label for="resume">`);
    const { jf, doc, input, field, win, shim } = setup(html, { keep: false });
    shim.dropzone(doc.querySelector(`[class="${cls}"]`), input("resume"));
    const watcher = watchPage(win);
    const out = jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"));
    return { out, types: watcher.types };
  };

  it.each(["dropzone", "drop-zone", "react-dropzone", "file-drop", "upload-area", "Upload_dropzone__x3f"])("class %s gets one drop", (cls) => {
    const { out, types } = attachOn(cls);
    expect(out.via, cls).toBe("drop");
    expect(types).toEqual(["input", "change", "dragenter", "dragover", "drop"]);
  });

  it.each(["dropdown", "dropdown-menu", "dropdowns", "dropdown field", "backdrop", "dropped-item"])("class %s is not a dropzone", (cls) => {
    const { out, types } = attachOn(cls);
    expect(out, cls).toEqual({ ok: false, reason: "not-kept" });
    expect(types).toEqual(["input", "change"]);
  });
});

describe("the drop path when the page has a DragEvent", () => {
  // jsdom has none, so attach.js normally falls back to a plain Event. With one present it must build exactly three
  // DragEvents (dragenter, dragover, drop), each carrying the dropped file, and dispatch nothing else on the zone.
  it("constructs exactly dragenter, dragover and drop, in that order, and the page sees only those and input/change", async () => {
    const html = FORM.replace('<div class="field"><label for="resume">', '<div class="field dropzone"><label for="resume">');
    const { jf, doc, input, field, win, shim } = setup(html, { keep: false });
    const constructed = [];
    win.DragEvent = class extends win.Event {
      constructor(type, init) {
        super(type, init);
        this.dataTransfer = init.dataTransfer;
        constructed.push({ type, bubbles: init.bubbles, cancelable: init.cancelable, files: init.dataTransfer.files.map((f) => f.name) });
      }
    };
    shim.dropzone(doc.querySelector(".dropzone"), input("resume"));
    const watcher = watchPage(win);
    const out = jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"));
    expect(out).toEqual({ ok: true, name: RESUME, via: "drop" });
    expect(constructed.map((c) => c.type)).toEqual(["dragenter", "dragover", "drop"]);
    expect(constructed.every((c) => c.bubbles === true && c.cancelable === true && c.files.length === 1 && c.files[0] === RESUME)).toBe(true);
    expect(watcher.types).toEqual(["input", "change", "dragenter", "dragover", "drop"]);
    expect(watcher.forbidden).toEqual([]);
    expect(await shim.filesOf(input("resume"))[0].text()).toBe("content of " + RESUME);
  });
});

describe("accept=*/*", () => {
  it.each(["*/*", "*/*,.xyz", ".docx, */*"])("accept=%j takes the PDF", (accept) => {
    const { jf, doc, field } = setup(FORM.replace('accept=".pdf,.doc,.docx"', `accept="${accept}"`));
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV")).ok).toBe(true);
    expect(jf.acceptsFile(accept, RESUME, "application/pdf")).toBe(true);
  });
});

describe("LinkedIn pages", () => {
  it.each(["https://www.linkedin.com/jobs/view/1", "https://linkedin.cn/jobs/1", "https://uk.linkedin.com/x", "https://www.linkedin.com./jobs/view/1", "https://linkedin.cn./jobs/1"])("%s: the page script attaches nothing", (url) => {
    const { jf, doc, input, field, shim } = setup(FORM, undefined, url);
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "linkedin" });
    expect(shim.filesOf(input("resume"))).toEqual([]);
  });

  it("a page on another host is not affected, even with linkedin in its path", () => {
    const { jf, doc, field } = setup(FORM, undefined, "https://boards.example.test/linkedin.com/jobs/1");
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV")).ok).toBe(true);
  });

  it("dom.isLinkedInHost agrees with the panel's rule on the shared table of hosts", () => {
    const { jf } = setup();
    for (const host of LINKEDIN_HOSTS) expect(jf.dom.isLinkedInHost(host), host).toBe(true);
    for (const host of NOT_LINKEDIN_HOSTS) expect(jf.dom.isLinkedInHost(host), host).toBe(false);
  });
});

describe("the page script accepts exactly the names the server and the panel accept", () => {
  // Compared by behaviour on one table, not by looking for a string in the source: a regex that drifted would still be
  // "present" while letting a name through.
  const root = new URL("../../", import.meta.url);
  const gate = readFileSync(new URL("local/lib/upload-gate.ts", root), "utf8");
  const literal = (name) => new RegExp(gate.match(new RegExp(`${name} = /(.*)/;`))[1]);
  const SERVER_RESUME = literal("RESUME_SHAPE");
  const SERVER_COVER = literal("COVER_SHAPE");
  const NAMES = [
    "Jordan-Example-Resume-Acme.pdf", "Jordan-Example-Resume-Acme.txt", "Jordan-Example-Resume-Acme.PDF", "Jordan-Example-Resume-Acme.pdf.bak",
    "Jordan-Example-Resume-.pdf", "Jordan-Example-Resume-A.docx", "Jordan-Example-Resume-Acme_Corp.v2.pdf", "Jordan-Example-Resume-Acme Corp.pdf",
    "jordan-example-resume-acme.pdf", "Jordan-Example-Resume-../x.pdf", `Jordan-Example-Resume-${"a".repeat(81)}.pdf`, `Jordan-Example-Resume-${"a".repeat(82)}.pdf`,
    "Jordan-Example-Cover-Letter-Acme.pdf", "Jordan-Example-Cover-Letter-Acme.txt", "Jordan-Example-Cover-Letter-Acme.md", "Jordan-Example-Cover-Letter-Acme.docx",
    "Jordan-Example-Cover-Letter-.txt", "Jordan-Example-Cover-Letter-Acme.txt\n",
    "Jordan-Example-Cover-Letter-Resume-io.pdf", "Jordan-Example-Cover-Letter-Resume-io.txt", "Jordan-Example-Resume-Cover-Letter-X.pdf", "Jordan-Example-Resume-Cover-Letter-X.txt", "resume.pdf", "cover.md", "Resume-Acme.pdf", "jordan-Example-Resume-Acme.pdf", "Jordan--Example-Resume-Acme.pdf", "fields.yaml", "../x.pdf", "",
  ];
  const typeOf = (name) => (name.toLowerCase().endsWith(".txt") ? "text/plain" : "application/pdf");
  const serverAccepts = (name) => SERVER_RESUME.test(name) || SERVER_COVER.test(name);
  const panelAccepts = (name) => RESUME_NAME.test(name) || COVER_NAME.test(name);
  const pageAccepts = (name) => {
    const { jf, doc, field } = setup();
    const label = name.includes("Cover") ? "Cover Letter" : "Resume/CV";
    const out = jf.attachFile(doc, field(label).id, { name, label, type: typeOf(name), base64: b64("x") });
    return out.reason !== "bad-file";
  };

  it.each(NAMES)("name %j is judged the same by the server, the panel and the page", (name) => {
    const server = serverAccepts(name);
    expect(panelAccepts(name), "panel").toBe(server);
    expect(pageAccepts(name), "page").toBe(server);
  });

  it("no name is both a resume and a cover on any side, so a cover can never be counted as the resume", () => {
    const PAGE = (() => { const src = readFileSync(new URL("extension/src/attach.js", root), "utf8"); return { resume: new RegExp(src.match(/RESUME_FILE = \/(.*)\/;/)[1]), cover: new RegExp(src.match(/COVER_FILE = \/(.*)\/;/)[1]) }; })();
    for (const name of NAMES) {
      expect(SERVER_RESUME.test(name) && SERVER_COVER.test(name), `server ${name}`).toBe(false);
      expect(RESUME_NAME.test(name) && COVER_NAME.test(name), `panel ${name}`).toBe(false);
      expect(PAGE.resume.test(name) && PAGE.cover.test(name), `page ${name}`).toBe(false);
    }
    expect(RESUME_NAME.test("Jordan-Example-Cover-Letter-Resume-io.pdf")).toBe(false);
    expect(COVER_NAME.test("Jordan-Example-Cover-Letter-Resume-io.pdf")).toBe(true);
    expect(RESUME_NAME.test("Jordan-Example-Resume-Cover-Letter-X.pdf")).toBe(true);
    expect(COVER_NAME.test("Jordan-Example-Resume-Cover-Letter-X.pdf")).toBe(false);
  });

  it("the table has names every side takes and names none takes", () => {
    expect(NAMES.filter(serverAccepts).length).toBeGreaterThan(4);
    expect(NAMES.filter((n) => !serverAccepts(n)).length).toBeGreaterThan(10);
  });
});
