// record.js: turns a fill plan, the read-back of the page and the scanned fields into /api/ext/record rows. An ES module.
//
// Row = { label, type, value, source: "bank" | "user" | "assumed", canonical_key?, read_back }
//   bank:    the extension filled it and the page now holds the planned answer          (read_back true, canonical_key)
//   assumed: the extension filled it and the page holds nothing there (written, unconfirmed) (read_back false, canonical_key)
//   user:    anything else the page holds: the applicant typed or picked it, a value the ATS parsed from the resume,
//            or a filled answer the applicant then corrected. The panel read it back from the page, and the applicant
//            reviews the form before pressing Submit.                                     (read_back true, canonical_key when the plan item has one)
// Empty fields are omitted. Labels are the plan's echoed (server-cleaned) labels, falling back to the scanned one.
// A row whose label names a sensitive identifier (SSN, date of birth, bank/tax/passport/licence/national id/NI/NHS numbers, maiden name) is kept
// as a fact but never as a value: { value: "[redacted]", source: "user", read_back: true }. Unanswered ones are omitted.
// `opts.filled` is the list of ids applyPlan reported filled; without it every fillable "fill" item counts as attempted.

const FILLABLE_WIDGETS = new Set(["text", "textarea", "select", "radio", "react-select", "typeahead"]); // the last two through combo.js (owner ruling 2026-11-28)
const ROW_TYPES = new Set(["text", "select", "react-select", "typeahead", "checkbox", "radio", "file", "date", "textarea"]);
/** Mirror MAX_VALUE_TEXT and MAX_LIST_VALUES in local/lib/ext-input.ts (safety.test.js fails when they drift). */
export const MAX_VALUE_CHARS = 20000;
export const MAX_LIST_ITEMS = 200;
export const REDACTED = "[redacted]";

/**
 * Labels whose answers must never reach a committed file. Matched against the cleaned label, case-insensitively
 * (except SIN). Passport, driver's licence and visa are redacted only when the label asks for the number or ID, so a
 * yes/no question ("Do you hold a valid passport?") or a status ("Visa status") is still recorded:
 *   passport / licence: a number-ish word in the label, OR a label that is not a question (no "?", no leading
 *   do/are/is/have/... , e.g. the field named just "Passport");  visa: a number-ish word only.
 */
const NUMBER_WORD = "(?=.*(\\bnumbers?\\b|\\bnum\\b|\\bno\\.|\\bno$|#|\\bid\\b|\\bidentification\\b))";
const NOT_A_QUESTION = "(?!.*\\?)(?!\\s*(do|does|did|are|is|have|has|will|can|would|must|should)\\b)";
const ID_DOCUMENT = (noun) => [new RegExp(`^(?=.*${noun})${NUMBER_WORD}`, "i"), new RegExp(`^${NOT_A_QUESTION}(?=.*${noun})`, "i")];

export const SENSITIVE_LABEL_PATTERNS = [
  /\b(ssn|social security|social insurance)\b/i,
  /\bSIN\b/,
  /\b(date of birth|year of birth|birth ?date|birth year|birthday|dob)\b|\bd\.o\.b\b/i,
  /\b(bank account|account number|routing (number|no)|iban|sort code|swift code)\b/i,
  /\b(tax (id|identification|payer|number)|taxpayer|tin)\b/i,
  /\bnational (id|identity|identification|insurance)\b/i,
  /\bnino\b/i,
  /\bmaiden name\b/i,
  /\bn\.i\.(?!\w)/i,
  /\b(ni|nhs)\b\)?\s*(numbers?|num|no\b|#|id\b)/i,
  /\b(government|state)[- ](issued )?id\b/i,
  /\b(identification|id) number\b/i,
  /\bA-number\b|\balien (registration|number)\b|\buscis\b|\bi-?94\b/i,
  /\bcard (number|num|no\b)|\b(cvv|cvc)\b/i,
  ...ID_DOCUMENT("\\bpassport\\b"),
  ...ID_DOCUMENT("\\bdriver['\\u2019]?s?\\s+licen[sc]e\\b"),
  new RegExp(`^(?=.*\\bdriving\\s+licen[sc]e\\b)${NUMBER_WORD}`, "i"), // "Full UK driving licence" and "Driving licence category" are not numbers
  new RegExp(`^(?=.*\\bvisa\\b)${NUMBER_WORD}`, "i"),
];

export const isSensitive = (label) => SENSITIVE_LABEL_PATTERNS.some((pattern) => pattern.test(label));

