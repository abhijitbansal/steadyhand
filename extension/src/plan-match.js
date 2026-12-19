// plan-match.js: which field of the page NOW is the field a Claude form plan was made for. Fill with plan (typing, attaching, the report and the
// record step) uses this one rule and nothing else. An ES module for the panel; no DOM, no network.
//
// Ids are numbered by position on every scan (labels.js scanForm), so an id names another question as soon as a field is added or removed above it:
// an ATS that parses an attached resume, a conditional field that appears after an answer. A planned field is therefore found again by what it is, its
// widget and its label (folded for case and spaces), and only when that pair is unique in the planned inventory and on the page now. A pair that is
// missing, or repeated on either side (two unlabelled boxes, repeated "Company" blocks), is stale: nothing is typed or attached there.

const foldSpace = (text) => String(text).replace(/\s+/g, " ").trim();
export const foldCase = (text) => foldSpace(text).normalize("NFKC").toLowerCase();

const keyOf = (field) => `${field.widget}\u0000${foldCase(field.label ?? "")}`;
const withId = (fields) => (Array.isArray(fields) ? fields : []).filter((field) => field && typeof field.id === "string");

function countByKey(fields) {
  const counts = new Map();
  for (const field of fields) counts.set(keyOf(field), (counts.get(keyOf(field)) ?? 0) + 1);
  return counts;
}

/**
 * Map from a planned field's id to the field of the current scan that is the same field: the one with its widget and folded label, when that pair
 * occurs once in `planned` (the inventory the panel sent) and once in `current` (the scan now). A planned id with no entry is stale.
 */
export function resolvePlanned(current, planned) {
  const now = withId(current);
  const was = withId(planned);
  const nowCounts = countByKey(now);
  const wasCounts = countByKey(was);
  const byKey = new Map(now.map((field) => [keyOf(field), field]));
  const found = new Map();
  for (const field of was) {
    const key = keyOf(field);
    if (nowCounts.get(key) === 1 && wasCounts.get(key) === 1) found.set(field.id, byKey.get(key));
  }
  return found;
}

/** The rows that still have their field on the page, each with the id the field has NOW; a row for a stale field is left out. */
export function retargetRows(rows, current, planned) {
  const found = resolvePlanned(current, planned);
  return (Array.isArray(rows) ? rows : []).filter((row) => row && found.has(row.id)).map((row) => ({ ...row, id: found.get(row.id).id }));
}
