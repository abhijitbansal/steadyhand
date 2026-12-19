import { describe, expect, it } from "vitest";
import { installFileShim, watchPage } from "./file-shim.js";
import { loadPage } from "./helpers.js";

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER = "Jordan-Example-Cover-Letter-Acme.txt";
const b64 = (text) => Buffer.from(text).toString("base64");
const spec = (name, label, over = {}) => ({ name, label, type: name.endsWith(".pdf") ? "application/pdf" : "text/plain", base64: b64("content of " + name), ...over });

const FORM = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <div class="field"><label for="resume">Resume/CV</label><input type="file" id="resume" name="resume" accept=".pdf,.doc,.docx"></div>
  <div class="field"><label for="cover">Cover Letter</label><input type="file" id="cover" name="cover_letter" accept="application/pdf,text/plain"></div>
  <div class="field"><label for="photo">Photo</label><input type="file" id="photo" name="photo" accept="image/*"></div>
  <label><input type="checkbox" name="consent"> I agree</label>
  <button type="submit">Submit application</button>
</form></body>`;

function setup(html = FORM, shimOptions) {
  const page = loadPage(html);
  const shim = installFileShim(page.win, shimOptions);
  const fields = page.jf.scanForm(page.doc);
  const field = (label) => fields.find((f) => f.label === label);
  const input = (id) => page.doc.getElementById(id);
  return { ...page, shim, fields, field, input };
}

describe("fileInfo", () => {
  it("reports accept, multiple, name and id for file inputs only, never their contents", () => {
    const { jf, doc, fields, field } = setup();
    const ids = fields.map((f) => f.id);
    const info = jf.fileInfo(doc, ids);
    expect(Object.keys(info).sort()).toEqual([field("Resume/CV").id, field("Cover Letter").id, field("Photo").id].sort());
    expect(info[field("Resume/CV").id]).toEqual({ accept: ".pdf,.doc,.docx", multiple: false, name: "resume", domId: "resume", aria: "", automationId: "", owner: "", hasFile: false, hiddenNoTwin: false });
  });

  it("ignores ids that are not jf ids and caps what it reads", () => {
    const { jf, doc } = setup();
    expect(jf.fileInfo(doc, ["x", "jf-999", 5, null])).toEqual({});
    expect(jf.fileInfo(doc, "nope")).toEqual({});
  });

  it("reports hasFile once a file is held", () => {
    const { jf, doc, input, field, win } = setup();
    input("resume").files = [new win.File(["x"], "mine.pdf")];
    expect(jf.fileInfo(doc, [field("Resume/CV").id])[field("Resume/CV").id].hasFile).toBe(true);
  });
});

describe("attachFile", () => {
  it("builds a File from the bytes, assigns it, fires input and change, and reads the name back", async () => {
    const { jf, doc, input, field, win, shim } = setup();
    const watcher = watchPage(win);
    const out = jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"));
    expect(out).toEqual({ ok: true, name: RESUME, via: "input" });
    const held = shim.filesOf(input("resume"));
    expect(held).toHaveLength(1);
    expect(held[0].name).toBe(RESUME);
    expect(held[0].type).toBe("application/pdf");
    expect(await held[0].text()).toBe("content of " + RESUME);
    expect(watcher.types).toEqual(["input", "change"]);
    expect(watcher.forbidden).toEqual([]);
  });

  it("attaches a hidden or styled-away file input (the visibility check is skipped for file inputs only)", () => {
    const html = FORM.replace('<input type="file" id="resume"', '<input type="file" style="display:none" id="resume"');
    const { jf, doc, field } = setup(html);
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV")).ok).toBe(true);
  });

  it("refuses a disabled input, a non-file element and an id that is gone", () => {
    const html = FORM.replace('<input type="file" id="resume"', '<input type="file" disabled id="resume"');
    const { jf, doc, field } = setup(html);
    expect(jf.fileInfo(doc, [field("First name").id])).toEqual({});
    expect(jf.attachFile(doc, field("First name").id, spec(RESUME, "First name"))).toEqual({ ok: false, reason: "not-a-file-input" });
    expect(jf.attachFile(doc, "jf-404", spec(RESUME, "x"))).toEqual({ ok: false, reason: "field-gone" });
    expect(jf.attachFile(doc, "../etc", spec(RESUME, "x"))).toEqual({ ok: false, reason: "field-gone" });
  });

  it("refuses when the page re-labelled the field since the scan (stale)", () => {
    const { jf, doc, field } = setup();
    const id = field("Resume/CV").id;
    doc.querySelector("label[for=resume]").textContent = "Something else entirely";
    expect(jf.attachFile(doc, id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "stale-field" });
  });

  it("never replaces a file the page already holds", () => {
    const { jf, doc, input, field, win, shim } = setup();
    const mine = new win.File(["x"], "mine.pdf");
    input("resume").files = [mine];
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "has-file" });
    expect(shim.filesOf(input("resume"))).toEqual([mine]);
  });

  it("honours accept: an extension, a mime type and a wildcard; a rejected file is not assigned", () => {
    const { jf, doc, input, field, shim } = setup();
    expect(jf.attachFile(doc, field("Cover Letter").id, spec(COVER, "Cover Letter")).ok).toBe(true); // text/plain accepted
    expect(jf.attachFile(doc, field("Photo").id, spec(RESUME, "Photo"))).toEqual({ ok: false, reason: "not-accepted" });
    expect(shim.filesOf(input("photo"))).toEqual([]);
    const textOnly = setup(FORM.replace('accept=".pdf,.doc,.docx"', 'accept=".doc,.docx"'));
    expect(textOnly.jf.attachFile(textOnly.doc, textOnly.field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "not-accepted" });
  });

  it("only ever carries the resume or cover letter names and types", () => {
    const { jf, doc, input, field, shim } = setup();
    const id = field("Resume/CV").id;
    for (const name of ["fields.yaml", "job.md", "../x.pdf", "notes.pdf", "Jordan-Example-Resume-Acme.pdf.exe", "Jordan-Example-Resume-.pdf", "cover.md"]) {
      expect(jf.attachFile(doc, id, spec(name, "Resume/CV")), name).toEqual({ ok: false, reason: "bad-file" });
    }
    expect(jf.attachFile(doc, id, spec(RESUME, "Resume/CV", { type: "application/x-msdownload" }))).toEqual({ ok: false, reason: "bad-file" });
    expect(jf.attachFile(doc, id, spec(RESUME, "Resume/CV", { base64: "!!!not base64!!!" }))).toEqual({ ok: false, reason: "bad-file" });
    expect(jf.attachFile(doc, id, { name: RESUME, label: "Resume/CV", type: "application/pdf" })).toEqual({ ok: false, reason: "bad-file" });
    expect(shim.filesOf(input("resume"))).toEqual([]);
  });

  it("reports unsupported when the page has no DataTransfer or File", () => {
    const { jf, doc, field, win } = setup();
    win.DataTransfer = undefined;
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "unsupported" });
  });

  it("when the input keeps nothing it tries ONE drop on a wrapping dropzone, and reports the read-back", () => {
    const html = FORM.replace('<div class="field"><label for="resume">', '<div class="field dropzone"><label for="resume">');
    const { jf, doc, input, field, win, shim } = setup(html, { keep: false });
    shim.dropzone(doc.querySelector(".dropzone"), input("resume"));
    const watcher = watchPage(win);
    const out = jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"));
    expect(out).toEqual({ ok: true, name: RESUME, via: "drop" });
    expect(watcher.types).toEqual(["input", "change", "dragenter", "dragover", "drop"]);
    expect(watcher.forbidden).toEqual([]);
  });

  it("a dropzone that shows the file without setting input.files is reported as unverified, not as attached", () => {
    const html = FORM.replace('<div class="field"><label for="resume">', '<div class="field dropzone"><label for="resume">');
    const { jf, doc, field } = setup(html, { keep: false });
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "drop-unverified" });
  });

  it("with no dropzone and nothing kept, reports not-kept and fires nothing more", () => {
    const { jf, doc, field, win } = setup(FORM, { keep: false });
    const watcher = watchPage(win);
    expect(jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"))).toEqual({ ok: false, reason: "not-kept" });
    expect(watcher.types).toEqual(["input", "change"]);
  });

  it("never touches a checkbox, a text field or any other file input", () => {
    const { jf, doc, input, field, shim } = setup();
    jf.attachFile(doc, field("Resume/CV").id, spec(RESUME, "Resume/CV"));
    expect(doc.querySelector("[name=consent]").checked).toBe(false);
    expect(doc.querySelector("[name=first]").value).toBe("");
    expect(shim.filesOf(input("cover"))).toEqual([]);
    expect(shim.filesOf(input("photo"))).toEqual([]);
  });

  // The same page, with the plan a faulty or hostile server could send: a plan item that says "fill" for the consent
  // checkbox and the file inputs, and one that says "copy" (the applicant types it) for the salary field. These are real
  // fields from the scan, so taking FILLABLE out of fill.js, or the action check, makes them fail.
  describe("applyPlan on the same page, with real consent and salary fields", () => {
    const WITH_SALARY = FORM.replace("<label><input type=\"checkbox\" name=\"consent\"> I agree</label>", "<label><input type=\"checkbox\" name=\"consent\"> I agree</label>\n  <label>Expected salary <input name=\"salary\"></label>");
    const item = (fields, label, over) => {
      const found = fields.find((f) => f.label === label);
      return { id: found.id, label, widget: found.widget, action: "fill", key: "k", value: "true", chosen_option: null, reason: "", ...over };
    };

    it("will not fill the consent checkbox or a file input, whatever the plan says", () => {
      const { jf, doc, fields } = setup(WITH_SALARY);
      const plan = [item(fields, "I agree", { value: "true" }), item(fields, "Resume/CV", { value: "x" }), item(fields, "Photo", { value: "x" })];
      const out = jf.applyPlan(doc, plan, { overwrite: true });
      expect(out.filled).toEqual([]);
      expect(out.skipped.map((s) => s.reason)).toEqual(['widget "checkbox" is never autofilled', 'widget "file" is never autofilled', 'widget "file" is never autofilled']);
      expect(doc.querySelector("[name=consent]").checked).toBe(false);
      expect(doc.querySelector("[name=consent]").value).toBe("on");
    });

    it("will not write a copy-only salary answer, even when the plan item carries a value", () => {
      const { jf, doc, fields } = setup(WITH_SALARY);
      const out = jf.applyPlan(doc, [item(fields, "Expected salary", { action: "copy", value: "250000" })], { overwrite: true });
      expect(out.filled).toEqual([]);
      expect(out.skipped[0].reason).toBe('action is "copy", not fill');
      expect(doc.querySelector("[name=salary]").value).toBe("");
    });

    it("does fill an ordinary text field from the same plan, so the refusals above are not a broken applyPlan", () => {
      const { jf, doc, fields } = setup(WITH_SALARY);
      const out = jf.applyPlan(doc, [item(fields, "First name", { value: "Jordan" })]);
      expect(out.filled).toHaveLength(1);
      expect(doc.querySelector("[name=first]").value).toBe("Jordan");
    });
  });
});
