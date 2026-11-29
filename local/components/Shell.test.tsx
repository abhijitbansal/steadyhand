import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NAV, NavLinksView, isCurrent } from "@local/components/NavLinks";
import ErrorPage from "@local/app/error";
import { Nav, Page } from "@local/components/Shell";

describe("nav branch badge", () => {
  it("shows the session branch next to the local marker", () => {
    const html = renderToStaticMarkup(<Nav branch="jobs/2026-10-25-local" />);
    expect(html).toContain("jobs/2026-10-25-local");
    expect(html).toContain("lm-branch");
  });

  it("shows no badge without a branch", () => {
    const html = renderToStaticMarkup(<Nav branch={null} />);
    expect(html).not.toContain("lm-branch");
  });

  it("escapes the branch text", () => {
    const html = renderToStaticMarkup(<Nav branch={'<img src=x onerror=alert(1)>'} />);
    expect(html).not.toContain("<img");
  });
});

describe("nav links", () => {
  it("lists Dashboard, Queue, Find jobs, Contacts, Answer bank, Doctor, Pair and Help in that order", () => {
    expect(NAV.map((item) => item.label)).toEqual(["Dashboard", "Queue", "Find jobs", "Contacts", "Answer bank", "Doctor", "Pair", "Help"]);
    expect(NAV.map((item) => item.href)).toEqual(["/", "/queue", "/find", "/contacts", "/bank", "/doctor", "/pair", "/help"]);
  });

  it("the header links to /pair and carries no pairing card or token", () => {
    const html = renderToStaticMarkup(<Nav branch="jobs/x" />);
    expect(html).toContain('href="/pair"');
    expect(html).not.toContain("pair-card");
    expect(html).not.toContain("pair-token");
    expect(html).not.toContain("Pairing token");
    expect(html).not.toContain("type=\"password\"");
  });

  it("marks only the current page, and counts a job page as the Dashboard", () => {
    expect(isCurrent("/", "/")).toBe(true);
    expect(isCurrent("/", "/jobs/2026-10-08-brightline")).toBe(true);
    expect(isCurrent("/queue", "/")).toBe(false);
    expect(isCurrent("/pair", "/pair")).toBe(true);
    expect(isCurrent("/", "/queue")).toBe(false);
    expect(isCurrent("/", null)).toBe(false);
    const html = renderToStaticMarkup(<NavLinksView pathname="/queue" />);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>Queue</);
  });

  it("starts with a skip link to the main content", () => {
    expect(renderToStaticMarkup(<Nav />)).toMatch(/^<a class="lm-skip" href="#main">Skip to content<\/a>/);
    expect(renderToStaticMarkup(<Page title="Queue">x</Page>)).toContain('id="main"');
  });
});

describe("page frame", () => {
  it("gives every secondary page the same header: eyebrow, title, lede", () => {
    const html = renderToStaticMarkup(<Page title="Contacts" byline="3 on file" eyebrow="People">x</Page>);
    expect(html).toContain('<header class="page-head">');
    expect(html).toContain("<h1>Contacts</h1>");
    expect(html).toContain('<p class="lede">3 on file</p>');
    expect(html).toContain('<p class="eyebrow">People</p>');
  });
});

describe("header details", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "app", "local.css"), "utf8");

  it("the branch badge's title carries the full branch name, and the phone layout wraps it instead of cutting it", () => {
    const branch = "jobs/2026-10-25-a-rather-long-topic-name";
    expect(renderToStaticMarkup(<Nav branch={branch} />)).toContain(`title="The git branch this session works on: ${branch}"`);
    const phone = css.slice(css.indexOf("@media (max-width: 640px)"));
    expect(phone).not.toMatch(/\.lm-branch\s*\{[^}]*max-width:\s*\d+ch/);
    expect(phone).toMatch(/\.lm-branch\s*\{[^}]*white-space:\s*normal/);
  });

  it("the sticky header never covers a focus or skip-link target: the page keeps scroll padding for it, more on a phone", () => {
    expect(css).toMatch(/^html\s*\{\s*scroll-padding-top:/m);
    expect(css).toMatch(/--lm-nav-h:\s*\d+px/);
    const phone = css.slice(css.indexOf("@media (max-width: 640px)"));
    expect(phone).toMatch(/html\s*\{\s*scroll-padding-top:[^}]*--lm-nav-h-phone/);
  });

  it("the header honours reduced motion itself (it sits outside main.mc)", () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.lm-nav[^}]*transition:\s*none/);
  });

  it("the error page has the skip link's target", () => {
    expect(renderToStaticMarkup(<ErrorPage error={new Error("x")} reset={() => {}} />)).toContain('<main class="mc" id="main">');
  });
});
