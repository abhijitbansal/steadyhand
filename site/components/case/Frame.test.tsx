import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ContactLink } from "@/lib/contact";
import { ContactBanner, Footer, TopBar } from "./Frame";

const LINKS: ContactLink[] = [
  { label: "jordan.example.com", href: "https://jordan.example.com" },
  { label: "LinkedIn", href: "https://linkedin.com/in/jordan-example" },
  { label: "jordan@example.com", href: "mailto:jordan@example.com" },
];

describe("TopBar", () => {
  it("shows the person's name and the line on the right", () => {
    const html = renderToStaticMarkup(<TopBar name="Jordan Example" right="For Acme · Oct 2026" />);
    expect(html).toContain("<span>Jordan Example</span>");
    expect(html).toContain("For Acme · Oct 2026");
  });
});

describe("ContactBanner", () => {
  it("names the person in its label and lists each link", () => {
    const html = renderToStaticMarkup(<ContactBanner name="Jordan Example" links={LINKS} />);
    expect(html).toContain('aria-label="Contact Jordan Example"');
    for (const link of LINKS) expect(html).toContain(`<a href="${link.href}">${link.label}</a>`);
  });

  it("shows no links when the person set none", () => {
    expect(renderToStaticMarkup(<ContactBanner name="Jordan Example" links={[]} />)).not.toContain("<a ");
  });
});

describe("case-study Footer", () => {
  it("lists the same links under the page", () => {
    const html = renderToStaticMarkup(<Footer links={LINKS} />);
    for (const link of LINKS) expect(html).toContain(`<a href="${link.href}">${link.label}</a>`);
  });
});
