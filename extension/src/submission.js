// submission.js: does this page look like the confirmation of a submitted application? Pure functions over a page
// address, a title and (optionally) the page text. An ES module shared by the service worker (address and title, on every
// tab event) and the panel (also the text, when the applicant already granted access to the site). It never runs in a page.
//
// A signal is only a hint. Nothing here records anything; the panel shows "Looks submitted" and the applicant decides.
//
// The address: words are looked for in the path, the query and a hash route (#/...), NEVER in the host. A segment is split
// into words at every hyphen, underscore, dot, digit or camelCase step, and it signals only when ONE signal word is left
// after the filler words (`application`, `apply`, `you`, `for` ...) are taken out: `/thank-you`, `/applyConfirmation`,
// `/application_received` signal; `/thank-you-card-designer`, `/123-order-confirmation-specialist`,
// `/confirmation-of-details` do not. A query is read per parameter: the VALUE signals (`status=success`,
// `career_ns=job_application_confirmation`), or the KEY does when the value is not a "false" word (`submitted=true`).
// Parameters that carry an address (`redirect`, `next`, `returnUrl` ...) or a tracking value are not read, a form step
// (`step=confirmation`) is not a confirmation, and `confirmed` is not a signal at all (an email link says it too).
// A segment that talks about an email check, an account, a profile, a review step and the like cannot signal, and neither
// can the segment after it (`/account-creation/complete`); a list of applications (`/candidate/applications?status=submitted`)
// is a dashboard, not a confirmation.
// The title and the text: whole phrases from a table ("application submitted", "thank you for applying"), never a bare
// word. A phrase inside a sentence that opens with a condition ("Once your application has been submitted ...") or runs on
// into one ("... is submitted only when you click Submit") is the form explaining itself. A title that is only "Thank you"
// counts unless it is about an email, an account, a profile, a community ...; a full phrase in a title always counts.
// When the address or a short title says the page is a review step, a profile or an account, the text is not judged.
// A watcher keeps the keys of the signals the page already showed when the fill began and passes them as `ignore`.
// A signal found in the address carries the digest of that address in its key, so the same word in a later, different
// address is news again.

const MAX_TEXT = 200_000;
const MAX_LABEL = 80;
const LOOK_BACK = 40;
const LOOK_AHEAD = 40;
const SHORT_TITLE_WORDS = 4;

const STRONG = new Set(["thank", "thanks", "thankyou", "confirmation", "submitted"]);
const WEAK = new Set(["success", "successful", "complete", "completed", "received"]);
/** Words that may sit next to a signal word without changing what the segment is: `application-received`, `thank-you`, `status=success`. */
const FILLER = new Set(["application", "apply", "applying", "applied", "form", "page", "step", "status", "result", "job", "you", "your", "for", "successfully"]);
/** A segment with one of these is about something else (an email check, an account, a profile, a review step). */
const DISQUALIFY = new Set([
  "email", "mail", "account", "password", "reset", "verify", "verification", "profile", "stories", "story",
  "review", "preview", "draft", "register", "registration", "signup", "login", "signin", "create", "creation",
]);
/** What makes the NEXT segment about something else: a review step before `/submitted` is the way to the confirmation, so it is not here. */
const CONTEXT_DISQUALIFY = new Set([...DISQUALIFY].filter((word) => !["review", "preview", "draft"].includes(word)).concat("applications"));
/** A path with one of these is a list or a dashboard of applications: its query (`?status=submitted`) is a filter. */
const LISTING = new Set(["applications", "dashboard", "myjobs"]);
const TRACKING_KEY = /^(utm_.*|gh_src|gh_jid|source|ref|trk)$/i;
/** Parameters that hold an address to go to next (the page we are on is not that one). */
const REDIRECT_KEY = /^(?:redirect\w*|return\w*|next|continue|callback\w*|goto|back\w*|dest\w*|url|\w*url|\w*uri)$/i;
/** `step=confirmation` names a step of the form (confirm your details); it is not the confirmation. */
const STEP_KEY = /^(?:step|stage|section|tab|view|phase|page)$/i;
const FALSE_VALUE = /^(false|0|no|none|null)$/i;
const HASH_ROUTE = /^#!?\//;

const WORDS = /[^\p{L}\p{N}]+/u;
const wordsOf = (text) => text.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").toLowerCase().split(WORDS).filter((word) => word !== "" && !/^\d+$/.test(word));

function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const isDisqualified = (words) => words.some((word) => DISQUALIFY.has(word));

/** The word a list of words signals, or "" (exactly one signal word and nothing but filler beside it). */
function signalWord(words) {
  const rest = words.filter((word) => !FILLER.has(word));
  return rest.length === 1 && (STRONG.has(rest[0]) || WEAK.has(rest[0])) ? rest[0] : "";
}

