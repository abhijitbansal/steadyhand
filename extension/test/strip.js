// strip.js: source text with its comments removed, for the static guards in safety.test.js. A comment marker inside a string or a
// regular expression literal is not a comment ("http://127.0.0.1" must keep its text, or a guard would read the rest of the line as
// code that is not there, or miss code hidden after it). Strings and regex literals are kept as they are; only comments go.

// After one of these a "/" starts a regular expression; after anything else (a name, a number, ")" or "]") it divides.
const REGEX_AFTER = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const REGEX_AFTER_WORD = new Set(["return", "typeof", "case", "in", "of", "else", "do", "void", "delete", "yield", "await"]);

export function strip(code) {
  let out = "";
  let i = 0;
  let last = ""; // the last non-space character written
  let word = ""; // the word that ends there, if any
  let wordOpen = false;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    const d = code[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && code[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && d === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      out += code.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n && code[j] !== c) j += code[j] === "\\" ? 2 : 1;
      out += code.slice(i, j + 1);
      i = j + 1;
      last = c;
      word = "";
      wordOpen = false;
      continue;
    }
    if (c === "/" && (REGEX_AFTER.has(last) || REGEX_AFTER_WORD.has(word))) {
      let j = i + 1;
      let inClass = false;
      while (j < n && code[j] !== "\n" && (inClass || code[j] !== "/")) {
        if (code[j] === "\\") j += 1;
        else if (code[j] === "[") inClass = true;
        else if (code[j] === "]") inClass = false;
        j += 1;
      }
      out += code.slice(i, j + 1);
      i = j + 1;
      last = "/";
      word = "";
      wordOpen = false;
      continue;
    }
    out += c;
    const inWord = /[\w$]/.test(c);
    if (/\s/.test(c)) {
      wordOpen = false; // the word before a space is kept: `return /re/` is a regular expression
    } else {
      last = c;
      word = inWord ? (wordOpen ? word + c : c) : "";
      wordOpen = inWord;
    }
    i += 1;
  }
  return out;
}
