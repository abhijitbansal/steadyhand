// apply-run-pay.js: how the panel of an Apply run recognises the pay the applicant typed without keeping it. A figure becomes a digest the moment it is
// read; a later page is compared by digests. What was typed once stays known for that job as long as the panel is open: a forgotten figure would be shown to
// Claude, and one too many only leaves a page with the applicant.

import { COMP_LABEL, EXTRA_PAY, asksForPay, isPayLabel, textDigest } from "./record.js";

/** Pay in the words of other forms and languages. A hint, no dictionary: a question this misses is the applicant's to keep from Claude. */
const OTHER_PAY = /gehalt|vergütung|\blohn|salaire|rémunération|\bsalario|\bsueldo|remuneraci|retribuzion|\bsalaris|\bloon\b|\b(?:make|making|earn|earning|paid)\b.{0,20}\b(?:today|now|currently|annually|a year|per year)\b|\bhow much\b.{0,30}\b(?:make|earn|paid)\b|\bcurrently (?:make|making|earn|earning)\b|\bto be paid\b|\bhow much money\b|\b(?:annual|yearly|gross) package\b|^(?:hourly|rate)\W*$|\bfigure\b.{0,20}\blooking for\b|\bminimum\b.{0,20}\boffer\b/i;
const namesMoney = (text) => COMP_LABEL.test(text.toLowerCase()) || EXTRA_PAY.test(text) || OTHER_PAY.test(text);

/** A question for pay by its words. "Expected" and its like may mean anything, so they count for a label only. */
export const namesPay = (text) => namesMoney(text) || isPayLabel(text.toLowerCase());

const asText = (raw) => (Array.isArray(raw) ? raw.join(" ") : typeof raw === "string" ? raw : "").normalize("NFKC");
const isYear = (number) => number >= 1900 && number <= 2100;
/** What "Expected ..." often asks for instead: a date, or a year. */
const isDate = (value) => /^\s*(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4}|(?:19|20)\d\d)\s*$/.test(value);

/** The figures in the page's pay fields, as read a moment ago. A pay question answered without a number ("open") is none. */
export function payAnswers(fields, seen) {
  return fields.filter((field) => {
    const value = asText(seen[field.id]);
    const label = String(field.label ?? "");
    const isMoney = namesMoney(label) || namesMoney(String(field.names ?? "")) || (field.generic === true && namesMoney(String(field.context ?? "")));
    return /\d/.test(value) && (isMoney || (!isDate(value) && (namesPay(label) || asksForPay(field, value))));
  }).map((field) => asText(seen[field.id]));
}

/** The same for boxes that were not scanned. Their HTML name and id are often made by a library ("base-ui-7", "comp-7"), so only plain words for pay count there. */
export const payInBoxes = (boxes) => boxes.filter(({ label, names, value }) => {
  const text = asText(value);
  return /\d/.test(text) && (namesMoney(label) || namesMoney(names.replace(/\bcomp\b/gi, " ")) || (!isDate(text) && namesPay(label)));
}).map(({ value }) => asText(value));

// ---- the sums in a text ---------------------------------------------------------------------------------------------------

