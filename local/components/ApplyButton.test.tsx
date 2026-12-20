import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApplyView, type ApplyViewProps } from "@local/components/ApplyButton";

const noop = () => undefined;
const base: ApplyViewProps = {
  url: "https://jobs.example.test/acme/1/apply", urlHint: null, missing: [], busy: false, result: null,
  onApply: noop,
};
const render = (over: Partial<ApplyViewProps> = {}) => renderToStaticMarkup(<ApplyView {...base} {...over} />);
const applyButton = (html: string) => html.match(/<button[^>]*data-testid="apply-button"[^>]*>/)?.[0] ?? "";

describe("Apply button", () => {
  it("is enabled when the job has an application URL", () => {
    const html = render();
    expect(applyButton(html)).not.toBe("");
    expect(applyButton(html)).not.toContain("disabled");
    expect(html).toContain(">Apply<");
  });
  it("is disabled with no URL, and holds no field: the Application link form below it is the one place a link is saved", () => {
    const html = render({ url: null });
    expect(applyButton(html)).toContain("disabled");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<form");
  });
  it("explains that only a LinkedIn link is on file", () => {
    expect(render({ url: null, urlHint: "linkedin-only" })).toMatch(/only a LinkedIn link/i);
    expect(render({ url: null, urlHint: "no-url" })).not.toMatch(/LinkedIn/);
  });
  it("keeps no result region of its own for the link", () => {
    const html = render({ url: null });
    expect(html).not.toContain("apply-url-outcome");
    expect(html).not.toContain("role=\"alert\"");
    expect(html).not.toContain("role=\"status\"");
  });
  it("keeps Apply enabled but lists the missing files when the application is not ready", () => {
    const html = render({ missing: ["resume PDF (Jordan-Example-Resume-*.pdf)", "claims.md"] });
    expect(applyButton(html)).not.toContain("disabled");
    expect(html).toContain("Tailor first:");
    expect(html).toContain("resume PDF (Jordan-Example-Resume-*.pdf)");
    expect(html).toContain("claims.md");
  });
  it("shows no notice when nothing is missing", () => {
    expect(render()).not.toContain("Tailor first");
  });
  it("is disabled while opening", () => {
    const html = render({ busy: true });
    expect(applyButton(html)).toContain("disabled");
    expect(html).toContain("Opening");
  });
  it("shows the extension outcome and the fallback outcome", () => {
    const ext = render({ result: { how: "extension", message: "Opened in a new tab. Click the Steadyhand icon to fill." } });
    expect(ext).toContain("Opened in a new tab. Click the Steadyhand icon to fill.");
    expect(ext).toContain('data-how="extension"');
    const tab = render({ result: { how: "tab", message: "Opened in a new tab without the extension (extension not detected)." } });
    expect(tab).toContain("extension not detected");
    expect(tab).toContain('data-how="tab"');
  });
  it("escapes the file names it lists", () => {
    expect(render({ missing: ["<script>x</script>"] })).not.toContain("<script>x");
  });
});