const fold = (text) => String(text).normalize("NFKC").replace(/[\s\u0085]+/g, " ").trim().toLowerCase();
const oneLine = (text) => String(text ?? "").replace(/[\s\u0085]+/g, " ").trim();

/** widget -> validate.FIELD_TYPES; anything outside that list (unknown) is recorded as plain text. */
const rowType = (widget) => (ROW_TYPES.has(widget) ? widget : "text");

/** A read-back as a trimmed string, a list of non-empty trimmed strings, or "" when there is nothing to record. */
function observedValue(raw) {
  if (Array.isArray(raw)) {
    const items = raw.filter((entry) => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean);
    return items.length ? items.map((item) => item.slice(0, MAX_VALUE_CHARS)) : "";
  }
  return typeof raw === "string" ? raw.trim().slice(0, MAX_VALUE_CHARS) : "";
}

/**
 * A short digest of a text, with case, spacing and compatibility forms folded as matchesPlan folds them. A plan item typed by Fill with plan carries
 * the digests of the texts it may show as (`digests`), never the texts: the panel keeps no answer or bank value after the fill, and the record step
 * only needs to know whether the page still holds what the extension put there. cyrb53 with a salt drawn when the panel loads: not for secrecy
 * against someone with the panel's memory (a short answer could be tried), only so that no value sits in the state or in a log of it.
 */
