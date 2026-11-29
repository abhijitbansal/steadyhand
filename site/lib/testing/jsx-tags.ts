// A small JSX opening-tag scanner for the coverage tests. A regex such as `<Block[^>]*>` ends a tag at the `>` of an arrow function
// or a generic inside a prop; this reads the tag the way JSX does: attribute by attribute, a `{...}` value balanced, strings and
// template literals skipped. It is not a parser for TypeScript, only for the opening tags the tests ask about.

export interface JsxTag {
  name: string;
  /** 1-based line of the `<`. */
  line: number;
  /** The whole opening tag as written. */
  text: string;
  /** Attribute name -> raw value: `"x"` with its quotes, `{...}` with its braces, or `true` for a bare attribute. A spread is stored under `...`. */
  attrs: Map<string, string>;
}

const SPACE = /\s/;

/** The index just past a quoted string or template literal that starts at `start`. */
function skipString(src: string, start: number): number {
  const quote = src[start];
  let i = start + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") i += 2;
    else if (c === quote) return i + 1;
    else if (quote === "`" && c === "$" && src[i + 1] === "{") i = skipBraces(src, i + 1);
    else i += 1;
  }
  return i;
}

/** The index just past the `{...}` that starts at `start`, with nested braces, strings and comments inside it skipped. */
function skipBraces(src: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(src, i);
    else if (c === "/" && src[i + 1] === "/") i = src.indexOf("\n", i) === -1 ? src.length : src.indexOf("\n", i);
    else if (c === "/" && src[i + 1] === "*") i = src.indexOf("*/", i) === -1 ? src.length : src.indexOf("*/", i) + 2;
    else {
      if (c === "{") depth += 1;
      if (c === "}") depth -= 1;
      i += 1;
      if (depth === 0) return i;
    }
  }
  return i;
}

/** Reads one opening tag whose name ends at `from`; returns its attributes and the index just past its `>`. */
function readTag(src: string, from: number): { attrs: Map<string, string>; end: number } {
  const attrs = new Map<string, string>();
  let i = from;
  while (i < src.length) {
    while (i < src.length && SPACE.test(src[i])) i += 1;
    if (src.startsWith("/>", i)) return { attrs, end: i + 2 };
    if (src[i] === ">") return { attrs, end: i + 1 };
    if (src[i] === "{") {
      const end = skipBraces(src, i);
      attrs.set("...", src.slice(i, end));
      i = end;
      continue;
    }
    const nameStart = i;
    while (i < src.length && !SPACE.test(src[i]) && !"=/>{".includes(src[i])) i += 1;
    if (i === nameStart) return { attrs, end: i + 1 }; // not a tag after all: stop rather than loop
    const name = src.slice(nameStart, i);
    while (i < src.length && SPACE.test(src[i])) i += 1;
    if (src[i] !== "=") {
      attrs.set(name, "true");
      continue;
    }
    i += 1;
    while (i < src.length && SPACE.test(src[i])) i += 1;
    const valueStart = i;
    i = src[i] === "{" ? skipBraces(src, i) : src[i] === '"' || src[i] === "'" ? skipString(src, i) : i + 1;
    attrs.set(name, src.slice(valueStart, i));
  }
  return { attrs, end: i };
}

/**
 * One tokenising pass: the source with every comment blanked (newlines kept, so line numbers hold), and a flag for each character that
 * sits inside a string or template literal. A `//` inside a string is not a comment, and a tag written inside a string is not a tag.
 *
 * Known limits: this is not a TypeScript parser. An apostrophe in JSX text (`<p>don't</p>`) opens a string that runs to the end of
 * that line, so a tag later on the same line is missed; a regular-expression literal holding a quote or `//` can confuse it; and a tag
 * inside the `${}` of a template literal counts as being inside the string. None of these occurs in the files the tests read, and the
 * coverage test finding the expected ids (a scan that found none would fail) is what notices a miss.
 */
function mask(src: string): { code: string; inString: boolean[] } {
  const out = src.split("");
  const inString = new Array<boolean>(src.length).fill(false);
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k += 1) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      const stop = Math.min(j + 1, src.length);
      for (let k = i + 1; k < stop - 1; k += 1) inString[k] = true;
      i = stop;
    } else if (c === "`") {
      const stop = skipString(src, i);
      for (let k = i + 1; k < stop - 1; k += 1) inString[k] = true;
      i = stop;
    } else {
      i += 1;
    }
  }
  return { code: out.join(""), inString };
}

/** Every opening tag named in `names`; a tag in a comment or a string is left out. */
export function jsxTags(source: string, names: readonly string[]): JsxTag[] {
  const { code, inString } = mask(source);
  const found: JsxTag[] = [];
  const pattern = new RegExp(`<(${names.join("|")})(?![\\w.:-])`, "g");
  for (const match of code.matchAll(pattern)) {
    const at = match.index;
    if (inString[at] || /\w/.test(code[at - 1] ?? "")) continue;
    const { attrs, end } = readTag(code, at + match[0].length);
    found.push({ name: match[1], line: code.slice(0, at).split("\n").length, text: source.slice(at, end), attrs });
  }
  return found;
}

/** The text of a static string attribute (`id="x"`), or null when it is missing or written as an expression. */
export function staticAttr(tag: JsxTag, name: string): string | null {
  const raw = tag.attrs.get(name);
  const m = raw === undefined ? null : /^(["'])(.*)\1$/s.exec(raw);
  return m ? m[2] : null;
}

export interface TagRules {
  /** The tag must carry a static `id`; a dynamic `id={...}` is an error unless its expression is listed here. */
  needsId: boolean;
  allowedDynamicIds?: readonly string[];
}

/** What is wrong with the tags: no `info`, no static id, an id written as an expression, or an `info` that names another id. */
export function tagProblems(file: string, tags: readonly JsxTag[], rules: TagRules): string[] {
  const problems: string[] = [];
  for (const tag of tags) {
    const where = `${file}:${tag.line} <${tag.name}>`;
    const id = staticAttr(tag, "id");
    if (!tag.attrs.has("info")) problems.push(`${where} has no info=`);
    if (rules.needsId && id === null) {
      const raw = tag.attrs.get("id");
      if (raw === undefined) problems.push(`${where} has no id`);
      else if (!(rules.allowedDynamicIds ?? []).includes(raw)) problems.push(`${where} has a dynamic id ${raw}; use a literal`);
    }
    const named = /\(\s*"([^"]+)"\s*\)\s*\}$/.exec(tag.attrs.get("info") ?? "");
    if (named && id !== null && named[1] !== id) problems.push(`${where} id "${id}" but info= asks for "${named[1]}"`);
  }
  return problems;
}

/** The ids asked for by `explain("…")` anywhere in the source. */
export const explainIds = (source: string): string[] => [...source.matchAll(/\bexplain\("([^"]+)"\)/g)].map((m) => m[1]);
