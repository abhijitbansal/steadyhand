import { describe, expect, it } from "vitest";
import { buildIcs, icsFileName } from "@local/lib/ics";

const input = {
  uid: "2026-10-12-acme-ai-vp-engineering-follow-up@job-finder",
  summary: "Follow up: Acme, Inc.",
  description: "x".repeat(120),
  day: "2026-10-28",
  stamp: "2026-10-25T14:03:09.000Z",
};

const lines = (text: string) => text.split("\r\n");
const octets = (line: string) => new TextEncoder().encode(line).length;

describe("buildIcs", () => {
  const text = buildIcs(input);

  it("writes one all-day event with the fixed PRODID, CRLF line ends and the day after as DTEND", () => {
    expect(text.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Steadyhand//local manager//EN\r\n")).toBe(true);
    expect(text.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(true);
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/); // no bare LF or CR anywhere
    expect(text).toContain("\r\nDTSTART;VALUE=DATE:20261028\r\n");
    expect(text).toContain("\r\nDTEND;VALUE=DATE:20261029\r\n");
    expect(text).toContain("\r\nDTSTAMP:20261025T140309Z\r\n");
    expect(text).toContain(`\r\nUID:${input.uid}\r\n`);
  });

  it("DTEND rolls over a month and a year end", () => {
    expect(buildIcs({ ...input, day: "2026-10-31" })).toContain("DTEND;VALUE=DATE:20261101");
    expect(buildIcs({ ...input, day: "2026-12-31" })).toContain("DTEND;VALUE=DATE:20270101");
  });

  it("escapes the comma in the summary", () => {
    expect(text).toContain("SUMMARY:Follow up: Acme\\, Inc.\r\n");
  });

  it("escapes backslash, semicolon, comma and newlines in text, and never lets a newline start a new property", () => {
    const evil = buildIcs({ ...input, description: "a\\b;c,d\r\nEND:VEVENT\nBEGIN:VEVENT\rx" });
    expect(evil).toContain("DESCRIPTION:a\\\\b\\;c\\,d\\nEND:VEVENT\\nBEGIN:VEVENT\\nx\r\n");
    const own = lines(evil);
    expect(own.filter((line) => line === "BEGIN:VEVENT")).toHaveLength(1);
    expect(own.filter((line) => line === "END:VEVENT")).toHaveLength(1);
  });

  it("drops control characters other than CR and LF, turns a tab into a space, and keeps them out of every property", () => {
    const dirty = buildIcs({ ...input, summary: "Ac\u0000me\u0007\u001B[31m", description: "a\tb\u000B\u000C\u0008\u007Fc", uid: "u\u0001id" });
    expect(dirty).toContain("SUMMARY:Acme[31m\r\n");
    expect(dirty).toContain("DESCRIPTION:a bc\r\n");
    expect(dirty).toContain("UID:uid\r\n");
    expect(dirty).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/);
  });

  it("folds every line at 75 octets with a leading space on the continuation, and unfolding gives the original", () => {
    const all = lines(text);
    for (const line of all) expect(octets(line)).toBeLessThanOrEqual(75);
    expect(all.some((line) => line.startsWith(" "))).toBe(true);
    const unfolded = text.replace(/\r\n /g, "");
    expect(unfolded).toContain(`DESCRIPTION:${"x".repeat(120)}\r\n`);
  });

  it("never splits a multi-byte character when folding", () => {
    const wide = buildIcs({ ...input, description: "é".repeat(100) });
    for (const line of lines(wide)) expect(octets(line)).toBeLessThanOrEqual(75);
    expect(wide.replace(/\r\n /g, "")).toContain(`DESCRIPTION:${"é".repeat(100)}\r\n`);
  });

  it("refuses a day or a stamp that is not a date", () => {
    expect(() => buildIcs({ ...input, day: "28/10/2026" })).toThrow();
    expect(() => buildIcs({ ...input, day: "2026-13-40" })).toThrow();
    expect(() => buildIcs({ ...input, stamp: "yesterday" })).toThrow();
  });
});

describe("icsFileName", () => {
  it("is the job id plus -follow-up.ics", () => {
    expect(icsFileName("2026-10-12-acme-ai-vp-engineering")).toBe("2026-10-12-acme-ai-vp-engineering-follow-up.ics");
  });

  it("keeps a path or a quote out of the download name", () => {
    expect(icsFileName('../a"b/c')).toBe("..-a-b-c-follow-up.ics");
  });
});