/** A short non-cryptographic digest (53 bits, hex). It tells two addresses apart; it is not the address. */
function digest(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

function parsedAddress(url) {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The digest of the page address without its host: the path (a trailing slash does not count), the query and a hash route.
 * "" for something that is not an http(s) address. The watch stores this instead of the address.
 */
export function addressDigest(url) {
  const parsed = parsedAddress(url);
  if (!parsed) return "";
  const route = HASH_ROUTE.test(parsed.hash) ? parsed.hash : "";
  return digest(`${parsed.pathname.replace(/\/+$/, "")}${parsed.search}${route}`);
}

const urlSignal = (where, word, at) => {
  const id = `url:${where}:${word}`;
  return { source: "url", where, word, id, key: `${id}@${at}`, describe: `the page address has “${word}” in its ${{ path: "path", query: "query", hash: "part after the #" }[where]}` };
};

/** Signals in the segments of one path, and whether the path (its last two segments) makes the query that follows meaningless. */
function pathSignals(path, where, at) {
  const segments = path.split("/").map((segment) => wordsOf(decoded(segment))).filter((words) => words.length > 0);
  const found = [];
  segments.forEach((words, index) => {
    if (isDisqualified(words)) return;
    const word = signalWord(words);
    if (word === "") return;
    const before = index > 0 ? segments[index - 1] : [];
    if (before.some((w) => CONTEXT_DISQUALIFY.has(w))) return;
    if (WEAK.has(word) && isDisqualified(before)) return;
    found.push(urlSignal(where, word, at));
  });
  const last = segments[segments.length - 1] ?? [];
  const before = segments[segments.length - 2] ?? [];
  const flat = segments.flat();
  const listing = flat.some((word) => LISTING.has(word)) || (flat.includes("my") && flat.includes("jobs"));
  return { found, blocksQuery: isDisqualified(last) || isDisqualified(before) || listing };
}

function querySignals(params, where, at) {
  const found = [];
  for (const [key, rawValue] of params) {
    const value = decoded(rawValue).trim();
    if (TRACKING_KEY.test(key) || REDIRECT_KEY.test(key) || FALSE_VALUE.test(value) || /[/\\]/.test(value)) continue;
    const keyWords = wordsOf(decoded(key));
    const valueWords = wordsOf(value);
    if (isDisqualified(keyWords) || isDisqualified(valueWords)) continue;
    const word = signalWord(valueWords) || signalWord(keyWords);
    if (word === "" || (word === "confirmation" && STEP_KEY.test(key))) continue;
    found.push(urlSignal(where, word, at));
  }
  return found;
}

/** { signals, disqualified }: the signals in the address, and whether the address says the page is a step, an account, a list ... */
function addressSignals(url) {
  const parsed = parsedAddress(url);
  if (!parsed) return { signals: [], disqualified: false };
  const at = addressDigest(url);
  const path = pathSignals(parsed.pathname, "path", at);
  const signals = [...path.found, ...(path.blocksQuery ? [] : querySignals(parsed.searchParams, "query", at))];
  let disqualified = path.blocksQuery;
  if (HASH_ROUTE.test(parsed.hash)) {
    const [hashPath, hashQuery = ""] = parsed.hash.replace(/^#!?/, "").split("?");
    const inHash = pathSignals(hashPath, "hash", at);
    signals.push(...inHash.found, ...(inHash.blocksQuery ? [] : querySignals(new URLSearchParams(hashQuery), "hash", at)));
    disqualified = disqualified || inHash.blocksQuery;
  }
  return { signals, disqualified };
}

// ---- phrases (title and text) ---------------------------------------------------------------------------------------

const END = String.raw`(?=\s*(?:[.!?|,]|$))`; // the phrase ends its sentence
/** Whole phrases, for a title and for the text. */
const PHRASES = [
  { pattern: /\bapplication (?:(?:was |has been |is )(?:successfully )?(?:submitted|received|sent)|(?:successfully )?(?:submitted|received))\b/g },
  { pattern: /\bthank(?:s| you) for (?:applying|your application|submitting your application|completing your application)\b/g },
  { pattern: new RegExp(String.raw`\bthank(?:s| you) for submitting${END}`, "g") },
  { pattern: /\breceived your application\b/g },
  { pattern: /\byou(?:'ve| have) successfully applied\b/g },
  // "Your resume was successfully submitted for parsing" is an upload message, not the application
  { pattern: new RegExp(String.raw`\bsuccessfully submitted${END}`, "g"), notAfter: /\b(?:resume|cv|file|document|profile|email|upload|photo|form)\b/ },
  { pattern: /\bsubmission (?:was |has been |is )?(?:received|complete|completed|successful)\b/g },
];
/** Only a title: a page that is called "Application confirmation". Like the phrases above, it beats TITLE_BLOCK. */
const TITLE_PHRASES = [{ pattern: /\b(?:application|submission) confirmation\b/g }];
/** Only a title that opens with "Thank you" / "Thanks" and stops there (or goes on with a site name): "(1) Thank you | Acme". */
const TITLE_THANKS = [{ pattern: /^\s*(?:\(\d+\)\s*)?thank(?:s| you)(?=\s*(?:$|[!.,:;|–—]|-\s))/g }];
/** A title about an email check, an account, a profile, a community or a review is not a confirmation, unless it holds a full phrase. */
const TITLE_BLOCK = /\b(?:email|e-mail|account|password|profile|verify|verification|sign ?up|signing|register\w*|registration|review|preview|subscri\w+|community|newsletter|alerts?|join\w*)\b/i;
/** Words that open a sentence which only describes what will happen. */
const CONDITIONAL = /\b(?:once|after|when|whenever|if|until|before|unless|will|would|should|may|might|can|could)\b/i;
/** Words that, after the phrase in the same sentence, make it a rule ("is submitted only when you click Submit"). */
const CONDITIONAL_AFTER = /\b(?:when|once|if|only|until|before|unless)\b/i;
/** "Status: Application Received" is a row of a list of applications. */
const STATUS_LABEL = /\bstatus\s*:?\s*$/;
const SENTENCE_END = /[.!?|]/;

function fold(text) {
  return String(text).slice(0, MAX_TEXT).normalize("NFKC").replace(/[‘’ʼ]/g, "'").replace(/[\r\n]+/g, " | ").replace(/\s+/g, " ").toLowerCase();
}

/** The part of the sentence just before `index`, at most LOOK_BACK characters. */
function clauseBefore(text, index) {
  const before = text.slice(Math.max(0, index - LOOK_BACK), index);
  let cut = -1;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    if (SENTENCE_END.test(before[i])) { cut = i; break; }
  }
  return before.slice(cut + 1);
}

/** The part of the sentence just after `index`, at most LOOK_AHEAD characters. */
function clauseAfter(text, index) {
  const after = text.slice(index, index + LOOK_AHEAD);
  const cut = after.search(SENTENCE_END);
  return cut === -1 ? after : after.slice(0, cut);
}

function phraseSignals(source, text, phrases) {
  const folded = fold(text);
  const found = [];
  for (const { pattern, notAfter } of phrases) {
    pattern.lastIndex = 0;
    for (const match of folded.matchAll(pattern)) {
      const before = clauseBefore(folded, match.index);
      if (CONDITIONAL.test(before) || STATUS_LABEL.test(before) || (notAfter && notAfter.test(before))) continue;
      if (CONDITIONAL_AFTER.test(clauseAfter(folded, match.index + match[0].length))) continue;
      const label = match[0].trim().slice(0, MAX_LABEL);
      found.push({ source, word: label, id: `${source}:${label}`, key: `${source}:${label}`, describe: `the page ${source === "title" ? "title says" : "says"} “${label}”` });
    }
  }
  return found;
}

/** { signals, step }: the signals in the title, and whether it is a short title about a review step, a profile, an account ... */
function titleSignals(title) {
  if (typeof title !== "string") return { signals: [], step: false };
  const blocked = TITLE_BLOCK.test(title);
  const full = phraseSignals("title", title, [...PHRASES, ...TITLE_PHRASES]);
  const signals = full.length > 0 || blocked ? full : phraseSignals("title", title, TITLE_THANKS);
  return { signals, step: blocked && signals.length === 0 && title.trim().split(/\s+/).length <= SHORT_TITLE_WORDS };
}

const textSignals = (text) => (typeof text === "string" ? phraseSignals("text", text, PHRASES) : []);

// ---- the two entry points ---------------------------------------------------------------------------------------------

const unique = (signals) => signals.filter((signal, index) => signals.findIndex((other) => other.key === signal.key) === index);

/**
 * Every signal on the page: { source: "url" | "title" | "text", word, id, key, describe, where? }, address first. `id` names the
 * signal; `key` is what a watcher stores to ignore it (for an address signal it includes the digest of the address). Never throws.
 */
export function submissionSignals({ url, title, text } = {}) {
  const address = addressSignals(url);
  const heading = titleSignals(title);
  const body = address.disqualified || heading.step ? [] : textSignals(text);
  return unique([...address.signals, ...heading.signals, ...body]);
}

/**
 * The first signal on the page whose key is not in `opts.ignore` (a Set or an array of keys the page already showed before the
 * fill began, or the applicant dismissed), or null. The result carries `describe`, a sentence fragment for the banner that
 * never repeats the page's own address or text.
 */
export function isSubmissionSignal(input, { ignore } = {}) {
  const skip = ignore instanceof Set ? ignore : new Set(Array.isArray(ignore) ? ignore : []);
  return submissionSignals(input ?? {}).find((signal) => !skip.has(signal.key)) ?? null;
}
