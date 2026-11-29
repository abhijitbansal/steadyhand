import { describe, expect, it } from "vitest";
import { atsFromUrl, coverModeFor, coverTextMissing, defaultAts, fieldKeys, planAts, recordReport, recordRows } from "../src/record-flow.js";

const field = (id, label, widget = "text") => ({ id, label, widget, required: false, options: null });
const item = (id, label, over = {}) => ({ id, label, widget: "text", action: "fill", key: "k-" + id, value: "V", chosen_option: null, reason: "", ...over });

describe("fieldKeys: a name for a field that survives a rescan", () => {
  it("is the widget, the label the rows use, the position among fields with that pair and how many there are", () => {
    const fields = [field("jf-1", "Name"), field("jf-2", "Name"), field("jf-3", "Name", "textarea"), field("jf-4", "Other")];
    const keys = fieldKeys([], fields);
    expect([...keys.values()]).toEqual(["text|Name|0/2", "text|Name|1/2", "textarea|Name|0/1", "text|Other|0/1"]);
  });

  it("uses the plan's cleaned label when it has one, and does not depend on ids", () => {
    const first = fieldKeys([item("jf-1", "Cleaned")], [field("jf-1", "Raw *")]);
    const later = fieldKeys([item("jf-7", "Cleaned")], [field("jf-7", "Raw *")]);
    expect(first.get("jf-1")).toBe(later.get("jf-7"));
  });
});

describe("recordRows: which fields count as written by the extension", () => {
  const plan = [item("jf-1", "Name", { key: "first-name", value: "Jordan" }), item("jf-2", "Name", { key: "first-name", value: "Jordan" })];
  const fields = [field("jf-1", "Name"), field("jf-2", "Name")];

  it("two fields with the same label: only the one that was written is attempted", () => {
    const written = new Set([fieldKeys(plan, fields).get("jf-1")]);
    const rows = recordRows(plan, { "jf-1": "Jordan", "jf-2": "" }, fields, written);
    // the second field was not written and holds nothing: it is omitted, not recorded with a planned value
    expect(rows).toEqual([{ label: "Name", type: "text", value: "Jordan", source: "bank", canonical_key: "first-name", read_back: true }]);
  });

  it("a field the page held before and the extension never wrote is the applicant's (user, read back)", () => {
    const rows = recordRows(plan, { "jf-1": "Parsed Name", "jf-2": "" }, fields, new Set());
    expect(rows).toEqual([{ label: "Name", type: "text", value: "Parsed Name", source: "user", canonical_key: "first-name", read_back: true }]);
  });

  it("a value that was on the page and was later Overwritten with the bank answer is a bank row", () => {
    const written = new Set([fieldKeys(plan, fields).get("jf-1")]); // Overwrite adds the field to the written set
    const rows = recordRows(plan, { "jf-1": "Jordan", "jf-2": "" }, fields, written);
    expect(rows[0]).toMatchObject({ source: "bank", read_back: true, value: "Jordan" });
  });

  it("a written value the applicant then corrected is recorded as what the page holds, by the applicant", () => {
    const written = new Set([fieldKeys(plan, fields).get("jf-1")]);
    const rows = recordRows(plan, { "jf-1": "Abhi", "jf-2": "" }, fields, written);
    expect(rows).toEqual([{ label: "Name", type: "text", value: "Abhi", source: "user", canonical_key: "first-name", read_back: true }]);
  });

  it("a written value the page does not hold is assumed and not read back (a label that is alone on the page)", () => {
    const one = [plan[0]];
    const alone = [fields[0]];
    const written = new Set([fieldKeys(one, alone).get("jf-1")]);
    const rows = recordRows(one, { "jf-1": "" }, alone, written);
    expect(rows).toEqual([{ label: "Name", type: "text", value: "Jordan", source: "assumed", canonical_key: "first-name", read_back: false }]);
  });

  it("keys survive a rescan that renumbers the ids", () => {
    const written = new Set([fieldKeys(plan, fields).get("jf-2")]); // the second Name was written
    const renumbered = [item("jf-8", "Name", { key: "first-name", value: "Jordan" }), item("jf-9", "Name", { key: "first-name", value: "Jordan" })];
    const rows = recordRows(renumbered, { "jf-8": "x", "jf-9": "Jordan" }, [field("jf-8", "Name"), field("jf-9", "Name")], written);
    expect(rows.map((r) => [r.value, r.source])).toEqual([["x", "user"], ["Jordan", "bank"]]);
  });
});

