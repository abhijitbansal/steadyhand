/**
 * The questions Save to bank (POST /api/ext/bank-add) refuses before jf is asked (review F2, F3, R4, R5, R7, 2026-11-28). It covers
 * at least the panel's own checks (extension/src/record.js COMP_LABEL, AMBIGUOUS_PAY_WORDS, NOT_PAY_PHRASE, SENSITIVE_LABEL_PATTERNS, and
 * bank-save-actions.js APPLICANT_ONLY), because a paired client need not be the panel. local/ never imports extension/ (isolation test),
 * so the patterns are copied here; both sides' tests read one label table, tests/fixtures/bank-add-labels.json, so they cannot drift.
 *
 * Three kinds: pay (the extension never fills a pay answer), sensitive identifiers (SSN, date of birth, bank, tax, national ids), and
 * answers that stay the applicant's by AGENTS.md (consents, attestations, terms, legal agreements, criminal history and background
 * checks, self-identification, SMS opt-ins, signatures).
 */

const COMP_LABEL = /\b(?:salary|salaries|compensation|comp|remuneration|pay|desired pay|ote|target cash|income|ctc|wages?|earnings?|(?:hourly|daily|day|bill(?:ing)?|pay) rates?|(?:compensation|salary|total|benefits?|relocation) package)\b/;
const AMBIGUOUS_PAY_WORDS = /\b(?:base|requirements?|expected|expectations?)\b/;
const NOT_PAY_PHRASE = /\bexpected\s+(?:(?:start(?:ing)?|graduation|completion|joining|end)\s+)?date\b|\bexpected\s+to\s+(?:learn|travel|relocate|start|join|work|commute|graduate)\b|\bbase\s+locations?\b|\bbased\s+(?:(?:in|at)\s+)?(?:location|city|country|office)\b|\b(?:visa|degree|education(?:al)?|eligibility|travel|language|security|clearance|experience|skills?)\s+requirements?\b|\bmeet\b(?:(?!\b(?:base|expected|expectations?)\b)[^?.]){0,80}?\brequirements?\b/g;

const SENSITIVE = [
  /\b(ssn|social security|social insurance)\b/i,
  /\bSIN\b/,
  /\b(date of birth|year of birth|birth ?date|birth year|birthday|dob)\b|\bd\.o\.b\b/i,
  /\b(bank (account|details|name|information|info)|account number|routing (number|no)|iban|sort code|swift code)\b/i,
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
  /\b(passport|(?:driver['\u2019]?s?|driving)\s+licen[cs]e|licen[cs]e\s+(number|no\b))/i, // stricter than the panel: any mention, not only a number
  /^(?=.*\bvisa\b)(?=.*(\bnumbers?\b|\bnum\b|\bno\.|\bno$|#|\bid\b|\bidentification\b))/i, // the panel's own form: the number word anywhere
];

/** Answers AGENTS.md keeps with the applicant, and self-identification, which the bank's own eeo entries answer. */
export const APPLICANT_ONLY = /\b(?:shar(?:e|ing) (?:my|your)\b[^?.]{0,60}\b(?:information|info|data|details|resume|cv|profile)\b[^?.]{0,40}\bwith|consent\w*|agree\w*|acknowledg\w*|certif(?:y|ies|ied|ication)|attest\w*|declar\w*|i confirm|confirm (?:that|the above)|(?:may|can|could) we (?:share|keep|retain|store|process|use)|process(?:ing)? (?:of )?(?:my|your) (?:personal )?(?:data|information)|(?:resume|cv|application|details|data|profile|information) on file|(?:candidate|applicant|recruitment|data protection) notice|accept\w*|authori[sz]e|terms|privacy (?:notice|policy|statement)|criminal|crimes?|convict\w*|charged|charges|indict\w*|offen[cs]es?|felon\w*|misdemeanou?r\w*|arrest\w*|guilty|no contest|nolo|plead\w*|sued|lawsuits?|litigation|legal proceedings?|bankrupt\w*|credit (?:check|history|report)|background (?:check|screen)\w*|drug (?:test|screen)\w*|non-?compete|non-?solicit\w*|restrictive covenant|post-?employment|arbitrat\w*|conflicts? of interest|relatives?|family members?|related to (?:anyone|someone|any(?: of)? (?:our )?employees?|an? (?:current )?employee)|terminat\w*|fired|dismiss\w*|resign\w*|signature|signed|to sign|password|disab\w*|accommodat\w*|veterans?|military|gender|sex|sexual|orientation|transgender|lgbt\w*|race|racial|ethnic\w*|national origin|identify as|hispanic|latin[oax]|pronouns?|religio\w*|pregnan\w*|marital|married|age(?![-\w])|how old|sms|whatsapp|opt[- ]?in|text (?:me|messages?|updates))\b/i;

/** Pay words beyond COMP_LABEL (the panel refuses the same, bank-save-actions.js EXTRA_PAY). */
const EXTRA_PAY = /\b(?:(?:desired|expected|current|target|total) tc|tc expectations?|total comp\w*|stipends?|(?:desired|expected|compensation|salary|total|benefits?|relocation|pay) packages?|remun\w*|(?:hourly|daily|day|bill(?:ing)?|pay|contract|consulting)[- ]rates?|rate expectations?|bonus\w*|(?<!diversity, )(?<!diversity )equity(?! and inclusion)|stock (?:options?|grants?|units?|comp\w*)|rsus?|commission\w*)\b/i;

/** AI use in this application stays the applicant's answer (AGENTS.md); asking which AI tools someone uses at work does not. */
const AI_USE = /\b(?:ai|artificial intelligence|generative|chatgpt|gpt|llms?|copilot)\b(?=.*\b(?:application|cover letter|resume|cv|this form|answers?|responses?)\b)|\b(?:application|cover letter|resume|cv|answers?|responses?)\b(?=.*\b(?:ai|artificial intelligence|generative|chatgpt|gpt|llms?)\b)/i;

/** What jf stores and matches: compatibility forms folded, dotless and dotted i read as i (Python's re.I folds them), whitespace collapsed. */
export const normaliseLabel = (text: string): string => String(text).normalize("NFKC").replace(/ı/g, "i").replace(/İ/g, "I").replace(/̇/g, "").replace(/\s+/g, " ").trim();

const isPay = (lower: string): boolean => COMP_LABEL.test(lower) || AMBIGUOUS_PAY_WORDS.test(lower.replace(NOT_PAY_PHRASE, " "));

/** True when Save to bank must refuse this question: pay, a sensitive identifier, or an answer that stays the applicant's. */
export function isProtectedLabel(raw: string): boolean {
  const label = normaliseLabel(raw);
  return isPay(label.toLowerCase()) || EXTRA_PAY.test(label) || SENSITIVE.some((pattern) => pattern.test(label)) || APPLICANT_ONLY.test(label) || AI_USE.test(label);
}
