import { describe, expect, it } from "vitest";
import { planAttachments } from "../src/attach-slots.js";
import { planFields } from "../src/record-flow.js";
import { fixture, loadPage } from "./helpers.js";

// The new Greenhouse job board (job-boards.greenhouse.io): the resume field is a role=group headed "Resume/CV" with a styled
// "Attach" button; the real <input type=file> and its <label for> ("Attach") are .visually-hidden. Fixture: see its header comment.
const HTML = fixture("greenhouse_board_upload"); // tests/fixtures/forms: shared with the Python inventory (tests/test_forms.py)
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER = "Jordan-Example-Cover-Letter-Acme.pdf";
const MATERIALS = [RESUME, COVER, "Jordan-Example-Cover-Letter-Acme.txt"];

const scanned = () => {
  const page = loadPage(HTML);
  return { ...page, fields: page.jf.scanForm(page.doc) };
};
const files = (fields) => fields.filter((f) => f.widget === "file");

describe("a file input behind an 'Attach' button", () => {
  it("is named by its group's heading, not by the button text", () => {
    const { fields } = scanned();
    expect(files(fields).map((f) => f.label)).toEqual(["Resume/CV", "Cover Letter"]);
  });

  it("keeps a plain label of its own: 'Attach' is only skipped when something better names the field", () => {
    const page = loadPage(`<!doctype html><body><label for="f">Attach</label><input type="file" id="f" name="photo"></body>`);
    const [field] = page.jf.scanForm(page.doc);
    expect(field.label).not.toBe("");
    expect(field.label).not.toBe("Attach"); // the id/name stands in; the old code said "Attach"
  });

  it("takes a group heading only when the group holds that one upload", () => {
    const page = loadPage(`<!doctype html><body><fieldset><legend>Documents</legend>
      <label for="a">Upload</label><input type="file" id="a" name="resume"><label for="b">Upload</label><input type="file" id="b" name="cover_letter"></fieldset></body>`);
    expect(page.jf.scanForm(page.doc).map((f) => f.label)).not.toContain("Documents");
  });

  it("is a resume slot and a cover letter slot for Fill and attach", () => {
    const { jf, doc, fields } = scanned();
    const info = jf.fileInfo(doc, files(fields).map((f) => f.id));
    const slots = files(fields).map((f) => ({ id: f.id, label: f.label, ...info[f.id] }));
    const { assignments, review } = planAttachments({ slots, materials: MATERIALS, wantCover: true });
    expect(assignments.map((a) => [a.kind, a.name])).toEqual([["resume", RESUME], ["cover", COVER]]);
    expect(review).toEqual([]);
  });

  it("is not taken for a hidden honeypot: the visible Attach button stands for it", () => {
    const { jf, doc, fields } = scanned();
    const info = jf.fileInfo(doc, files(fields).map((f) => f.id));
    expect(Object.values(info).map((i) => i.hiddenNoTwin)).toEqual([false, false]);
  });

  it("still counts as a honeypot when nothing visible stands for it", () => {
    const page = loadPage(`<!doctype html><head><style>.visually-hidden{position:absolute!important;width:1px!important;height:1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important}</style></head>
      <body><div role="group" aria-labelledby="h"><div id="h">Resume/CV</div><div><label class="visually-hidden" for="r">Attach</label><input id="r" class="visually-hidden" type="file"></div></div></body>`);
    const [field] = page.jf.scanForm(page.doc);
    expect(page.jf.fileInfo(page.doc, [field.id])[field.id].hiddenNoTwin).toBe(true);
  });
});

describe("file fields are not sent for a plan", () => {
  it("planFields leaves out the upload fields: they have no bank answer", () => {
    const { fields } = scanned();
    expect(planFields(fields).map((f) => f.label)).toEqual(["First Name"]);
  });
});


describe("which button counts as the visible twin of a hidden upload", () => {
  const STYLE = `<style>.visually-hidden{position:absolute!important;width:1px!important;height:1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important}</style>`;
  const hiddenInput = (button) => {
    const page = loadPage(`<!doctype html><head>${STYLE}</head><body><div>${button}<input id="r" class="visually-hidden" type="file"></div></body>`);
    const [field] = page.jf.scanForm(page.doc);
    return page.jf.fileInfo(page.doc, [field.id])[field.id].hiddenNoTwin;
  };

  it.each(["Attach", "Upload resume", "Browse files", "Choose file"])("%s counts", (text) => {
    expect(hiddenInput(`<button type="button">${text}</button>`)).toBe(false);
  });

  it.each(["Select all", "Add another", "Choose a plan", "Select your country", "Dropbox"])("%s does not count", (text) => {
    expect(hiddenInput(`<button type="button">${text}</button>`)).toBe(true);
  });

  it("a disabled button does not count", () => {
    expect(hiddenInput(`<button type="button" disabled>Attach</button>`)).toBe(true);
  });

  it("a button that is itself hidden does not count", () => {
    expect(hiddenInput(`<button type="button" class="visually-hidden">Attach</button>`)).toBe(true);
  });
});

describe("a label that only names the upload action", () => {
  it.each(["Attach a file (optional)", "Upload [PDF]", "Drag and drop or click to upload", "Choose file"])("%s does not name the field", (label) => {
    const page = loadPage(`<!doctype html><body><div role="group" aria-labelledby="h"><div id="h">Resume/CV</div><label for="r">${label}</label><input type="file" id="r"></div></body>`);
    expect(page.jf.scanForm(page.doc).map((f) => f.label)).toEqual(["Resume/CV"]);
  });

  it("a label that names the document stays, whatever note follows it", () => {
    const page = loadPage(`<!doctype html><body><label for="r">Upload your resume (optional)</label><input type="file" id="r"></body>`);
    expect(page.jf.scanForm(page.doc)[0].label).toContain("resume");
  });
});
