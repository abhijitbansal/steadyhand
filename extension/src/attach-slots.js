// attach-slots.js: pure decisions for "Fill and attach". Which file input is a resume or cover-letter slot, which job
// file goes in it, and how the bytes travel to the page. An ES module for the panel; no DOM, no network.
//
// Conservative on purpose: a file input that is not clearly a resume or cover-letter slot is never touched, only listed.

/** Mirror RESUME_SHAPE / COVER_SHAPE in local/lib/upload-gate.ts (any owner's file stem; the manager checks the exact one); safety.test.js fails when they drift. */
export const RESUME_NAME = /^(?!(?:Resume|Cover|Letter)-)[A-Z][A-Za-z0-9]*(?:-(?!(?:Resume|Cover|Letter)-)[A-Za-z0-9]+){0,5}?-Resume-[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.pdf$/;
export const COVER_NAME = /^(?!(?:Resume|Cover|Letter)-)[A-Z][A-Za-z0-9]*(?:-(?!(?:Resume|Cover|Letter)-)[A-Za-z0-9]+){0,5}?-Cover-Letter-[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(pdf|txt)$/;

const MIME = { pdf: "application/pdf", txt: "text/plain" };
const BASE64_CHUNK = 0x8000;
const LETTERS = "\\p{L}\\p{M}"; // any script: a label in Cyrillic or CJK has words of its own too
const RESUME_PHRASE = "(?:resume|r[e\\u00e9]sum[e\\u00e9]|cv|curriculum[\\s_-]*vitae)";
const COVER_PHRASE = "cover[\\s_-]*(?:letter|note)s?"; // "cover" alone is a photo, a page or a book: letter or note must follow
const phrase = (source, flags) => new RegExp(`(?<![${LETTERS}])${source}(?![${LETTERS}])`, `${flags}u`);
/** Words that may surround the resume or cover letter name in a label without changing what the field is for. */
const LABEL_FILLER = new Set([
  "upload", "attach", "add", "select", "choose", "browse", "drop", "your", "my", "the", "a", "an", "file", "document",
  "or", "and", "optional", "required", "pdf", "word", "doc", "docx", "txt", "here", "please", "new", "latest", "current", "updated",
]);
const NOTES = /\([^)]*\)|\[[^\]]*\]/g;
const fold = (text) => String(text).normalize("NFKC").toLowerCase();

/** "resumeUpload" reads as "resume Upload": an automation id runs its words together. */
const splitWords = (text) => String(text).replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");

/** Which of the two kinds a hint (an input's name, id or aria-label, or its holder's automation id) names; null for neither or both. */
function hintKind(text) {
  const resume = phrase(RESUME_PHRASE, "i").test(text);
  const cover = phrase(COVER_PHRASE, "i").test(text);
  return resume === cover ? null : resume ? "resume" : "cover";
}

/**
 * What a visible label says: the kinds it names, and whether it has other words of its own. Bracketed notes are dropped
 * and the resume and cover letter names are taken out; what is left must be filler ("Upload your ... (PDF)") for the
 * label to be plain. "Other documents (e.g. CV, transcripts)" and "Resume parsing: upload to autofill" are not.
 */
function readLabel(label) {
  const kinds = new Set();
  const rest = fold(label)
    .replace(NOTES, " ")
    .replace(phrase(COVER_PHRASE, "gi"), () => { kinds.add("cover"); return " "; })
    .replace(phrase(RESUME_PHRASE, "gi"), () => { kinds.add("resume"); return " "; });
  const words = rest.split(new RegExp(`[^${LETTERS}]+`, "u")).filter(Boolean);
  return { kinds, hasOtherWords: !words.every((word) => LABEL_FILLER.has(word)) };
}

/**
 * "resume", "cover" or null. A label with words of its own decides on its own, and only when it is a plain resume or
 * cover letter label: it names exactly one of them and nothing else. "Cover photo", "Book cover", "Other documents (e.g.
 * CV)" and "Resume or cover letter" are null, and no hint rescues them. Only a label with no words of its own ("",
 * "Upload") falls back to the input's name, id and aria-label and its holder's automation id (`owner`), again only when
 * they name exactly one (only the holder's id has its run-together words split: "resumeUpload"). A label that is just
 * the input's own data-automation-id, on an input with no name, id or aria-label ("file-upload-input-ref", what the scan
 * falls back to when Workday gives the input no other name), is no label of its own either.
 */
