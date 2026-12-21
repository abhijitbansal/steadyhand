import type { HistoryEntry } from "@/lib/types";

/** Mirrors `jf local-data` (jobfinder/localdata.py). `LOCAL_JOB_KEYS` is checked against the real command in data.test.ts. */

/** What the primary "Move to next stage" button does (jobfinder/stages.py). */
export type Advance =
  | { kind: "status"; status: string; blocked: string }
  | { kind: "blocked"; note: string }
  | { kind: "menu"; stage: string }
  | { kind: "end" };

export interface StageDef {
  id: string;
  label: string;
  statuses: string[];
  advance: Advance;
  /** The statuses the quiet Change stage menu offers out of this stage; null means every allowed transition. */
  quiet: string[] | null;
  /** Shown in the Advanced status form when the chosen move is not in `quiet`: what setting it by hand skips. */
  by_hand: string | null;
}

export interface Enums {
  statuses: string[];
  channels: string[];
  apply_methods: string[];
  /** The five display stages over the statuses, the labels for statuses whose raw name reads badly, and `allowed_next` per status. */
  stages: StageDef[];
  status_labels: Record<string, string>;
  transitions: Record<string, string[]>;
}

/** Counts and dates for the job timeline; never a value (jobfinder/localdata.py `_timeline`). */
export interface TimelineSummary {
  documents: { files: number; draft_files: number; resume_pdf: boolean; cover_text: boolean; newest_on: string | null; resume_version: string | null };
  form: { rows: number; by_source: Record<string, number>; read_back: number; recorded_on: string | null };
  responses: { received: number; sent: number; last_received_on: string | null; last_sent_on: string | null };
}

export interface LocalMessage {
  file: string;
  date: string | null;
  direction: "in" | "out" | string;
  channel: string;
  counterpart: string | null;
  subject: string;
  body: string;
}

export interface LocalField {
  label: string | null;
  type: string | null;
  value: unknown;
  source: string | null;
  read_back: boolean | null;
  canonical_key: string | null;
}

export interface LocalJob {
  id: string;
  company: string;
  title: string;
  status: string;
  score: number | null;
  score_band: string | null;
  found: string | null;
  applied_on: string | null;
  next_action: string | null;
  next_action_due: string | null;
  location: string | null;
  remote: string | null;
  apply_method: string | null;
  apply_url: string | null;
  /** Where apply_url came from; null when it predates the field. */
  apply_url_source: ApplyUrlSource | null;
  /** A link a search found, waiting for the owner to confirm it. */
  apply_url_suggested: string | null;
  ats: string | null;
  comp_posted: string | null;
  /** How the job was found (`SOURCES` in jobfinder/model.py); an empty list when none is recorded. Words: site/lib/sources.ts. */
  sources: string[];
  urls: string[];
  contacts: string[];
  score_reasons: string[];
  messages: LocalMessage[];
  materials: string[];
  record_missing: string[];
  /** The same check for a submission made without a cover letter (`cover_letter: "none"`). */
  record_missing_no_cover: string[];
  fields: LocalField[] | null;
  /** The active company case-study link's token (a secret capability): never put it in a client prop; only its href is rendered. */
  link_token: string | null;
  timeline: TimelineSummary;
  /** True when a posting or suggested link was left out because it holds text the exports refuse (a money amount, a withheld answer, the comp figure). */
  links_withheld: boolean;
  /** True when the job's `jd.md` holds no posting text (`store.jd_is_empty`): a tailor run is refused for it. A boolean only, never the text. */
  jd_empty: boolean;
  /** True when that text is missing and one of the job's links is one `jf fetch-posting` can read: a tailor run fetches it first instead of being refused. */
  jd_fetchable: boolean;
  /** Status changes, dismissals, snoozes and follow-ups, oldest first; `note` and `action` come redacted and masked. */
  history: LocalHistoryEntry[];
}

/** A history row as `jf local-data` sends it: the hosted entry plus where it is stored and whether Undo applies. */
export interface LocalHistoryEntry extends HistoryEntry {
  /** The entry's stored position in the job's history: what `jf undo <job> <n>` takes and an `undone` row's `ref` names. */
  index: number;
  /** `history.can_undo`: false for rows that cannot be reversed now (hide the Undo button). */
  can_undo: boolean;
}

export interface LocalContact {
  slug: string;
  name: string;
  kind: string;
  company: string | null;
  channel: string | null;
  email: string | null;
  linkedin_url: string | null;
  jobs: string[] | null;
  last_touch: string | null;
  next_action: string | null;
  next_action_due: string | null;
}

/** Never carries a value: only whether one is stored. */
export interface BankRow {
  key: string;
  question: string;
  /** Label regexes (or plain text turned into one) the bank matches form labels with; never a value. */
  labels: string[];
  policy: string;
  comp: boolean;
  has_value: boolean;
}

