import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JobPageLink } from "@local/components/JobPageLink";

const render = (job: { apply_url?: string | null; urls?: string[] }) =>
  renderToStaticMarkup(<JobPageLink job={{ apply_url: null, urls: [], ...job }} company="Acme" />);

describe("JobPageLink", () => {
  it("opens the stored application link in a new tab", () => {
    const html = render({ apply_url: "https://jobs.example.test/acme/form", urls: ["https://jobs.example.test/acme/1"] });
    expect(html).toContain('href="https://jobs.example.test/acme/form"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("noopener");
  });

  it("falls back to the first posting that is not on LinkedIn", () => {
    const html = render({ urls: ["https://www.linkedin.com/jobs/view/1", "https://jobs.example.test/acme/1"] });
    expect(html).toContain('href="https://jobs.example.test/acme/1"');
  });

  it("names the company for a screen reader", () => {
    expect(render({ urls: ["https://jobs.example.test/acme/1"] })).toContain('aria-label="Job page for Acme (opens in a new tab)"');
  });

  it.each([
    ["only LinkedIn postings", { urls: ["https://www.linkedin.com/jobs/view/1"] }],
    ["no link at all", {}],
    ["a stored link that is not http(s)", { apply_url: "javascript:alert(1)" }],
  ])("renders nothing with %s", (_name, job) => {
    expect(render(job)).toBe("");
  });
});