/** Digits with the separators one number may have. A line break or a tab is none: that is the next line, or the next cell. */
const RUN = /(?<!\d)\d+(?:[.,'’ \u00a0\u2007\u2009\u202f]\d+)*/g;
const PIECE = /^(\d{1,3}(?:[.,'’]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/;
const LAKHS = /^\d{1,2}(?:,\d{2})+,\d{3}$/; // 45,00,000
const UNIT = /^\s?(k|thousand|tsd|m|mm|mn|mio|mil|mill|millions?|lakhs?|lacs?|lpa|crores?|cr)\b/i;
const FACTORS = [[/^(?:k|t)/i, 1e3], [/^(?:la|lpa)/i, 1e5], [/^cr/i, 1e7], [/^m/i, 1e6]];
const MAX_GROUPS = 4; // billions
const MAX_ANSWER_GROUPS = 3; // millions: 120 000 150 000 is two answers
/** A shorter number in a pay field is still being typed ("2" of 270,000); the next page may well say "2 of 3". */
const LEAST_TYPED = 100;
const MONEY_BEFORE = /(?:[$€£¥₹]|\b(?:usd|eur|gbp|cad|aud|chf|inr))\s?$/i;
const MONEY_AFTER = /^\s?(?:[$€£¥₹]|(?:usd|eur|gbp|cad|aud|chf|inr)\b)/i;
const COUNTED = /^\s?(?:\(?k\)|(?:characters?|chars?|words?|letters?|people|employees|years?|days?|hours?)\b)/i;
const NEAR = 60;

/** One run of digits as the numbers it may be made of: { groups, cents }. "412,500.00" is one; "412,500,7" is no number, so it is three. */
const piecesOf = (run) => run.split(/[ \u00a0\u2007\u2009\u202f]/).flatMap((piece) => {
  if (LAKHS.test(piece)) return [{ groups: [piece.replace(/,/g, "")], cents: "" }];
  const [, whole, cents] = PIECE.exec(piece) ?? [];
  return whole === undefined ? piece.split(/[.,'’]/).map((one) => ({ groups: [one], cents: "" })) : [{ groups: whole.split(/\D/), cents: cents ?? "" }];
});

/** Pieces that read as one number: 412 500, but not 120 412,500. */
function joined(pieces) {
  const groups = pieces.flatMap((one) => one.groups);
  const isOne = pieces.length === 1 || (groups.length <= MAX_GROUPS && pieces.every((one) => one.groups.length === 1) && groups[0].length <= 3 && groups.slice(1).every((one) => one.length === 3) && pieces.slice(0, -1).every((one) => one.cents === ""));
  return isOne ? { groups, cents: pieces.at(-1).cents } : null;
}

/** Every way to read one run: a number beside another one ("Room 120 412 500") must not hide it. `isOne`: the run is a single answer, read as one number when it can be. */
function* readings(run, isOne) {
  const pieces = piecesOf(run);
  const all = isOne ? joined(pieces) : null;
  if (all && all.groups.length <= MAX_ANSWER_GROUPS) return yield { ...all, isLast: true };
  for (let from = 0; from < pieces.length; from += 1) {
    for (let to = from + 1; to <= Math.min(pieces.length, from + MAX_GROUPS); to += 1) {
      const number = joined(pieces.slice(from, to));
      if (number) yield { ...number, isLast: to === pieces.length };
    }
  }
  return undefined;
}

/** The digests of the sums in a text. `isPay(number, index, end)` says whether a number that may be something else is pay: one under a thousand without a unit (it stands for thousands), or one that could be a year. */
function sumsIn(text, isPay, isOne = false) {
  const found = new Set();
  const add = (sum) => { if (sum >= 1000) found.add(textDigest(`sum ${Math.round(sum)}`)); };
  for (const match of text.matchAll(RUN)) {
    const end = match.index + match[0].length;
    const unit = UNIT.exec(text.slice(end, end + 12))?.[1];
    const factor = unit && FACTORS.find(([words]) => words.test(unit))[1];
    for (const { groups, cents, isLast } of readings(match[0], isOne)) {
      const whole = Number(groups.join(""));
      if (factor && isLast) {
        add(Number(`${groups.join("")}.${cents || 0}`) * factor);
        if (factor > 1000 && groups.length === 2) add(Number(groups.join(".")) * factor); // 1.235M
      }
      const isPlain = whole >= 1000 && !(groups.length === 1 && isYear(whole));
      if (isPlain || (whole >= 1000 && isPay(whole, match.index, end))) add(whole);
      else if (whole < 1000 && !factor && isPay(whole, match.index, end)) add(whole * 1000);
    }
  }
  return found;
}

/** What was typed into a pay field: 250,000 and 250.000,00 and 250k and 250 are one. */
export const typedSums = (text) => sumsIn(String(text).normalize("NFKC"), (number) => number >= LEAST_TYPED, true);

/** What a page shows. There a bare 250, or 2000, is pay only beside a currency or after a word for pay: "at most 250 words" and "since 2000" are none. */
export function shownSums(text) {
  const plain = String(text).normalize("NFKC").replace(/\b40[13] ?\(?[kb]\b\)?/gi, " ");
  return sumsIn(plain, (_number, start, end) => {
    const after = plain.slice(end, end + 14);
    const before = plain.slice(Math.max(0, start - NEAR), start);
    return !COUNTED.test(after) && (MONEY_BEFORE.test(before) || MONEY_AFTER.test(after) || namesMoney(before));
  });
}

/** The pay figures typed in the forms of each job, as digests. Nothing is taken out again. */
export function createPayMemory() {
  const known = new Map();
  return {
    learn(job, values) {
      for (const value of values) for (const sum of typedSums(value)) known.set(job, (known.get(job) ?? new Set()).add(sum));
    },
    knows: (job) => known.has(job),
    isIn(job, text) {
      const typed = known.get(job);
      return typed !== undefined && [...shownSums(text)].some((sum) => typed.has(sum));
    },
  };
}
