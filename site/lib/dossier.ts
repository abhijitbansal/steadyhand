import { findDossier, type DossierRow } from "./db";
import type { Block, Dossier, FitRow, TimelineRow } from "./types";

type Guard<T> = (value: unknown) => value is T;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isBlock: Guard<Block> = (value): value is Block => {
  if (!isRecord(value) || typeof value.text !== "string") return false;
  if (value.t === "p" || value.t === "li") return true;
  return value.t === "h" && typeof value.level === "number";
};

const isFitRow: Guard<FitRow> = (value): value is FitRow =>
  isRecord(value) && typeof value.need === "string" && typeof value.evidence === "string";

const isTimelineRow: Guard<TimelineRow> = (value): value is TimelineRow =>
  isRecord(value) && typeof value.text === "string" && (value.date === null || typeof value.date === "string");

function parseList<T>(text: string | null, guard: Guard<T>): T[] | null {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return Array.isArray(parsed) && parsed.every(guard) ? (parsed as T[]) : null;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

// The Highlights row is optional: NULL, bad JSON or a bad shape leaves the row out, never the page (logged by kind only, no token).
function parseHighlights(text: string | null): string[] {
  if (text === null) return [];
  const list = parseList(text, isText);
  if (list === null) console.error("dossier highlights malformed");
  return list ?? [];
}

// Shape-checks every JSON column; any defect makes the whole dossier unusable (the page answers 404, never half a page).
export function parseDossier(row: DossierRow): Dossier | null {
  const resume = parseList(row.resume_json, isBlock);
  if (!resume || row.applied_month === null) return null;
  if (row.kind === "general") return { kind: "general", appliedMonth: row.applied_month, resume };
  const fit = parseList(row.fit_json, isFitRow);
  const timeline = parseList(row.timeline_json, isTimelineRow);
  const cover = parseList(row.cover_json, isBlock);
  if (row.kind !== "company" || row.company === null || row.role === null || row.why === null || !fit || !timeline || !cover) return null;
  return {
    kind: "company", company: row.company, role: row.role, appliedMonth: row.applied_month, why: row.why,
    fit, timeline, resume, cover, showSystem: row.show_system !== 0, coverPdf: row.cover_pdf_key != null,
    highlights: parseHighlights(row.highlights_json),
  };
}

// Logs never carry the token: a dossier problem is reported by kind only.
export async function loadDossier(db: D1Database, token: string): Promise<Dossier | null> {
  const row = await findDossier(db, token);
  if (!row) {
    console.error("dossier row missing for an active link");
    return null;
  }
  const dossier = parseDossier(row);
  if (!dossier) console.error(`dossier row malformed (kind ${row.kind})`);
  return dossier;
}
