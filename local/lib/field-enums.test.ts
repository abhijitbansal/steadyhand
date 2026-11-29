import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ATS_VENDORS, COVER_MODES, FIELD_SOURCES, FIELD_TYPES, WIDGETS } from "./field-enums";

const python = (name: string) => readFileSync(fileURLToPath(new URL(`../../jobfinder/${name}`, import.meta.url)), "utf8");

/** Reads `NAME = ( "a", "b", ... )` out of a Python module without importing it. */
function pythonTuple(source: string, name: string): string[] {
  const match = new RegExp(`^${name} = \\(([^)]*)\\)`, "m").exec(source);
  if (!match) throw new Error(`${name} not found`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe("field enums mirror the Python validator", () => {
  it("FIELD_TYPES equals validate.FIELD_TYPES", () => {
    expect([...FIELD_TYPES]).toEqual(pythonTuple(python("validate.py"), "FIELD_TYPES"));
  });
  it("FIELD_SOURCES equals validate.FIELD_SOURCES", () => {
    expect([...FIELD_SOURCES]).toEqual(pythonTuple(python("validate.py"), "FIELD_SOURCES"));
  });
  it("COVER_MODES equals validate.COVER_MODES", () => {
    expect([...COVER_MODES]).toEqual(pythonTuple(python("validate.py"), "COVER_MODES"));
  });
  it("ATS_VENDORS equals model.ATS_VENDORS", () => {
    expect([...ATS_VENDORS]).toEqual(pythonTuple(python("model.py"), "ATS_VENDORS"));
  });
  it("the regex reader fails loudly when the Python list is renamed", () => {
    expect(() => pythonTuple(python("validate.py"), "NO_SUCH_LIST")).toThrow("not found");
  });
  it("widgets are the lowercase vocabulary of the fill plan", () => {
    expect([...WIDGETS]).toEqual(["text", "textarea", "select", "radio", "checkbox", "file", "react-select", "typeahead", "date", "unknown"]);
  });
});