const DIGEST_SALT = (() => {
  const bytes = globalThis.crypto?.getRandomValues?.(new Uint32Array(1));
  return bytes ? bytes[0] : 0x9e3779b9;
})();
export function textDigest(text) {
  const input = fold(text);
  let h1 = 0xdeadbeef ^ DIGEST_SALT;
  let h2 = 0x41c6ce57 ^ DIGEST_SALT;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** The page holds one of the texts the item was typed with (by digest: an item of a planned fill has no texts). */
const heldByDigest = (item, observed) => Array.isArray(item?.digests) && typeof observed === "string" && observed !== "" && item.digests.includes(textDigest(observed));

const planned = (item) => [item.chosen_option, item.value].find((v) => typeof v === "string" && v.trim() !== "") ?? "";

/** The texts a planned answer may show as: chosen_option, value and, for a dropdown filled by combo.js, its option_texts. */
const plannedTexts = (item) => [item.chosen_option, item.value, ...(Array.isArray(item.option_texts) ? item.option_texts : [])];

function matchesPlan(observed, item) {
  if (typeof observed !== "string") return false;
  return plannedTexts(item).some((v) => typeof v === "string" && v.trim() !== "" && fold(v) === fold(observed));
}

/** What a bank row records: the option text the page committed for a dropdown (it may differ from the banked value), else the plan's text. */
const bankRowValue = (item, observed) => (Array.isArray(item.option_texts) || planned(item) === "" ? observed : planned(item));

/** The read-back holds the answer the plan chose for this item (case, spacing and compatibility forms folded). */
export function plannedAnswerHeld(item, raw) {
  return typeof raw === "string" && matchesPlan(raw.trim(), item);
}

function attempted(item, filledIds) {
  return !!item && item.action === "fill" && FILLABLE_WIDGETS.has(item.widget) && (!filledIds || filledIds.has(item.id));
}

/** Pay words the record's redaction list does not need but Save to bank must refuse (the manager refuses the same). */
export const EXTRA_PAY = /\b(?:(?:desired|expected|current|target|total) tc|tc expectations?|total comp\w*|stipends?|(?:desired|expected|compensation|salary|total|benefits?|relocation|pay) packages?|remun\w*|(?:hourly|daily|day|bill(?:ing)?|pay|contract|consulting)[- ]rates?|rate expectations?|bonus\w*|(?<!diversity, )(?<!diversity )equity(?! and inclusion)|stock (?:options?|grants?|units?|comp\w*)|rsus?|commission\w*)\b/i;

const SUM = /[$€£¥₹]\s*\d|\d\s*k\b|\b(?:usd|eur|gbp|cad|aud|inr)\b|\d\s*(?:\/|per |an? )\s*(?:h|hr|hour|d|day|week|wk|mo|month|y|yr|year|annum)\b/i;
const NOT_A_SUM = /^\+?[\d().\s-]{10,}$|\b(?:19[5-9]|20\d)\d\b|@|https?:|www\./i; // a phone number, a year, an address

/** A sum of money. A heading or a help text that names pay is only a hint for a field with a name of its own ("Email"), so the value decides. */
function looksLikePay(value) {
  const text = Array.isArray(value) ? value.join(" ") : String(value);
  if (SUM.test(text)) return true;
  const range = /^\D*\d{4,7}\s*(?:-|–|to)\s*\d{4,7}\D*$/.test(text.replace(/,/g, "")) && !/^\d{4}-\d{2,4}$/.test(text);
  if (!range && NOT_A_SUM.test(text)) return false;
  return range || /\d{4,}/.test(text.replace(/(?<=\d)[,.\s](?=\d{3})/g, ""));
}

const namesPay = (text) => isPayLabel(text.toLowerCase()) || EXTRA_PAY.test(text);

/**
 * The page asks for pay here, whatever the label says: another of the field's own names does; or what stands around it does, and the label says
 * nothing ("Amount") or the value is a sum. `after` is the question of the field just before: "Current", then "Desired".
 */
export function asksForPay(field, observed) {
  if (namesPay(String(field?.names ?? ""))) return true;
  const around = String(field?.context ?? "");
  if (field?.generic === true && namesPay(around)) return true;
  return [around, String(field?.after ?? "")].some((text) => COMP_LABEL.test(text.toLowerCase()) || EXTRA_PAY.test(text)) && looksLikePay(observed);
}

/** A written field that cannot be trusted to be the same field any more and holds nothing: no row at all (not "assumed"). */
const UNCONFIRMABLE = Symbol("unconfirmable");

function rowFor(field, item, observed, filledIds, unsure, generatedText) {
  const named = oneLine(item?.label || field.label);
  if (named === "") return null;
  const names = String(field.names ?? "");
  // "Amount" under "Expected salary": the label says pay from here on, so every rule that withholds or masks a pay answer by its label sees it.
  const label = !isPayLabel(named.toLowerCase()) && asksForPay(field, observed) ? `${named} (pay)` : named;
  const type = rowType(field.widget || item?.widget);
  if (isSensitive(label) || isSensitive(names) || (field.generic === true && isSensitive(String(field.context ?? "")))) return observed === "" ? null : { label, type, value: REDACTED, source: "user", read_back: true };
  const key = typeof item?.key === "string" && item.key !== "" ? { canonical_key: item.key } : {};
  // A drafted answer the applicant put in this field (Draft answer, Put in field) and left as it was: recorded as generated and guarded; edited, it is theirs (user).
  // The same for a draft typed by Fill with plan: its item carries the manager's `source` for the text (`generated` while it is Claude's text, `user` once it is the applicant's).
  const drafted = typeof generatedText === "string" ? generatedText : item?.source === "generated" ? item.value : undefined;
  if (typeof drafted === "string" && observed !== "" && typeof observed === "string" && fold(observed) === fold(drafted)) return { label, type, value: observed, source: "generated", guarded: true, ...key, read_back: true };
  if (item?.source === "generated" && attempted(item, filledIds) && heldByDigest(item, observed)) return { label, type, value: observed, source: "generated", guarded: true, ...key, read_back: true };
  // An answer the applicant gave (a question answered in Plan with Claude, or a draft they edited) is theirs although the extension typed it.
  if (item?.source === "user" && attempted(item, filledIds) && observed !== "") return { label, type, value: observed, source: "user", ...key, read_back: true };
  if (attempted(item, filledIds)) {
    if (observed !== "" && (matchesPlan(observed, item) || heldByDigest(item, observed))) return { label, type, value: bankRowValue(item, observed), source: "bank", ...key, read_back: true };
    // The extension wrote it but the page holds something else: the applicant corrected it, and the page value is what is sent.
    if (observed !== "") return { label, type, value: observed, source: "user", ...key, read_back: true };
    // Written, and the read-back sees nothing: unconfirmed (validate.py requires read_back false for assumed). When the
    // name it was written under is shared with other fields, this empty field may not be the one that was written.
    if (unsure) return UNCONFIRMABLE;
    const value = planned(item);
    return value === "" ? null : { label, type, value, source: "assumed", ...key, read_back: false };
  }
  // The key rides along on a typed answer too. jf apply-record masks a comp answer in the recorded body when the label OR the
  // key text names a comp word (salary, compensation, base ...), so this helps only for keys like salary-expectation; jf
  // local-data masks the bank literal itself wherever a record carries it.
  return observed === "" ? null : { label, type, value: observed, source: "user", ...key, read_back: true };
}

/**
 * The rows, and how many written fields were left out because an empty field could not be tied to what was written.
 * `opts.unsure` is the set of field ids whose name is shared with another field (record-flow.js): an empty read-back
 * there is not "assumed", it is not recorded.
 */
export function buildRecordReport(plan, readBack, fields, opts = {}) {
  const items = new Map((Array.isArray(plan) ? plan : []).filter((item) => item && typeof item.id === "string").map((item) => [item.id, item]));
  const filledIds = Array.isArray(opts?.filled) || opts?.filled instanceof Set ? new Set(opts.filled) : null;
  const unsure = opts?.unsure instanceof Set ? opts.unsure : new Set();
  const generated = opts?.generated instanceof Map ? opts.generated : new Map(); // field id -> the drafted text put in that field
  const seen = readBack && typeof readBack === "object" ? readBack : {};
  const rows = [];
  let skipped = 0;
  for (const field of Array.isArray(fields) ? fields : []) {
    if (!field || typeof field.id !== "string") continue;
    const item = items.get(field.id);
    const row = rowFor(field, item, observedValue(seen[field.id]), filledIds, unsure.has(field.id), generated.get(field.id));
    if (row === UNCONFIRMABLE) skipped += 1;
    else if (row) rows.push(row);
  }
  return { rows, skipped };
}

export const buildRecordRows = (plan, readBack, fields, opts = {}) => buildRecordReport(plan, readBack, fields, opts).rows;

// ---- what the record snapshot may keep ----------------------------------------------------------------------------

/** Mirror _PAY_WORDS, _AMBIGUOUS_PAY_WORDS and _NOT_PAY_PHRASE in jobfinder/apply_record.py; snapshot-rows.test.js fails
 * when they drift. Matched against lower-case text. Pay words always count; the ambiguous ones (base, expected, ...) count
 * unless they sit in a plainly non-pay phrase ("expected start date"). */
export const COMP_LABEL = new RegExp(String.raw`\b(?:salary|salaries|compensation|comp|remuneration|pay|desired pay|ote|target cash|income|ctc|wages?|earnings?|(?:hourly|daily|day|bill(?:ing)?|pay) rates?|(?:compensation|salary|total|benefits?|relocation) package)\b`);
export const AMBIGUOUS_PAY_WORDS = new RegExp(String.raw`\b(?:base|requirements?|expected|expectations?)\b`);
export const NOT_PAY_PHRASE = new RegExp(String.raw`\bexpected\s+(?:(?:start(?:ing)?|graduation|completion|joining|end)\s+)?date\b|\bexpected\s+to\s+(?:learn|travel|relocate|start|join|work|commute|graduate)\b|\bbase\s+locations?\b|\bbased\s+(?:(?:in|at)\s+)?(?:location|city|country|office)\b|\b(?:visa|degree|education(?:al)?|eligibility|travel|language|security|clearance|experience|skills?)\s+requirements?\b|\bmeet\b(?:(?!\b(?:base|expected|expectations?)\b)[^?.]){0,80}?\brequirements?\b`, "g");
export const isPayLabel = (text) => COMP_LABEL.test(String(text)) || AMBIGUOUS_PAY_WORDS.test(String(text).replace(NOT_PAY_PHRASE, " "));
export const WITHHELD = "[withheld]";

/**
 * A value at the live record's limits, and whether it may have been cut. The live read-back already stops at MAX_VALUE_CHARS,
 * so a value that long may be only the start of what the page held: it counts as cut.
 */
function capValue(value) {
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item));
    return { value: items.slice(0, MAX_LIST_ITEMS).map((item) => item.slice(0, MAX_VALUE_CHARS)), cut: items.length > MAX_LIST_ITEMS || items.some((item) => item.length >= MAX_VALUE_CHARS) };
  }
  if (typeof value === "string") return { value: value.slice(0, MAX_VALUE_CHARS), cut: value.length >= MAX_VALUE_CHARS };
  return { value, cut: false };
}
const hasValue = (value) => (Array.isArray(value) ? value.length > 0 : typeof value === "string" ? value.trim() !== "" : value != null);