export function classifySlot(slot) {
  const raw = typeof slot.label === "string" ? slot.label : "";
  const ownId = typeof slot.automationId === "string" ? slot.automationId.trim() : "";
  const unnamed = [slot.name, slot.domId, slot.aria].every((v) => typeof v !== "string" || v.trim() === "");
  const label = unnamed && ownId !== "" && raw.trim() === ownId ? "" : raw;
  const { kinds, hasOtherWords } = readLabel(label);
  if (kinds.size > 0 || hasOtherWords) return !hasOtherWords && kinds.size === 1 ? [...kinds][0] : null;
  const own = [slot.name, slot.domId, slot.aria].filter((v) => typeof v === "string");
  return hintKind(fold([...own, typeof slot.owner === "string" ? splitWords(slot.owner) : ""].join(" ")));
}

/** The `accept` attribute allows this file name (extensions, mime types, wildcards); empty accepts anything. */
export function acceptsFile(accept, name) {
  const tokens = String(accept ?? "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0) return true;
  const lower = name.toLowerCase();
  const type = MIME[lower.slice(lower.lastIndexOf(".") + 1)] ?? "";
  return tokens.some((token) => {
    if (token === "*/*" || token === "*") return true;
    if (token.startsWith(".")) return lower.endsWith(token);
    if (token.endsWith("/*")) return type.startsWith(token.slice(0, -1));
    return token === type;
  });
}

const hasText = (name, ext) => name.toLowerCase().endsWith(ext);

function resumeChoice(slot, resumes) {
  if (resumes.length === 0) return { reason: "no resume PDF in the job folder" };
  if (resumes.length > 1) return { reason: "more than one resume PDF in the job folder" };
  return acceptsFile(slot.accept, resumes[0]) ? { name: resumes[0] } : { reason: "this field does not accept a PDF" };
}

function coverChoice(slot, covers) {
  const pdfs = covers.filter((n) => hasText(n, ".pdf"));
  const texts = covers.filter((n) => hasText(n, ".txt"));
  if (covers.length === 0) return { reason: "no cover letter file in the job folder" };
  if (pdfs.length > 1 || texts.length > 1) return { reason: "more than one cover letter file in the job folder" };
  const name = [...pdfs, ...texts].find((n) => acceptsFile(slot.accept, n));
  return name ? { name } : { reason: "this field does not accept the cover letter file types (PDF or text); the cover letter is not converted" };
}

/**
 * slots: [{ id, label, accept, name, domId, aria, automationId, owner, hasFile, hiddenNoTwin }] for the page's file inputs; materials: the job's file names.
 * Returns { assignments: [{ id, label, kind, name }], review: [{ label, reason }] } in slot order. A slot goes to
 * review (and is left untouched) when it is not clearly a resume or cover slot, already holds a file, shares its kind
 * with another slot, or has no acceptable file.
 */
export function planAttachments({ slots, materials, wantCover }) {
  const names = Array.isArray(materials) ? materials : [];
  const resumes = names.filter((n) => RESUME_NAME.test(n));
  const covers = names.filter((n) => COVER_NAME.test(n));
  const kinds = slots.map((slot) => (slot.hiddenNoTwin === true ? null : classifySlot(slot))); // a honeypot is not a slot, so it never makes a visible one "ambiguous"
  const count = (kind) => kinds.filter((k) => k === kind).length;
  const assignments = [];
  const review = [];
  slots.forEach((slot, index) => {
    const kind = kinds[index];
    const note = (reason) => review.push({ label: slot.label || "(file upload)", reason });
    if (slot.hiddenNoTwin === true) return note("a hidden upload field with nothing visible to go with it: attach it yourself");
    if (kind === null) return note("not a resume or cover letter field: attach it yourself");
    if (slot.hasFile) return note("already has a file");
    if (count(kind) > 1) return note(`more than one ${kind === "cover" ? "cover letter" : "resume"} field: attach it yourself`);
    if (kind === "cover" && !wantCover) return note("skipped: you chose to skip the cover letter");
    const choice = kind === "resume" ? resumeChoice(slot, resumes) : coverChoice(slot, covers);
    if (choice.name) return assignments.push({ id: slot.id, label: slot.label, kind, name: choice.name });
    return note(choice.reason);
  });
  return { assignments, review };
}

/** Said for a plan row whose field is no longer on the page (form-plan-rows.js uses the same words). */
export const STALE_PLAN_WORDS = "the page changed since the plan: plan again";

/** "resume" or "cover" for an attach row's `file` (the keyword, or the job's real file name); null for anything else. */
function planKind(file) {
  if (file === "resume" || file === "cover") return file;
  if (typeof file !== "string") return null;
  if (RESUME_NAME.test(file)) return "resume";
  return COVER_NAME.test(file) ? "cover" : null;
}

/**
 * The file for a slot when the plan names a kind: the row says resume or cover, the slot decides which file (the PDF or the
 * text of a cover letter), exactly as `planAttachments` picks. A row that names a real file must name one of the job's files,
 * and for a resume the one that is picked.
 */
function plannedChoice(slot, kind, file, resumes, covers) {
  const choice = kind === "resume" ? resumeChoice(slot, resumes) : coverChoice(slot, covers);
  if (!choice.name || file === "resume" || file === "cover") return choice;
  const named = kind === "resume" ? choice.name === file : covers.includes(file);
  return named ? choice : { reason: "the planned file is not in the job folder" };
}

/**
 * The same result as `planAttachments`, but the plan decides which slot gets which kind: `rows` are the attach rows of
 * `jf form-plan resolve` ({ id, file }), so `classifySlot` is not asked. A slot with no row is left untouched and not
 * listed. Every other refusal is the same: a hidden upload with no twin, a file already there, an unacceptable type,
 * two slots for one kind, a cover letter the applicant skipped. A row whose slot is gone goes to review. `rows` carry the id their slot has on THIS
 * scan (the caller finds the slot by widget and label with plan-match.js `retargetRows`, never by the id the plan was made with), and each
 * review line of a slot carries that slot's `id`.
 */
export function assignmentsFromPlan({ slots, rows, materials, wantCover }) {
  const names = Array.isArray(materials) ? materials : [];
  const resumes = names.filter((n) => RESUME_NAME.test(n));
  const covers = names.filter((n) => COVER_NAME.test(n));
  const rowFor = new Map();
  for (const row of Array.isArray(rows) ? rows : []) if (row && row.action === "attach" && typeof row.id === "string" && !rowFor.has(row.id)) rowFor.set(row.id, row);
  const kindOf = (slot) => (slot.hiddenNoTwin === true || !rowFor.has(slot.id) ? null : planKind(rowFor.get(slot.id).file));
  const count = (kind) => slots.filter((slot) => kindOf(slot) === kind).length;
  const assignments = [];
  const review = [];
  slots.forEach((slot) => {
    const row = rowFor.get(slot.id);
    if (!row) return;
    const note = (reason) => review.push({ label: slot.label || "(file upload)", reason, id: slot.id }); // the id lets the caller tie the line to its plan row
    if (slot.hiddenNoTwin === true) return note("a hidden upload field with nothing visible to go with it: attach it yourself");
    const kind = kindOf(slot);
    if (kind === null) return note("not a resume or cover letter file: attach it yourself");
    if (slot.hasFile) return note("already has a file");
    if (count(kind) > 1) return note(`more than one ${kind === "cover" ? "cover letter" : "resume"} field: attach it yourself`);
    if (kind === "cover" && !wantCover) return note("skipped: you chose to skip the cover letter");
    const choice = plannedChoice(slot, kind, row.file, resumes, covers);
    if (choice.name) return assignments.push({ id: slot.id, label: slot.label, kind, name: choice.name });
    return note(choice.reason);
  });
  const onPage = new Set(slots.map((slot) => slot.id));
  for (const id of rowFor.keys()) if (!onPage.has(id)) review.push({ label: "(file upload)", reason: STALE_PLAN_WORDS });
  return { assignments, review };
}

/** Base64 of the bytes, built in chunks (one String.fromCharCode over a large file would overflow the argument limit). */
export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
  return btoa(binary);
}

/** What the page script receives: the name, the type that name implies, the field label it must still match, and the bytes. */
export function uploadSpec({ name, label, buffer }) {
  const type = MIME[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
  return { name, label, type, base64: toBase64(buffer) };
}
