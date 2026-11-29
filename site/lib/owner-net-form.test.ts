import { describe, expect, it } from "vitest";
import { parseOwnerNetForm, sameOrigin } from "./owner-net-form";

const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};

describe("parseOwnerNetForm", () => {
  it("reads a mark with a trimmed label", () => {
    expect(parseOwnerNetForm(form({ action: "mark", net: "203.0.113.7", label: "  home  " }))).toEqual({
      kind: "mark", net: "203.0.113.7", label: "home",
    });
  });

  it("reads a mark with no label as null", () => {
    expect(parseOwnerNetForm(form({ action: "mark", net: "2001:db8:abcd:12::/64", label: "" }))).toEqual({
      kind: "mark", net: "2001:db8:abcd:12::/64", label: null,
    });
  });

  it("reads an unmark", () => {
    expect(parseOwnerNetForm(form({ action: "unmark", net: "203.0.113.7" }))).toEqual({ kind: "unmark", net: "203.0.113.7" });
  });

  it("rejects an unknown action, a missing net and a value that is not a network key", () => {
    expect(parseOwnerNetForm(form({ action: "drop", net: "203.0.113.7" }))).toBeNull();
    expect(parseOwnerNetForm(form({ action: "mark" }))).toBeNull();
    expect(parseOwnerNetForm(form({ action: "mark", net: "2001:db8::1" }))).toBeNull();
    expect(parseOwnerNetForm(form({ action: "unmark", net: "<script>" }))).toBeNull();
  });
});

describe("sameOrigin", () => {
  const post = (headers: Record<string, string>) => new Request("https://build.example.com/mc/owner-ip", { method: "POST", headers });

  it("accepts a post whose Origin is the site itself", () => {
    expect(sameOrigin(post({ origin: "https://build.example.com" }))).toBe(true);
  });

  it("refuses a post from another origin or with no Origin header", () => {
    expect(sameOrigin(post({ origin: "https://evil.example.net" }))).toBe(false);
    expect(sameOrigin(post({}))).toBe(false);
  });
});
