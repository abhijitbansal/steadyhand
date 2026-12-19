import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QueueCard } from "@local/components/QueueCard";

// Find application link re-reads the page when its run ends, so it asks for the router; a static render has no app router mounted.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

const enums = {
  stages: [{ id: "pursuing", label: "Pursuing", statuses: ["pursue", "tailored"], advance: { kind: "end" }, quiet: null, by_hand: null }],
  status_labels: {},
} as never;

const job: { id: string; company: string; title: string; status: string; score: number | null; apply_url: string | null; urls?: string[] } = {
  id: "2026-10-12-acme-ai-vp", company: "Acme AI", title: "VP Engineering", status: "tailored", score: 84, apply_url: "https://jobs.example.com/acme/1/apply",
};
const render = (over: Partial<typeof job> = {}) => renderToStaticMarkup(<QueueCard job={{ ...job, ...over } as never} enums={enums} />);
const anchors = (html: string) => html.match(/<a [^>]*>.*?<\/a>/g) ?? [];

describe("QueueCard", () => {
  it("the whole card is one link to the job page: the company name, stretched over the card", () => {
    const html = render();
    const links = anchors(html).filter((a) => a.includes('class="stretch"'));
    expect(links).toHaveLength(1);
    expect(links[0]).toContain('href="/jobs/2026-10-12-acme-ai-vp"');
    expect(links[0]).toContain(">Acme AI<");
    expect(html).toContain('data-stretch=""');
  });

  it("Open application is a separate link, outside the stretched one, that opens in a new tab safely", () => {
    const [stretched, open] = anchors(render());
    expect(open).toContain('href="https://jobs.example.com/acme/1/apply"');
    expect(open).toContain('target="_blank"');
    expect(open).toContain('rel="noreferrer noopener"');
    expect(stretched).not.toContain("Open application");
    expect(render()).not.toMatch(/<a [^>]*>[^<]*<a /); // no link inside a link
  });

  it("shows how the job was found as a chip, the first label plus a count, and none without a source", () => {
    const html = render({ sources: ["linkedin-alert", "ats"] } as never);
    expect(html).toContain('<span class="chip" title="LinkedIn job alert, Auto search (company job board)">LinkedIn job alert +1</span>');
    expect(render()).not.toContain("LinkedIn job alert");
    expect(anchors(html)).toHaveLength(2);
  });

  it("a card with no application link has the one link and a plain note", () => {
    const html = render({ apply_url: null });
    expect(anchors(html)).toHaveLength(1);
    expect(html).toContain("Needs an application link");
  });

  it("the queue card shows a needs-an-application-link badge for a LinkedIn-only job", () => {
    const html = render({ apply_url: null, urls: ["https://www.linkedin.com/jobs/view/123"] });
    expect(html).toContain("Needs an application link");
    expect(html).toContain('<span class="chip" data-tone="due">Needs an application link</span>'); // a warning tone, unlike the stage chip
    expect(html).toContain("Open the job to add one.");
    expect(html).not.toContain("No application link yet"); // one message, not a badge plus a second line saying the same
    expect(anchors(html)).toHaveLength(1);
  });

  it("a job with a usable link has no badge, and a posting url on a company site is the link when apply_url is empty", () => {
    expect(render()).not.toContain("Needs an application link");
    const html = render({ apply_url: null, urls: ["https://www.linkedin.com/jobs/view/1", "https://boards.example.test/acme/jobs/5"] });
    expect(html).not.toContain("Needs an application link");
    expect(anchors(html)[1]).toContain('href="https://boards.example.test/acme/jobs/5"');
  });

  it("an application link that is not http(s) is not rendered", () => {
    const html = render({ apply_url: "javascript:alert(1)" });
    expect(html).not.toContain("javascript:");
    expect(anchors(html)).toHaveLength(1);
  });

  it("a LinkedIn-only card offers Find application link when the page can start one, and no other card does", () => {
    const findLink = { csrf: "tok", availability: { available: true, reason: null, hint: null } };
    const linkedinOnly = { apply_url: null, urls: ["https://www.linkedin.com/jobs/view/123"] };
    const withButton = (over: Partial<typeof job> = {}) => renderToStaticMarkup(<QueueCard job={{ ...job, ...over } as never} enums={enums} findLink={findLink} />);
    expect(withButton(linkedinOnly)).toContain('data-testid="find-link"');
    expect(withButton(linkedinOnly)).toContain(">Find application link<");
    expect(render(linkedinOnly)).not.toContain("Find application link"); // the page offered no search
    expect(withButton()).not.toContain("Find application link"); // a usable link
    expect(withButton({ apply_url: null, urls: [] })).not.toContain("Find application link"); // nothing to search from
    expect(withButton({ apply_url: null, urls: ["https://www.linkedin.com/jobs/view/1", "https://boards.example.test/acme/jobs/5"] })).not.toContain("Find application link");
    expect(anchors(withButton(linkedinOnly))).toHaveLength(1); // a button is not a link
  });

  it("a card whose job has a found link waiting says so, since the card itself shows no Confirm", () => {
    const html = render({ apply_url: null, urls: ["https://www.linkedin.com/jobs/view/123"], apply_url_suggested: "https://careers.acme.example/1" } as never);
    expect(html).toContain("A found link is waiting: open the job to confirm it.");
    expect(html).not.toContain("Open the job to add one.");
  });

  it("shows the stage and the score", () => {
    const html = render();
    expect(html).toContain("Pursuing · tailored");
    expect(html).toContain(">84<");
    expect(render({ score: null })).toContain(">–<");
  });
});
