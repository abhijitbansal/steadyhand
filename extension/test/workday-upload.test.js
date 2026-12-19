import { describe, expect, it } from "vitest";
import { classifySlot, planAttachments } from "../src/attach-slots.js";
import { buildInventory } from "../src/form-plan-flow.js";
import { installFileShim, watchPage } from "./file-shim.js";
import { fixture, loadPage } from "./helpers.js";

// Workday's "Autofill with Resume" step: a display:none <input type=file> whose only name is its own data-automation-id
// (file-upload-input-ref), inside div[data-automation-id=resumeUpload], beside a styled dropzone named only by
// data-automation-id. Fixture: see its header comment.
const HTML = fixture("workday_autofill_upload"); // tests/fixtures/forms
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const MATERIALS = [RESUME, "Jordan-Example-Cover-Letter-Acme.pdf", "Jordan-Example-Cover-Letter-Acme.txt"];
const b64 = (text) => Buffer.from(text).toString("base64");

const scanned = (html = HTML) => {
  const page = loadPage(html, { url: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/X/apply/autofillWithResume" });
  const fields = page.jf.scanForm(page.doc);
  const files = fields.filter((f) => f.widget === "file");
  const info = page.jf.fileInfo(page.doc, files.map((f) => f.id));
  const slots = files.map((f) => ({ id: f.id, label: f.label, ...info[f.id] }));
  return { ...page, fields, files, info, slots };
};

describe("Workday's hidden resume upload beside its dropzone", () => {
  it("is scanned as the step's one file field, named by its own automation id", () => {
    const { files } = scanned();
    expect(files.map((f) => f.label)).toEqual(["file-upload-input-ref"]);
  });

  it("is not a honeypot: the shown dropzone beside it stands for it", () => {
    const { info, files } = scanned();
    expect(info[files[0].id].hiddenNoTwin).toBe(false);
  });

  it("reports its own automation id and the automation id of the block that holds it", () => {
    const { info, files } = scanned();
    expect(info[files[0].id]).toMatchObject({ automationId: "file-upload-input-ref", owner: "resumeUpload" });
  });

  it("is the resume slot for Fill and attach", () => {
    const { slots } = scanned();
    const { assignments, review } = planAttachments({ slots, materials: MATERIALS, wantCover: true });
    expect(assignments.map((a) => [a.kind, a.name])).toEqual([["resume", RESUME]]);
    expect(review).toEqual([]);
  });

  it("gives Plan with Claude a slot to plan, with the holder's name as a hint", () => {
    const { fields, info } = scanned();
    const inventory = buildInventory(fields, info);
    expect(inventory.plannable).toBe(true);
    expect(inventory.body.slots).toHaveLength(1);
    expect(inventory.body.slots[0].hints).toContain("resumeUpload");
  });

  it("takes the resume through the input", () => {
    const { jf, doc, win, files } = scanned();
    const shim = installFileShim(win);
    const out = jf.attachFile(doc, files[0].id, { name: RESUME, label: files[0].label, type: "application/pdf", base64: b64("pdf bytes") });
    expect(out).toEqual({ ok: true, name: RESUME, via: "input" });
    expect(shim.filesOf(doc.querySelector("input[type=file]")).map((f) => f.name)).toEqual([RESUME]);
  });
});

describe("what the Workday fallback does not loosen", () => {
  it("is still a honeypot when no dropzone stands beside it", () => {
    const html = HTML.replace(/<div data-automation-id="file-upload-drop-zone"[\s\S]*?<\/button><\/div><\/div>/, "");
    const { info, files } = scanned(html);
    expect(info[files[0].id].hiddenNoTwin).toBe(true);
  });

  it("is still a honeypot when the dropzone beside it is hidden too", () => {
    const { info, files } = scanned(HTML.replace('<div data-automation-id="file-upload-drop-zone"', '<div style="display:none" data-automation-id="file-upload-drop-zone"'));
    expect(info[files[0].id].hiddenNoTwin).toBe(true);
  });

  it("is no slot when the holding block names something else", () => {
    const { slots } = scanned(HTML.replace('<div data-automation-id="resumeUpload"', '<div data-automation-id="photoUpload"'));
    expect(planAttachments({ slots, materials: MATERIALS, wantCover: true }).assignments).toEqual([]);
  });

  it("lets the holder's name stand in only for a label that is the input's own automation id", () => {
    const base = { accept: "", name: "", domId: "", aria: "", automationId: "file-upload-input-ref", owner: "resumeUpload" };
    expect(classifySlot({ ...base, label: "file-upload-input-ref" })).toBe("resume");
    expect(classifySlot({ ...base, label: "Portfolio" })).toBeNull(); // a label of its own still decides
    expect(classifySlot({ ...base, label: "candidate_attachment", name: "candidate_attachment" })).toBeNull(); // a name-derived label is not loosened
    expect(classifySlot({ ...base, label: "file-upload-input-ref", owner: "coverLetterUpload" })).toBe("cover");
    expect(classifySlot({ ...base, label: "file-upload-input-ref", owner: "resumeOrCoverLetter" })).toBeNull();
  });

  it("never drops on the zone beside the input: when the input keeps nothing it reports not-kept", () => {
    const { jf, doc, win, files } = scanned();
    installFileShim(win, { keep: false });
    const watcher = watchPage(win);
    const out = jf.attachFile(doc, files[0].id, { name: RESUME, label: files[0].label, type: "application/pdf", base64: b64("pdf bytes") });
    expect(out).toEqual({ ok: false, reason: "not-kept" });
    expect(watcher.types).toEqual(["input", "change"]);
  });

  it("is still a honeypot when the zone beside it shows no text and no button", () => {
    const html = HTML.replace(/(<div data-automation-id="file-upload-drop-zone"[^>]*>)[\s\S]*?<\/button><\/div><\/div>/, "$1</div>");
    const { info, files } = scanned(html);
    expect(info[files[0].id].hiddenNoTwin).toBe(true);
  });

  it("an automation id that sits around an ancestor is no drop target: only a class, id or test id makes one", () => {
    const html = HTML.replace('<div data-automation-id="resumeUpload"><div>', '<div data-automation-id="resumeUpload"><div data-automation-id="upload-area">');
    const { jf, doc, win, files } = scanned(html);
    installFileShim(win, { keep: false });
    const watcher = watchPage(win);
    jf.attachFile(doc, files[0].id, { name: RESUME, label: files[0].label, type: "application/pdf", base64: b64("pdf bytes") });
    expect(watcher.types).toEqual(["input", "change"]);
  });

  it("a decoy beside a real labelled resume field makes both go to review", () => {
    const html = HTML.replace('<button type="button" data-automation-id="pageFooterNextButton">', '<label for="cv">Resume</label><input type="file" id="cv" name="cv"><button type="button" data-automation-id="pageFooterNextButton">');
    const { slots } = scanned(html);
    const { assignments, review } = planAttachments({ slots, materials: MATERIALS, wantCover: true });
    expect(assignments).toEqual([]);
    expect(review).toHaveLength(2);
  });

  it("does not split the words of the input's own name, id or aria-label: only the holder's automation id", () => {
    const base = { label: "", accept: "", name: "", domId: "", aria: "", automationId: "", owner: "" };
    expect(classifySlot({ ...base, name: "resumeFile" })).toBeNull();
    expect(classifySlot({ ...base, domId: "coverLetterUpload" })).toBeNull();
    expect(classifySlot({ ...base, aria: "myCv" })).toBeNull();
    expect(classifySlot({ ...base, owner: "coverLetterUpload" })).toBe("cover");
  });

  it("keeps a label equal to the automation id when the input also has a name, id or aria-label", () => {
    const base = { label: "file-upload-input-ref", accept: "", name: "", domId: "", aria: "", automationId: "file-upload-input-ref", owner: "resumeUpload" };
    expect(classifySlot({ ...base, name: "portfolio" })).toBeNull();
    expect(classifySlot({ ...base, domId: "portfolio" })).toBeNull();
    expect(classifySlot({ ...base, aria: "Portfolio" })).toBeNull();
  });

  it("stops at the nearest ancestor with an automation id", () => {
    const html = HTML.replace('<div data-automation-id="resumeUpload"><div>', '<div data-automation-id="resumeUpload"><div data-automation-id="uploadWrapper">');
    const { info, files } = scanned(html);
    expect(info[files[0].id].owner).toBe("uploadWrapper");
  });

  it("takes the holder only when it holds that one upload", () => {
    const html = HTML.replace('<div></div></div>', '<input type="file" data-automation-id="file-upload-input-ref"></div>');
    const { info, files } = scanned(html);
    expect(files.map((f) => info[f.id].owner)).toEqual(["", ""]);
  });
});
