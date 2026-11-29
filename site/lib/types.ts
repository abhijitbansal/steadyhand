export type Tier = "owner" | "shared";

export interface SharedJob {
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
}

export interface Message {
  date: string | null;
  direction: "in" | "out";
  channel: string;
  counterpart: string | null;
  subject: string;
  body: string | null;
}

/** One entry of a job's `history` (jobfinder/history.py); `note` and `action` come redacted of money amounts. */
export interface HistoryEntry {
  date: string;
  kind: string;
  via: string;
  note?: string;
  from?: string | null;
  to?: string;
  action?: string | null;
  due?: string | null;
  from_due?: string | null;
  to_due?: string;
  prev_due?: string | null;
  next_due?: string;
  /** On an `undone` entry: the position of the entry it reverses. */
  ref?: number;
}

export interface OwnerJob extends SharedJob {
  /** The active company case-study link's token (a secret capability); owner bundle only, null without a link. */
  link_token: string | null;
  /** How the job was found (`SOURCES` in jobfinder/model.py); owner bundle only, labelled by site/lib/sources.ts. */
  sources: string[];
  urls: string[];
  contacts: string[];
  score_reasons: string[];
  messages: Message[];
  history: HistoryEntry[];
}

export interface Contact {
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

export interface SharedBundle { generated_at: string; jobs: SharedJob[] }
export interface OwnerBundle { generated_at: string; jobs: OwnerJob[]; contacts: Contact[] }

export interface PublicBundle {
  as_of_week: string;
  jobs_found: number;
  scored: number;
  skipped: number;
  pursued: number;
  applied: number;
  by_status: Record<string, number>;
  by_source: Record<string, number>;
}

export type ReplayStep =
  | { key: "discovery"; title: string; day: number; sources: string[]; postings_merged: number }
  | { key: "requirements"; title: string; remote: string; location_gate: "pass" | "fail"; requirements: { text: string; status: "match" | "gap" }[] }
  | { key: "score"; title: string; weights: Record<string, number>; withheld: string[]; total: number | null; band: string | null; gates: string[] }
  | { key: "tailoring"; title: string; claims: { claim: string; evidence: string }[] }
  | { key: "human_gate"; title: string; agent_stopped_at: string; applied_day: number | null; messages: { in: number; out: number } };

export interface ReplayData { alias: string; steps: ReplayStep[] }

export type Block = { t: "h"; level: number; text: string } | { t: "p" | "li"; text: string };
export interface FitRow { need: string; evidence: string }
export interface TimelineRow { text: string; date: string | null }

export interface CompanyDossier {
  kind: "company";
  company: string;
  role: string;
  appliedMonth: string;
  why: string;
  fit: FitRow[];
  timeline: TimelineRow[];
  resume: Block[];
  cover: Block[];
  showSystem: boolean;
  /** The link also serves the cover letter as a PDF. */
  coverPdf: boolean;
  /** The tailored resume's Highlights bullets; empty when the row has none (the page leaves the row out). */
  highlights: string[];
}
export interface GeneralDossier { kind: "general"; appliedMonth: string; resume: Block[] }
export type Dossier = CompanyDossier | GeneralDossier;

export interface StoryContent {
  headline: string;
  now: string;
  rules: string[];
}