describe("coverModeFor: the Record form's cover mode from what was attached", () => {
  const RESUME = "Jordan-Example-Resume-Acme.pdf";
  const PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
  const TXT = "Jordan-Example-Cover-Letter-Acme.txt";

  it("is file only when a cover letter file went in and the job folder has the cover letter text jf apply-record needs", () => {
    expect(coverModeFor([RESUME, PDF], [RESUME, PDF, TXT])).toBe("file");
    expect(coverModeFor([TXT], [RESUME, TXT])).toBe("file");
    expect(coverModeFor([RESUME], [RESUME, PDF, TXT])).toBe("none");
    expect(coverModeFor([], [TXT])).toBe("none");
    expect(coverModeFor(null, [TXT])).toBe("none");
  });

  it("stays none when a cover PDF went in but the job has no cover .txt (record readiness would refuse file with a 409)", () => {
    expect(coverModeFor([RESUME, PDF], [RESUME, PDF, "cover.md"])).toBe("none");
    expect(coverModeFor([PDF], [])).toBe("none");
    expect(coverModeFor([PDF], undefined)).toBe("none");
    expect(coverModeFor([PDF], [PDF, "Jordan-Example-Cover-Letter-Acme.md"])).toBe("none");
  });

  it("coverTextMissing is true exactly when a cover went in and the text is missing", () => {
    expect(coverTextMissing([PDF], [PDF])).toBe(true);
    expect(coverTextMissing([PDF], [PDF, TXT])).toBe(false);
    expect(coverTextMissing([RESUME], [RESUME])).toBe(false);
    expect(coverTextMissing([], [])).toBe(false);
  });
});

describe("recordReport: a written name that no longer points at the same field is never recorded as assumed", () => {
  const it1 = (id, label, over = {}) => item(id, label, { key: "first-name", value: "Jordan", ...over });
  const at = (labels) => labels.map((_, i) => field(`jf-${i + 1}`, labels[i]));
  const planFor = (labels) => labels.map((label, i) => it1(`jf-${i + 1}`, label));
  const empty = (labels) => Object.fromEntries(labels.map((_, i) => [`jf-${i + 1}`, ""]));

  it("is recordRows plus a count of what could not be captured", () => {
    const labels = ["Name"];
    const written = new Set([fieldKeys(planFor(labels), at(labels)).get("jf-1")]);
    const report = recordReport(planFor(labels), { "jf-1": "Jordan" }, at(labels), written);
    expect(report.rows).toEqual(recordRows(planFor(labels), { "jf-1": "Jordan" }, at(labels), written));
    expect(report.notCaptured).toBe(0);
  });

  it("a same-label field inserted after the fill: the written name does not land on a different, empty field", () => {
    const before = ["Name"];
    const written = new Set([fieldKeys(planFor(before), at(before)).get("jf-1")]);
    const after = ["Name", "Name"]; // a new one in front
    const report = recordReport(planFor(after), empty(after), at(after), written);
    expect(report.rows).toEqual([]);
    expect(report.notCaptured).toBe(1); // the one written field cannot be found again
  });

  it("a same-label field removed after the fill: the survivor is not given the removed one's planned value", () => {
    const before = ["Name", "Name"];
    const written = new Set([fieldKeys(planFor(before), at(before)).get("jf-1"), fieldKeys(planFor(before), at(before)).get("jf-2")]);
    const after = ["Name"];
    const report = recordReport(planFor(after), empty(after), at(after), written);
    expect(report.rows).toEqual([]);
    expect(report.notCaptured).toBe(2);
  });

  it("the same number of same-label fields but swapped round: an empty one among several is omitted, not assumed", () => {
    const labels = ["Name", "Name"];
    const written = new Set([fieldKeys(planFor(labels), at(labels)).get("jf-2")]);
    const report = recordReport(planFor(labels), empty(labels), at(labels), written);
    expect(report.rows).toEqual([]);
    expect(report.notCaptured).toBe(1);
  });

  it("a non-empty value among duplicates is still recorded as what the page holds", () => {
    const labels = ["Name", "Name"];
    const written = new Set([fieldKeys(planFor(labels), at(labels)).get("jf-2")]);
    const report = recordReport(planFor(labels), { "jf-1": "", "jf-2": "Jordan" }, at(labels), written);
    expect(report.rows).toEqual([{ label: "Name", type: "text", value: "Jordan", source: "bank", canonical_key: "first-name", read_back: true }]);
    expect(report.notCaptured).toBe(0);
  });

  it("a field the extension wrote and that is gone because the form moved on is counted, others are untouched", () => {
    const before = ["Name", "Other"];
    const keys = fieldKeys(planFor(before), at(before));
    const written = new Set([keys.get("jf-1"), keys.get("jf-2")]);
    const after = ["Other"];
    const report = recordReport(planFor(after), { "jf-1": "Jordan" }, at(after), written);
    expect(report.rows.map((r) => [r.label, r.source])).toEqual([["Other", "bank"]]);
    expect(report.notCaptured).toBe(1);
  });
});