/**
 * The rows as the record snapshot may keep them. A row whose label or bank key names a pay word (the same test jf uses to
 * mask a figure in a recorded message), or whose plan item is copy-only (the answer the applicant types or pastes
 * themselves), keeps its label and state but not its value: the value becomes WITHHELD. Every other value is capped at the live
 * record's limits, and a row whose value may have been cut is marked `shortened: true` (rowsFromSnapshot then never sends it as read back).
 */
export function snapshotRows(rows, plan) {
  const copyOnly = (Array.isArray(plan) ? plan : []).filter((item) => item && item.action === "copy");
  const keys = new Set(copyOnly.map((item) => item.key).filter((key) => typeof key === "string" && key !== ""));
  const labels = new Set(copyOnly.map((item) => oneLine(item.label)).filter(Boolean));
  return (Array.isArray(rows) ? rows : []).map((row) => {
    const text = `${row.label ?? ""} ${row.canonical_key ?? ""}`.toLowerCase().replace(/_/g, " ");
    const withheld = isPayLabel(text) || keys.has(row.canonical_key) || labels.has(oneLine(row.label));
    if (withheld && hasValue(row.value)) return { ...row, value: WITHHELD, shortened: undefined };
    const { value, cut } = capValue(row.value);
    return cut || row.shortened === true ? { ...row, value, shortened: true } : { ...row, value };
  });
}

