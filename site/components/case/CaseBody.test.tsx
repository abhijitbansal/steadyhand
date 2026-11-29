import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import replay from "@/content/replay.json";
import story from "@/content/story.json";
import type { CompanyDossier, Dossier, PublicBundle, ReplayData, StoryContent } from "@/lib/types";
import { CaseBody } from "./CaseBody";

const T = "a".repeat(22);
const COMPANY: CompanyDossier = {
  kind: "company", company: "Acme", role: "VP Engineering", appliedMonth: "Oct 2026", why: "Why text.",
  fit: [{ need: "Lead teams", evidence: "Led a team" }], timeline: [{ text: "Found on a public job board", date: "2026-10-01" }],
  resume: [{ t: "p", text: "Resume line" }], cover: [{ t: "p", text: "Cover line" }], showSystem: true, coverPdf: false,
  highlights: ["Led a team (Acme)", "Shipped tools (Globex)"],
};
const GENERAL: Dossier = { kind: "general", appliedMonth: "Oct 2026", resume: [{ t: "p", text: "Resume line" }] };
const COUNTS: PublicBundle = { as_of_week: "2026-W44", jobs_found: 10, scored: 8, skipped: 2, pursued: 3, applied: 1, by_status: {}, by_source: {} };
const SYSTEM = { token: T, story: story as StoryContent, counts: COUNTS };
const REPLAY = replay as unknown as ReplayData;
const DOCUMENTS = <div data-testid="documents" />;
const LINKS = [{ label: "Website", href: "https://example.com" }];

function render(over: Partial<Parameters<typeof CaseBody>[0]> = {}): string {
  return renderToStaticMarkup(
    <CaseBody dossier={COMPANY} intro="Hello." now="Now text." name="Jordan Example" links={LINKS} replay={null} system={SYSTEM} documents={DOCUMENTS} {...over} />,
  );
}

const at = (html: string, marker: string) => {
  const index = html.indexOf(marker);
  expect(index, `${marker} is in the page`).toBeGreaterThanOrEqual(0);
  return index;
};

describe("CaseBody, a company page", () => {
  it("orders Why, Highlights, Fit, Documents, then the two collapsed rows", () => {
    const html = render();
    const order = ["<dt>Why</dt>", "<dt>Highlights</dt>", "<dt>Fit</dt>", 'data-testid="documents"', 'data-testid="how"', 'data-testid="system-row"'].map((m) => at(html, m));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps both rows closed", () => {
    const html = render();
    expect(html.match(/<details[^>]*>/g)).toHaveLength(2);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("names the rows in their summaries and puts the timeline and the system inside them", () => {
    const html = render();
    const how = html.slice(at(html, 'data-testid="how"'), at(html, 'data-testid="system-row"'));
    expect(how).toContain("<summary>How this application moved</summary>");
    expect(how).toContain('data-testid="timeline"');
    const system = html.slice(at(html, 'data-testid="system-row"'));
    expect(system).toContain("<summary>The system behind this application</summary>");
    expect(system).toContain('data-testid="diagram"');
    expect(system).toContain('loading="lazy"');
  });

  it("with no system data renders the how row and no system row", () => {
    const html = render({ system: null });
    expect(html).toContain('data-testid="how"');
    expect(html).not.toContain('data-testid="system-row"');
    expect(html.match(/<details[^>]*>/g)).toHaveLength(1);
  });

  it("renders no Highlights row for an empty list", () => {
    const html = render({ dossier: { ...COMPANY, highlights: [] } });
    expect(html).not.toContain('data-testid="highlights"');
    expect(html).not.toContain("<dt>Highlights</dt>");
    expect(html).toContain("<dt>Fit</dt>");
  });

  it("renders each Highlights bullet as text, escaped", () => {
    const html = render({ dossier: { ...COMPANY, highlights: ["<b>x</b> (Acme)"] } });
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt; (Acme)");
    expect(html).not.toContain("<b>x</b>");
    const list = html.slice(at(html, 'data-testid="highlights"'));
    expect(list.slice(0, list.indexOf("</ul>")).match(/<li>/g)).toHaveLength(1);
  });

  it("show_system false removes the timeline row and the system row", () => {
    const html = render({ dossier: { ...COMPANY, showSystem: false } });
    for (const marker of ['data-testid="how"', 'data-testid="system-row"', 'data-testid="timeline"', 'data-testid="diagram"', "<details"]) {
      expect(html).not.toContain(marker);
    }
    expect(html).toContain("<dt>Why</dt>");
    expect(html).toContain('data-testid="documents"');
  });

  it("shows the title block, the intro and the footer", () => {
    const html = render();
    expect(html).toContain("<h1>Acme</h1>");
    expect(html).toContain('data-testid="intro"');
    expect(html).toContain('data-testid="footer"');
  });
});

describe("CaseBody, the general page", () => {
  const general = (over: Partial<Parameters<typeof CaseBody>[0]> = {}) => render({ dossier: GENERAL, replay: REPLAY, headline: "A headline.", ...over });

  it("shows Now, the documents, then the two collapsed rows with the general summaries", () => {
    const html = general();
    const order = ["<dt>Now</dt>", 'data-testid="documents"', 'data-testid="how"', 'data-testid="system-row"'].map((m) => at(html, m));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("<summary>How an application moves</summary>");
    expect(html).toContain("<summary>The system</summary>");
    expect(html).toContain('data-testid="replay"');
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("has no Highlights or Fit row", () => {
    const html = general();
    expect(html).not.toContain("<dt>Highlights</dt>");
    expect(html).not.toContain("<dt>Fit</dt>");
    expect(html).not.toContain('data-testid="highlights"');
    expect(html).not.toContain('data-testid="fit"');
  });
});
