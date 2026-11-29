import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import chrome from "@/content/chrome.json";
import NotFound from "@/app/not-found";
import { Footer } from "./Footer";
import { Footer as CaseFooter } from "./case/Frame";

describe("Footer", () => {
  it("the footer renders the chrome.json text and nothing else", () => {
    expect(renderToStaticMarkup(<Footer />)).toBe(
      `<footer class="site-footer" data-testid="site-footer">${chrome.footer}</footer>`,
    );
  });

  it("the case-study footer keeps its contact links and adds the same line under them", () => {
    const out = renderToStaticMarkup(<CaseFooter links={[]} />);
    expect(out).toContain('data-testid="footer"');
    expect(out.endsWith(`<p class="built" data-testid="site-footer">${chrome.footer}</p></footer>`)).toBe(true);
  });

  it("the not-found page carries the line once, and a case page's own footer does not add a second", () => {
    const count = (html: string) => html.split('data-testid="site-footer"').length - 1;
    expect(count(renderToStaticMarkup(<NotFound />))).toBe(1);
    expect(count(renderToStaticMarkup(<CaseFooter links={[]} />))).toBe(1);
  });

  it("chrome.json is one plain line of text and nothing else (the owner approves its wording; the test does not know it)", () => {
    expect(Object.keys(chrome)).toEqual(["footer"]);
    expect(chrome.footer.trim()).not.toBe("");
    expect(chrome.footer).not.toMatch(/[<>]/);
  });
});