// ---- the record without field values: the files sent and the answers typed by hand ----------------------------------------

/** The answers the applicant may add to a record without field values (the manager's Record application form allows the same). */
export const MAX_MANUAL_ANSWERS = 20;

/**
 * The rows of a record the applicant describes themselves because the page held nothing to read back (a thank-you page): the resume and
 * the cover letter they sent as file rows, then the answers they typed. Every row is `source: user`, `read_back: false`: nobody read
 * these values off a page. A pay label is dropped and counted in `dropped` (its value is never sent); a sensitive label keeps its label and
 * sends `[redacted]`; a blank label or value is skipped; at most MAX_MANUAL_ANSWERS answers are kept.
 */
export function manualRows({ resume, coverFile, answers }) {
  const rows = [];
  if (typeof resume === "string" && resume !== "") rows.push({ label: "Resume", type: "file", value: resume, source: "user", read_back: false });
  if (typeof coverFile === "string" && coverFile !== "") rows.push({ label: "Cover letter", type: "file", value: coverFile, source: "user", read_back: false });
  let dropped = 0;
  for (const answer of (Array.isArray(answers) ? answers : []).slice(0, MAX_MANUAL_ANSWERS)) {
    const label = oneLine(answer?.label);
    const value = oneLine(answer?.value).slice(0, MAX_VALUE_CHARS);
    if (label === "" || value === "") continue;
    if (isPayLabel(label.toLowerCase())) {
      dropped += 1;
      continue;
    }
    rows.push({ label, type: "text", value: isSensitive(label) ? REDACTED : value, source: "user", read_back: false });
  }
  return { rows, dropped };
}

// ---- the one-tap record: snapshot rows -> /api/ext/record rows ------------------------------------------------------

const SOURCES = new Set(["bank", "user", "assumed", "generated"]);
const isWithheldValue = (value) => value === WITHHELD || (Array.isArray(value) && value.includes(WITHHELD));

/**
 * The rows of a record snapshot as record rows, for the tap on "Looks submitted: Record as applied" (no page, no re-scan).
 * A row whose value is the WITHHELD placeholder is NOT sent: the placeholder is not what was submitted, and sending it would
 * claim a read-back of a value nobody read. Its label is returned in `withheld` so the banner can list it as not captured.
 * Belt and braces: a row whose label or bank key names pay is dropped the same way even if a damaged or older snapshot still
 * holds a real value there, and a sensitive identifier is redacted again exactly as the live record does. Only the keys the
 * server accepts are kept, and an assumed row never claims a read-back. A `shortened` row (its value may be only the start of
 * the answer) is sent with read_back false and its label is returned in `shortened`.
 */
export function rowsFromSnapshot(snapshotRowList) {
  const rows = [];
  const withheld = [];
  const shortened = [];
  for (const row of Array.isArray(snapshotRowList) ? snapshotRowList : []) {
    const label = oneLine(row?.label);
    if (label === "") continue;
    const key = typeof row.canonical_key === "string" && row.canonical_key !== "" ? row.canonical_key : null;
    const payWords = `${label} ${key ?? ""}`.toLowerCase().replace(/_/g, " ");
    if (isWithheldValue(row.value) || isPayLabel(payWords)) {
      if (!withheld.includes(label)) withheld.push(label);
      continue;
    }
    const source = SOURCES.has(row.source) ? row.source : "user";
    const type = rowType(row.type);
    if (isSensitive(label)) {
      rows.push({ label, type, value: REDACTED, source: "user", read_back: true });
      continue;
    }
    const cut = row.shortened === true;
    if (cut && !shortened.includes(label)) shortened.push(label);
    rows.push({ label, type, value: row.value, source, ...(source === "generated" ? { guarded: true } : {}), read_back: !cut && source !== "assumed" && row.read_back === true, ...(key ? { canonical_key: key } : {}) });
  }
  return { rows, withheld, shortened };
}