describe("the Record form's ATS: the job's own vendor, else the vendor of the page's host (the 2026-11-28 report)", () => {
  it.each([
    ["https://job-boards.greenhouse.io/acme/jobs/4000000001", "greenhouse"],
    ["https://boards.greenhouse.io/acme/jobs/1", "greenhouse"],
    ["https://jobs.ashbyhq.com/acme/123/application", "ashby"],
    ["https://jobs.lever.co/acme/abc/apply", "lever"],
    ["https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x", "workday"],
    ["https://jobs.smartrecruiters.com/Acme/1", "smartrecruiters"],
    ["https://careers-acme.icims.com/jobs/1/job", "icims"],
    ["https://acme.taleo.net/careersection/2/jobdetail.ftl", "taleo"],
    ["https://acme.fa.us2.oraclecloud.com/hcmUI/CandidateExperience", "oracle"],
    ["https://career4.successfactors.com/sfcareer/jobreqcareer", "successfactors"],
    ["https://acme.avature.net/careers/JobDetail/1", "avature"],
  ])("%s is %s", (url, vendor) => {
    expect(atsFromUrl(url)).toBe(vendor);
    expect(defaultAts({ id: "j", ats: null }, url)).toBe(vendor);
  });
  it.each(["https://www.linkedin.com/jobs/view/1", "https://greenhouse.io.evil.test/x", "https://notgreenhouse.io/x", "not a url", "", null])("%s names no vendor", (url) => {
    expect(atsFromUrl(url)).toBeNull();
    expect(defaultAts({ id: "j" }, url)).toBe("custom");
  });
  it("the fill-plan ats follows the same rule, with null (the server's choice) when neither names one", () => {
    expect(planAts({ id: "j" }, "https://job-boards.greenhouse.io/x")).toBe("greenhouse");
    expect(planAts({ id: "j", ats: "lever" }, "https://job-boards.greenhouse.io/x")).toBe("lever");
    expect(planAts({ id: "j" }, "https://acme.example/careers")).toBeNull();
    expect(planAts({ id: "j", ats: "comeet" }, "https://job-boards.greenhouse.io/x")).toBeNull(); // review F13: the job's own vendor, unknown here, stays the server's
  });
  it("the job's own known vendor wins over the page", () => {
    expect(defaultAts({ id: "j", ats: "workday" }, "https://job-boards.greenhouse.io/x")).toBe("workday");
  });
});
