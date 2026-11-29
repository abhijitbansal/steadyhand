import { describe, expect, it } from "vitest";
import { explainIds, jsxTags, staticAttr, tagProblems } from "./jsx-tags";

const scan = (src: string, names = ["Block", "Fold", "Section"]) => jsxTags(src, names);
const rules = { needsId: true };

describe("jsxTags", () => {
  it("reads a tag whose props hold an arrow function and a generic before the id", () => {
    const [tag] = scan('<Block hint={() => x} cast={y as Array<string>} id="late" info={explain("late")}>body</Block>');
    expect(tag.attrs.get("id")).toBe('"late"');
    expect(tag.attrs.get("info")).toBe('{explain("late")}');
    expect(staticAttr(tag, "id")).toBe("late");
    expect(tag.text.endsWith('info={explain("late")}>')).toBe(true);
  });

  it("reads a multi-line tag, a self-closing one, a bare attribute and a spread", () => {
    const tags = scan('<Section\n  id="a"\n  {...rest}\n  open\n  info={explain("a")}\n/>\n<Fold id="b" info={i}>x</Fold>');
    expect(tags.map((t) => staticAttr(t, "id"))).toEqual(["a", "b"]);
    expect(tags[0].attrs.get("open")).toBe("true");
    expect(tags[0].attrs.has("...")).toBe(true);
    expect(tags[1].line).toBe(7);
  });

  it("skips braces and angle brackets inside strings and template literals", () => {
    const [tag] = scan('<Block title={`a } > ${b > c ? "}" : "{"} z`} id="s" info={x}>');
    expect(staticAttr(tag, "id")).toBe("s");
  });

  it("does not count a tag written in a line comment, a block comment, a multi-line block comment, a string, or under a longer component name", () => {
    const src = [
      '// <Block id="x">',
      '/** <Section id="y"> */',
      '/*',
      ' * <Fold id="z">',
      ' */',
      'const s = "<Block id=\'q\'>";',
      '<BlockQuote id="q" />',
      '<Block.Item id="w" />',
    ].join("\n");
    expect(scan(src)).toEqual([]);
  });

  it("scans a tag that follows a comment on the same line", () => {
    const [tag] = scan('{/* c */} <Block id="x" info={i}>');
    expect(staticAttr(tag, "id")).toBe("x");
  });

  it("scans a tag that follows a URL in a string on the same line (the // of https:// is not a comment)", () => {
    const [tag] = scan('<a href="https://x">link</a><Block id="y" info={i}>');
    expect(staticAttr(tag, "id")).toBe("y");
  });

  it("scans a tag after a multi-line block comment ends, and keeps line numbers", () => {
    const [tag] = scan('/* one\n two */ <Section id="after" info={i} />');
    expect(tag.line).toBe(2);
  });

});

describe("tagProblems (the coverage rule fires on planted input)", () => {
  it("flags a Section without info", () => {
    const problems = tagProblems("p.tsx", scan('<Section id="a" title="A">x</Section>'), rules);
    expect(problems).toEqual(["p.tsx:1 <Section> has no info="]);
  });

  it("still flags a missing info when a prop with an arrow function comes before the id", () => {
    const problems = tagProblems("p.tsx", scan('<Block hint={() => x} id="late" title="T">x</Block>'), rules);
    expect(problems).toEqual(["p.tsx:1 <Block> has no info="]);
  });

  it("accepts a tag that has an id and an info", () => {
    expect(tagProblems("p.tsx", scan('<Block hint={() => x} id="late" info={explain("late")}>x</Block>'), rules)).toEqual([]);
  });

  it("flags a dynamic id unless its expression is allow-listed", () => {
    const tags = scan('<Block id={`x-${n}`} info={i}>x</Block>');
    expect(tagProblems("p.tsx", tags, rules).join()).toMatch(/dynamic id/);
    expect(tagProblems("p.tsx", tags, { needsId: true, allowedDynamicIds: ["{`x-${n}`}"] })).toEqual([]);
  });

  it("flags a tag with no id when one is needed, and not when it is not (a Page has no id)", () => {
    expect(tagProblems("p.tsx", scan('<Block info={i}>x</Block>'), rules).join()).toMatch(/no id/);
    expect(tagProblems("p.tsx", scan('<Page title="T" info={explain("t")}>x</Page>', ["Page"]), { needsId: false })).toEqual([]);
  });

  it("flags an info that asks for another id", () => {
    const problems = tagProblems("p.tsx", scan('<Block id="a" info={explain("b")}>x</Block>'), rules);
    expect(problems.join()).toMatch(/id "a" but info= asks for "b"/);
  });
});

describe("explainIds", () => {
  it("collects every explain(...) call", () => {
    expect(explainIds('x = explain("a-b"); y(explain("c"))')).toEqual(["a-b", "c"]);
  });
});