/** One candidate a search found and the owner has not decided. Text is masked; `description` and the pay check are never carried (jobfinder/localdata.py `_candidate_item`). */
export interface CandidateItem {
  id: string;
  company: string;
  title: string;
  location: string;
  /** Null when the link held a guarded value and was dropped. */
  url: string | null;
  /** A word from `SOURCES` in jobfinder/model.py (labels: site/lib/sources.ts). */
  source: string;
  /** Every source that found it and the day, first one first (absent from an older `jf`). */
  sources?: { source: string; found: string }[];
  /** The posted pay as the posting wrote it (owner text, like `comp_posted`). */
  pay_text: string | null;
  reason: string | null;
  /** Worked out by `jf` from the subscores and the pay; null until a scoring pass filled the subscores. */
  score: number | null;
  band: string | null;
  /** "title filter" for a row the title filter dropped, else null. */
  filtered: string | null;
  /** The posting key (`linkedin:<id>` for a LinkedIn result); null when it held a guarded value, absent from an older `jf`. */
  source_id?: string | null;
  /** The company application page a link lookup found for a LinkedIn result, masked like `url`; absent or null when none. A suggestion for the owner to check. */
  apply_url_suggested?: string | null;
}

/** A run that still holds an undecided candidate, newest first. */
export interface CandidateRun {
  run: string;
  /** alerts, boards, free, link, page or score (`MODES` in jobfinder/candidates_schema.py). */
  mode: string;
  via: string;
  started: string | null;
  received: number;
  items: CandidateItem[];
}

/** What a search looks for (`jf local-data`): the comp-free criteria copy and the watched companies. Text is masked. */
export interface SearchScope {
  criteria: { heading: string; lines: string[] }[];
  /** `board`: a company job board is polled for it. */
  companies: { name: string; tier: number | null; board: boolean; why: string | null }[];
  /** A file could not be read; `jf validate` or the file itself says why. */
  unreadable: boolean;
}

/** One ignore-list entry (jobfinder/ignored.py), without its posting key and link. Text is masked. */
export interface IgnoredEntry {
  /** i<number>: what Undo takes. */
  id: string;
  scope: "posting" | "company";
  company: string;
  title: string | null;
  reason: string;
  date: string;
  found_via: string;
  via: string;
}

/** profile/owner.yaml as `jf local-data` carries it. The contact lines are what the public case pages show (the manager's preview shows the same). */
export interface LocalOwner {
  display_name: string;
  file_stem: string;
  master_resume_dir?: string;
  archetypes?: readonly string[];
  contact_email?: string | null;
  website?: string | null;
  linkedin?: string | null;
}

export interface LocalData {
  generated_at: string;
  enums: Enums;
  /** Origin the case-study pages live under; null when no job has an active company link. */
  site_url: string | null;
  /**
   * Whether the case-study site is on at all (`site_url` set in profile/owner.yaml), whatever the tracker holds. `site_url` above is
   * also null when the site is on but no company link is active, so only `site_on === false` means "no link to check". Absent
   * (an older jf) counts as on: the upload gate fails closed.
   */
  site_on?: boolean;
  /** Whose workspace this is (profile/owner.yaml); null when it has no owner file yet. The upload gate reads `file_stem`. */
  owner: LocalOwner | null;
  jobs: LocalJob[];
  contacts: LocalContact[];
  bank: BankRow[];
  candidates: CandidateRun[];
  /** How many candidate runs could not be read and were left out (`jf validate` says which). */
  candidates_unreadable: number;
  search_scope: SearchScope;
  ignored: IgnoredEntry[];
  /** True when tracker/ignored.yaml could not be read: `ignored` is empty because of that, not because nothing is ignored. */
  ignored_unreadable: boolean;
}

/** Mirrors `APPLY_URL_SOURCES` in jobfinder/model.py (data.test.ts compares them through `jf local-data`'s real output). */
export const APPLY_URL_SOURCES = ["posting", "submission", "owner", "extension", "search"] as const;
export type ApplyUrlSource = (typeof APPLY_URL_SOURCES)[number];

export const LOCAL_JOB_KEYS: readonly string[] = [
  "id", "company", "title", "status", "score", "score_band", "found", "applied_on", "next_action", "next_action_due",
  "location", "remote", "apply_method", "apply_url", "apply_url_source", "apply_url_suggested", "ats", "comp_posted", "sources", "urls", "contacts", "score_reasons",
  "messages", "materials", "record_missing", "record_missing_no_cover", "fields", "link_token", "timeline",
  "history", "links_withheld", "jd_empty", "jd_fetchable",
];
