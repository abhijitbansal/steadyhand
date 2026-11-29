import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Block } from "@/lib/types";
import { Documents } from "./Documents";

const resume: Block[] = [{ t: "p", text: "Resume text" }];
const cover: Block[] = [{ t: "p", text: "Dear team," }];
const T = "a".repeat(22);

describe("Documents downloads", () => {
  it("gives each tab its own download, named for the company and role", () => {
    const html = renderToStaticMarkup(
      <Documents token={T} resume={resume} cover={cover} downloads={{ resume: "Jordan-Example-Resume-Acme-VP.pdf", cover: "Jordan-Example-Cover-Letter-Acme-VP.pdf" }} />,
    );
    expect(html).toContain(`href="/c/${T}/resume.pdf" download="Jordan-Example-Resume-Acme-VP.pdf">Download resume (PDF)</a>`);
    expect(html).toMatch(new RegExp(`href="/c/${T}/cover\\.pdf" download="Jordan-Example-Cover-Letter-Acme-VP\\.pdf"[^>]*>Download cover letter \\(PDF\\)</a>`));
    expect((html.match(/Download resume/g) ?? []).length).toBe(1);
  });

  it("hides the cover download until its tab is open", () => {
    const html = renderToStaticMarkup(
      <Documents token={T} resume={resume} cover={cover} downloads={{ resume: "r.pdf", cover: "c.pdf" }} />,
    );
    expect(html).toMatch(/<a [^>]*hidden=""[^>]*>Download cover letter \(PDF\)<\/a>/);
    expect(html).not.toMatch(/<a [^>]*hidden=""[^>]*>Download resume \(PDF\)<\/a>/);
  });

  it("offers no cover download when the link has no cover PDF", () => {
    const html = renderToStaticMarkup(<Documents token={T} resume={resume} cover={cover} downloads={{ resume: "r.pdf", cover: null }} />);
    expect(html).not.toContain("Download cover letter");
    expect(html).toContain("Download resume (PDF)");
  });

  it("without a downloads prop names the resume from the file stem, as for a general link", () => {
    const withStem = renderToStaticMarkup(<Documents token={T} resume={resume} cover={null} fileStem="Jordan-Example" />);
    expect(withStem).toContain('download="Jordan-Example-Resume.pdf"');
    const without = renderToStaticMarkup(<Documents token={T} resume={resume} cover={null} />);
    expect(without).toContain('download="Resume.pdf"');
  });

  it("keeps the manager preview's draft link and no downloads", () => {
    const html = renderToStaticMarkup(<Documents token="preview" previewPdfHref="/api/draft-pdf?job=j&doc=resume" resume={resume} cover={cover} />);
    expect(html).toContain("Open draft resume (PDF)");
    expect(html).not.toContain("download=");
  });
});
