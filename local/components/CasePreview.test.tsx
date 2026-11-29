import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CasePreview } from "@local/components/CasePreview";

const VIEW = {
  company: "Acme", role: "VP Engineering", appliedMonth: "November 2026", why: "Because of agents.",
  fit: [{ need: "Build teams", evidence: "Built a team from zero" }],
  timeline: [{ text: "Found", date: "October 2026" }],
  resume: [{ kind: "p", text: "Resume line" }], cover: [{ kind: "p", text: "Cover line" }], intro: "Hello from the intro.",
};
const OWNER = {
  display_name: "Jordan Example", file_stem: "Jordan-Example", contact_email: "jordan@example.com",
  website: "https://jordan.example.com", linkedin: "https://linkedin.com/in/jordan-example",
};
const render = (owner: typeof OWNER | null = OWNER) => renderToStaticMarkup(<CasePreview jobId="2026-10-21-acme-vp" view={VIEW as never} owner={owner} />);

describe("CasePreview", () => {
  it("names the person and links their contact details from the workspace's owner file, as the hosted page does", () => {
    const html = render();
    expect(html).toContain("<span>Jordan Example</span>");
    expect(html).toContain('aria-label="Contact Jordan Example"');
    expect(html).toContain('<a href="https://jordan.example.com">jordan.example.com</a>');
    expect(html).toContain('<a href="mailto:jordan@example.com">jordan@example.com</a>');
  });

  it("leaves a contact link out when the owner file has none, and still renders without an owner file", () => {
    const html = render({ ...OWNER, website: null as never, linkedin: null as never });
    expect(html).not.toContain("LinkedIn");
    expect(render(null)).toContain("Acme");
  });

  it("leaves the mailto link out unless the contact email is one plain address", () => {
    for (const bad of ["jordan@example.com?bcc=x@y.com", "a@b.com&cc=c@d.com", "a@b.com#x", "a@b.com <x>", "a b@example.com", "a%40b.com@example.com"]) {
      const html = render({ ...OWNER, contact_email: bad });
      expect(html, bad).not.toContain("mailto:");
      expect(html, bad).toContain("jordan.example.com");
    }
    expect(render({ ...OWNER, contact_email: "jordan@example.com" })).toContain('href="mailto:jordan@example.com"');
  });

  it("shows what the case page shows for this job", () => {
    const html = render();
    for (const text of ["Acme", "VP Engineering", "Hello from the intro.", "Because of agents.", "Build teams", "Built a team from zero", "Resume line"]) {
      expect(html).toContain(text);
    }
  });

  it("puts Highlights between Why and Fit and the documents before the timeline row", () => {
    const html = renderToStaticMarkup(<CasePreview jobId="2026-10-21-acme-vp" view={{ ...VIEW, highlights: ["A (Globex)"] } as never} owner={OWNER} />);
    const at = (marker: string) => {
      const index = html.indexOf(marker);
      expect(index, `${marker} is in the preview`).toBeGreaterThanOrEqual(0);
      return index;
    };
    const order = ["<dt>Why</dt>", "<dt>Highlights</dt>", "<dt>Fit</dt>", 'data-testid="documents"', 'data-testid="how"'].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("A (Globex)");
    expect(html).not.toContain('data-testid="system-row"');
  });

  it("renders without the Highlights row for a view from an older jf that has no highlights", () => {
    const html = render();
    expect(html).not.toContain("<dt>Highlights</dt>");
    expect(html).not.toContain('data-testid="highlights"');
    expect(html).toContain("<dt>Fit</dt>");
    expect(html).toContain('data-testid="how"');
  });

  it("leaves the timeline row out when the job's case.yaml says show_system: false, as the hosted page does", () => {
    const html = renderToStaticMarkup(<CasePreview jobId="2026-10-21-acme-vp" view={{ ...VIEW, showSystem: false } as never} owner={OWNER} />);
    expect(html).not.toContain('data-testid="how"');
    expect(html).toContain('data-testid="documents"');
  });

  it("says plainly that this is a preview and that nothing is published", () => {
    const html = render();
    expect(html).toContain('data-testid="case-preview-banner"');
    expect(html).toMatch(/not published/i);
  });

  it("its resume link opens the draft render in a tab and never downloads it under the real name", () => {
    const html = render();
    expect(html).toContain('href="/api/draft-pdf?job=2026-10-21-acme-vp&amp;doc=resume"');
    expect(html).not.toContain('href="/c/');
    expect(html).not.toContain("download=");
    expect(html).toMatch(/Open draft resume/);
  });
});
