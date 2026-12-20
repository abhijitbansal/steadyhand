import { addDays } from "./dates";

/** The fixed producer id of every calendar file this manager writes. */
export const ICS_PRODID = "-//Steadyhand//local manager//EN";

const CRLF = "\r\n";
/** RFC 5545 section 3.1: a content line is at most 75 octets before it is folded. */
const MAX_LINE_OCTETS = 75;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const encoder = new TextEncoder();

export interface IcsInput {
  uid: string;
  summary: string;
  description: string;
  /** The all-day event's date, YYYY-MM-DD. */
  day: string;
  /** When the file was made: an ISO instant such as `new Date().toISOString()`. */
  stamp: string;
}

/** C0 controls other than CR and LF (which become `\n`), and DEL. A tab is made a space so the words it separated stay apart. */
const OTHER_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** TEXT escaping (RFC 5545 section 3.3.11): other control characters dropped, then backslash, `;` `,` and every kind of line break. */
const escapeText = (value: string): string =>
  value.replace(/\t/g, " ").replace(OTHER_CONTROLS, "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");

/** Folds one content line at 75 octets, never inside a multi-byte character; each continuation starts with one space. */
function fold(line: string): string {
  const parts: string[] = [];
  let current = "";
  let used = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    const limit = parts.length === 0 ? MAX_LINE_OCTETS : MAX_LINE_OCTETS - 1; // the leading space counts
    if (used + size > limit) {
      parts.push(current);
      current = "";
      used = 0;
    }
    current += char;
    used += size;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

function compactDay(day: string): string {
  if (!ISO_DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
    throw new Error(`not a calendar day: ${day}`);
  }
  return day.replace(/-/g, "");
}

function compactStamp(stamp: string): string {
  const at = new Date(stamp);
  if (Number.isNaN(at.getTime())) throw new Error(`not a timestamp: ${stamp}`);
  return at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** One all-day event (the day after is DTEND, as RFC 5545 counts it), as a complete `.ics` file with CRLF line ends. */
export function buildIcs({ uid, summary, description, day, stamp }: IcsInput): string {
  const start = compactDay(day);
  const end = compactDay(addDays(day, 1));
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${ICS_PRODID}`,
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${escapeText(uid)}`,
    `DTSTAMP:${compactStamp(stamp)}`,
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${escapeText(summary)}`,
    `DESCRIPTION:${escapeText(description)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(fold).join(CRLF) + CRLF;
}

/** The download name: `<jobId>-follow-up.ics`, with anything that is not a letter, digit, dot, dash or underscore made a dash. */
export const icsFileName = (jobId: string): string => `${jobId.replace(/[^A-Za-z0-9._-]/g, "-")}-follow-up.ics`;
