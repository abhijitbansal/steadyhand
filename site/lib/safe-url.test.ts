import { describe, expect, it } from "vitest";
import { safeHref } from "./safe-url";

describe("safeHref", () => {
  it.each(["https://example.com/jobs/1", "http://example.com/a?b=c"])("allows %s", (url) => {
    expect(safeHref(url)).toBe(new URL(url).href);
  });

  it.each(["javascript:alert(1)", "data:text/html,<b>x</b>", "ftp://example.com/x", "not a url", "", "//example.com"])(
    "rejects %s",
    (url) => {
      expect(safeHref(url)).toBeNull();
    },
  );
});
