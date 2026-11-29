import { describe, expect, it, vi } from "vitest";
import { pageHref, pdfHref } from "./links";

const TOKEN = "SyntheticToken-AAAA001";

describe("owner links to the deployed pages", () => {
  it("opens the page with ?preview=1 so an owner visit is not logged as an open", () => {
    expect(pageHref(TOKEN)).toBe(`/c/${TOKEN}?preview=1`);
  });

  it("opens the resume PDF with ?preview=1 so it is not counted as a download", () => {
    expect(pdfHref(TOKEN)).toBe(`/c/${TOKEN}/resume.pdf?preview=1`);
  });

  it.each(["", "short", "has space in it 1234567", "../etc/passwd/xxxxxxxxxxxxxx", `${TOKEN}"onmouseover="x`])(
    "returns null for a value that is not a token: %j",
    (bad) => {
      expect(pageHref(bad)).toBeNull();
      expect(pdfHref(bad)).toBeNull();
    },
  );
});

import { absoluteCardLinks, caseLinkFor, caseLinkHref, cardLinksFor, ownerCardLinks, siteOrigin } from "./links";

const OTHER = "Zz9_-abcdefghijklmnopqr";

describe("ownerCardLinks", () => {
  it("maps a job id to its relative ?preview=1 page link", () => {
    expect(ownerCardLinks([{ id: "a", link_token: TOKEN }, { id: "b", link_token: OTHER }])).toEqual({
      a: `/c/${TOKEN}?preview=1`,
      b: `/c/${OTHER}?preview=1`,
    });
  });

  it("skips null tokens and any token that is not well formed", () => {
    expect(ownerCardLinks([
      { id: "none", link_token: null },
      { id: "short", link_token: "short" },
      { id: "inject", link_token: `${TOKEN}"onmouseover="x` },
      { id: "path", link_token: "../etc/passwd/xxxxxxxxxxxxxx" },
      { id: "missing" },
    ])).toEqual({});
  });
});

describe("siteOrigin", () => {
  it.each([
    ["https://build.example.com", "https://build.example.com"],
    ["https://build.example.com/", "https://build.example.com"],
    ["https://build.example.com/some/path?x=1", "https://build.example.com"],
    ["https://example.com:8443", "https://example.com:8443"],
  ])("accepts %s", (raw, want) => expect(siteOrigin(raw)).toBe(want));

  it.each([null, undefined, "", "http://build.example.com", "javascript:alert(1)", "https://user@evil.example", "https://user:pw@evil.example", "//evil.example", "not a url"])(
    "returns null for %j",
    (raw) => expect(siteOrigin(raw as string | null)).toBeNull(),
  );
});

describe("absoluteCardLinks", () => {
  const origin = "https://build.example.com";

  it("builds absolute ?preview=1 links from a valid site url", () => {
    expect(absoluteCardLinks([{ id: "a", link_token: TOKEN }], origin)).toEqual({ a: `${origin}/c/${TOKEN}?preview=1` });
  });

  it("gives no links without a valid https site url", () => {
    for (const bad of [null, "http://x.example", "https://u:p@x.example", "garbage"]) {
      expect(absoluteCardLinks([{ id: "a", link_token: TOKEN }], bad)).toEqual({});
    }
  });

  it("skips a malformed token even with a valid site url", () => {
    expect(absoluteCardLinks([{ id: "a", link_token: "nope" }], origin)).toEqual({});
  });
});

describe("caseLinkHref", () => {
  const ORIGIN = "https://build.example.com";

  it("accepts the relative form with or without an origin configured", () => {
    const href = `/c/${TOKEN}?preview=1`;
    expect(caseLinkHref(href)).toBe(href);
    expect(caseLinkHref(href, ORIGIN)).toBe(href);
  });

  it("accepts an absolute link only on the configured origin", () => {
    const href = `${ORIGIN}/c/${TOKEN}?preview=1`;
    expect(caseLinkHref(href, ORIGIN)).toBe(href);
    expect(caseLinkHref(href, `${ORIGIN}/some/path?x=1`)).toBe(href); // only the origin of the setting counts
  });

  it.each([
    [`https://evil.example/c/${TOKEN}?preview=1`, ORIGIN],
    [`https://build.example.com.evil.example/c/${TOKEN}?preview=1`, ORIGIN],
    [`https://build.example.com:8443/c/${TOKEN}?preview=1`, ORIGIN],
    [`https://build.example.com/c/${TOKEN}?preview=1`, undefined],
    [`https://build.example.com/c/${TOKEN}?preview=1`, null],
    [`https://build.example.com/c/${TOKEN}?preview=1`, ""],
    [`https://build.example.com/c/${TOKEN}?preview=1`, "http://build.example.com"],
    [`https://build.example.com/c/${TOKEN}?preview=1`, "https://other.example"],
  ])("rejects %j against the origin %j", (href, origin) => {
    expect(caseLinkHref(href, origin)).toBeNull();
  });

  it.each([
    "javascript:alert(1)",
    `http://build.example.com/c/${TOKEN}?preview=1`,
    `https://user@build.example.com/c/${TOKEN}?preview=1`,
    `https://build.example.com/other/${TOKEN}?preview=1`,
    `/c/${TOKEN}`,
    `/c/${TOKEN}?preview=1&x="onmouseover=1`,
    "/c/short?preview=1",
    `//evil.example/c/${TOKEN}?preview=1`,
    "",
  ])("rejects %j", (href) => {
    expect(caseLinkHref(href, ORIGIN)).toBeNull();
  });
});

describe("cardLinksFor", () => {
  it("builds links for the owner tier", () => {
    expect(cardLinksFor("owner", () => [{ id: "a", link_token: TOKEN }, { id: "b", link_token: "bad" }])).toEqual({ a: `/c/${TOKEN}?preview=1` });
  });

  it("never reads the owner rows for the shared tier", () => {
    const load = vi.fn(() => [{ id: "a", link_token: TOKEN }]);
    expect(cardLinksFor("shared", load)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });
});

describe("caseLinkFor", () => {
  const origin = "https://build.example.com";

  it("gives one job's absolute case-study link", () => {
    expect(caseLinkFor({ id: "a", link_token: TOKEN }, origin)).toBe(`${origin}/c/${TOKEN}?preview=1`);
  });

  it("gives null without a token, with a malformed token, or without a valid https site url", () => {
    expect(caseLinkFor({ id: "a", link_token: null }, origin)).toBeNull();
    expect(caseLinkFor({ id: "a", link_token: "bad" }, origin)).toBeNull();
    expect(caseLinkFor({ id: "a", link_token: TOKEN }, null)).toBeNull();
    expect(caseLinkFor({ id: "a", link_token: TOKEN }, "http://x.example")).toBeNull();
    expect(caseLinkFor({ id: "a", link_token: TOKEN }, "https://u:p@x.example")).toBeNull();
  });
});
