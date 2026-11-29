import { describe, expect, it } from "vitest";
import { contactLinks, titleFor, whoFrom } from "./contact";

// A fictional identity: no test here depends on whose workspace built the site.
const JORDAN = {
  displayName: "Jordan Example",
  fileStem: "Jordan-Example",
  contactEmail: "jordan@example.com",
  website: "https://jordan.example.com",
  linkedin: "https://linkedin.com/in/jordan-example",
};

describe("contactLinks", () => {
  it("lists the website, LinkedIn and the email, in that order, as the banner and footer show them", () => {
    expect(contactLinks(JORDAN)).toEqual([
      { label: "jordan.example.com", href: "https://jordan.example.com" },
      { label: "LinkedIn", href: "https://linkedin.com/in/jordan-example" },
      { label: "jordan@example.com", href: "mailto:jordan@example.com" },
    ]);
  });

  it("omits a link whose value is null", () => {
    expect(contactLinks({ ...JORDAN, website: null, linkedin: null })).toEqual([{ label: "jordan@example.com", href: "mailto:jordan@example.com" }]);
    expect(contactLinks({ ...JORDAN, contactEmail: null })).toHaveLength(2);
    expect(contactLinks({ ...JORDAN, website: null, linkedin: null, contactEmail: null })).toEqual([]);
  });

  it("labels the website by its host, without a leading www, and keeps a path", () => {
    expect(contactLinks({ ...JORDAN, website: "https://www.jordan.example.com", linkedin: null, contactEmail: null })[0].label).toBe("jordan.example.com");
    expect(contactLinks({ ...JORDAN, website: "https://example.com/jordan/", linkedin: null, contactEmail: null })[0]).toEqual({
      label: "example.com/jordan", href: "https://example.com/jordan/",
    });
  });

  it("never links an address that is not https (the site reads a file the owner edits)", () => {
    expect(contactLinks({ ...JORDAN, website: "javascript:alert(1)", linkedin: "http://x.example", contactEmail: null })).toEqual([]);
  });
});

describe("contactLinks email", () => {
  const emailLinks = (contactEmail: string) => contactLinks({ website: null, linkedin: null, contactEmail });

  it.each(["jordan@example.com", "first.last+jobs@mail.example.co.uk", "j_o-r@example.io"])("links one plain address: %s", (address) => {
    expect(emailLinks(address)).toEqual([{ label: address, href: `mailto:${address}` }]);
  });

  it.each([
    "jordan@example.com?bcc=x@y.com", "jordan@example.com?body=hi", "a@b.com&cc=x@y.com", "a@b.com#frag", "a%40b.com@example.com",
    "jordan @example.com", "jordan@example.com ", "jordan@example.com\n", "<jordan@example.com>", "jordan@example.com>", "a@b.com,c@d.com",
    "jordan", "@example.com", "jordan@", "jordan@example", "jordan@@example.com",
  ])("leaves the email link out for %j (a mailto: with extra fields or a list)", (address) => {
    expect(emailLinks(address)).toEqual([]);
  });

  it("keeps the other links when the email is refused", () => {
    expect(contactLinks({ ...JORDAN, contactEmail: "a@b.com?bcc=x@y.com" })).toHaveLength(2);
  });
});

describe("titleFor", () => {
  it("is the name and the word build", () => {
    expect(titleFor("Jordan Example")).toBe("Jordan Example — build");
  });
});

describe("whoFrom", () => {
  it("reads the six keys of identity.json", () => {
    const who = whoFrom({
      display_name: "Jordan Example", file_stem: "Jordan-Example", show_credit: true,
      contact_email: "jordan@example.com", website: "https://jordan.example.com", linkedin: "https://linkedin.com/in/jordan-example",
    });
    expect(who).toEqual(JORDAN);
  });

  it("turns a missing, null, empty or non-text value into null, and a missing name into an empty one", () => {
    expect(whoFrom({ display_name: "Sam Q", file_stem: "", website: 5, linkedin: null })).toEqual({
      displayName: "Sam Q", fileStem: null, contactEmail: null, website: null, linkedin: null,
    });
    expect(whoFrom({}).displayName).toBe("");
  });
});
