import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RecordApplication, RecordView, type RecordViewProps } from "@local/components/RecordApplication";
import { findAll } from "@local/components/tree-support";
import { initialForm } from "@local/lib/record-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const STEM = "Jordan-Example";
const enums = { apply_methods: ["ats", "email"] };
const job = (over: Record<string, unknown> = {}) => ({ id: "2026-10-12-acme-vp", status: "tailored", materials: [RESUME, COVER_PDF, COVER_TXT], ats: "greenhouse", apply_url: "https://boards.greenhouse.io/acme/jobs/1", urls: [], ...over });
const noop = () => undefined;

const viewProps = (over: Partial<RecordViewProps> = {}): RecordViewProps => ({
  materials: job().materials, fileStem: STEM, enums, form: initialForm(job(), enums, STEM), busy: false, outcome: null,
  onChange: noop, onSubmit: noop, ...over,
});
const render = (over: Partial<RecordViewProps> = {}) => renderToStaticMarkup(<RecordView {...viewProps(over)} />);

describe("RecordApplication", () => {
  it("a tailored job gets one closed disclosure that says it records and moves the job to Applied", () => {
    const html = renderToStaticMarkup(<RecordApplication csrf="tok" job={job({ status: "tailored" })} enums={enums} fileStem={STEM} />);
    expect(html).toMatch(/<details class="lm-record-open" data-testid="record-disclosure"><summary>Submitted it\? Record it and move to Applied<\/summary><form/);
  });

  it("renders for a tailored job and for no other (jf cannot record a pursue job)", () => {
    expect(renderToStaticMarkup(<RecordApplication csrf="tok" job={job({ status: "tailored" })} enums={enums} fileStem={STEM} />)).toContain("Record application");
    for (const status of ["pursue", "applied", "screen", "found", "dismissed"]) {
      expect(renderToStaticMarkup(<RecordApplication csrf="tok" job={job({ status })} enums={enums} fileStem={STEM} />)).toBe("");
    }
  });
});

describe("RecordView", () => {
  it("has the resume, cover letter, method, ATS and address controls, prefilled", () => {
    const html = render();
    for (const name of ["resume", "cover", "method", "ats", "form_url"]) expect(html).toContain(`name="${name}"`);
    expect(html).toContain('value="https://boards.greenhouse.io/acme/jobs/1"');
    expect(html).toMatch(/<option value="greenhouse" selected/);
    expect(html).toMatch(/<option value="ats" selected/);
    expect(html).toContain("Application page address");
    expect(html).toContain("I already submitted this application");
  });

  it("the button is disabled until the box is ticked, and enabled once it is with a resume chosen", () => {
    expect(render()).toMatch(/data-testid="record-submit"[^>]*disabled/);
    const ticked = render({ form: { ...initialForm(job(), enums, STEM), confirmed: true } });
    expect(ticked).not.toMatch(/data-testid="record-submit"[^>]*disabled/);
    expect(render({ form: { ...initialForm(job({ materials: [COVER_TXT] }), enums, STEM), confirmed: true } })).toMatch(/data-testid="record-submit"[^>]*disabled/);
  });

  it("with no cover .txt the cover file options are disabled and the default is none", () => {
    const materials = [RESUME, COVER_PDF];
    const html = render({ materials, form: initialForm(job({ materials }), enums, STEM) });
    expect(html).toMatch(new RegExp(`<option value="${COVER_PDF}" disabled`));
    expect(html).toMatch(/<option value="none" selected/);
  });

  it("with the cover .txt the cover PDF is the default", () => {
    expect(render()).toMatch(new RegExp(`<option value="${COVER_PDF}" selected`));
  });

  it("lists what is missing on a 409 and the server's text on an error", () => {
    const html = render({ outcome: { tone: "error", done: false, text: ["The job folder is not ready to record."], missing: ["resume PDF (Jordan-Example-Resume-*.pdf)"] } });
    expect(html).toContain("resume PDF (Jordan-Example-Resume-*.pdf)");
    expect(html).toContain('role="alert"');
  });

  it("the submit handler runs on the form's submit and stops the page's own submit", () => {
    const onSubmit = vi.fn();
    const [form] = findAll(RecordView(viewProps({ onSubmit })), (el) => el.type === "form");
    const preventDefault = vi.fn();
    (form.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("offers a button to add an answer until there are twenty", () => {
    expect(render()).toContain('data-testid="record-add-answer"');
    const full = Array.from({ length: 20 }, () => ({ label: "Q", value: "a" }));
    expect(render({ form: { ...initialForm(job(), enums, STEM), answers: full } })).toMatch(/data-testid="record-add-answer"[^>]*disabled/);
  });
});
