import { describe, expect, it } from "vitest";
import { strip } from "./strip.js";

describe("strip removes comments and nothing else", () => {
  it("removes line and block comments", () => {
    expect(strip("a(); // el.click()\nb();")).toBe("a(); \nb();");
    expect(strip("a(); /* el.click() */ b();")).not.toContain("click");
    expect(strip("/* one\ntwo */\nc();").split("\n").map((line) => line.trim())).toEqual(["", "", "c();"]);
  });

  it("keeps a // inside a string: a URL is code, not a comment", () => {
    expect(strip('const u = "http://127.0.0.1:4827"; go(u);')).toBe('const u = "http://127.0.0.1:4827"; go(u);');
    expect(strip("const u = 'http://x'; // note\nrun();")).toBe("const u = 'http://x'; \nrun();");
    expect(strip("const u = `${a}//${b}`; client.runStart(id);")).toBe("const u = `${a}//${b}`; client.runStart(id);");
  });

  it("code after a string that holds // is still seen (the old rule hid the rest of the line)", () => {
    expect(strip('x = "http://a"; client.runStart(id);')).toContain("client.runStart(id)");
    expect(strip('x = "/*"; client.runStart(id); y = "*/";')).toContain("client.runStart(id)");
  });

  it("keeps a // or /* inside a regular expression literal", () => {
    expect(strip("const r = /^#!?\\//; go();")).toBe("const r = /^#!?\\//; go();");
    expect(strip('if (token === "*/*" || x) return;')).toBe('if (token === "*/*" || x) return;');
    expect(strip("return /a\\/\\/b/.test(s); // c")).toBe("return /a\\/\\/b/.test(s); ");
    expect(strip("const r = /[/]x/; go();")).toBe("const r = /[/]x/; go();");
  });

  it("treats a slash after a name or a bracket as division, not a regular expression", () => {
    expect(strip("const half = total / 2; // c")).toBe("const half = total / 2; ");
    expect(strip("const q = (a + b) / c; // c\nnext();")).toBe("const q = (a + b) / c; \nnext();");
  });

  it("a template literal with a template inside it (as match.js and view-watch.js have) still ends where it should", () => {
    expect(strip("return `${p}//${h}${q ? `?${q}` : \"\"}${r}`; // note\nclient.runStart(id);")).toBe("return `${p}//${h}${q ? `?${q}` : \"\"}${r}`; \nclient.runStart(id);");
    expect(strip("x = `a ${b ? `c` : \"d\"} e`; y(); // c\nz();")).toBe("x = `a ${b ? `c` : \"d\"} e`; y(); \nz();");
  });

  it("keeps escaped quotes inside strings", () => {
    expect(strip('x = "a\\" // b"; y();')).toBe('x = "a\\" // b"; y();');
  });

  it("keeps the line structure: every newline survives", () => {
    const code = "a();\n// c\n/* d\ne */\nb();\n";
    expect(strip(code).match(/\n/g)).toHaveLength(code.match(/\n/g).length);
  });
});
