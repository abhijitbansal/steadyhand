import { isNetworkKey, networkKey } from "./ip";
import type { OpenClass } from "./scanners";

const MAX_UA = 512;
const MAX_IP = 64;
const MAX_LABEL = 80;
const MS_PER_DAY = 86_400_000;
// Raw visitor IPs are kept this long, then cleared (the owner flag stays). Owner request 2026-11-15.
export const IP_RETENTION_DAYS = 90;

export type OpenEvent = "open" | "pdf";

type RawLinkStat = Omit<LinkStat, "human" | "scanner" | "unfurl" | "pdf"> & {
  human: number | null;
  scanner: number | null;
  unfurl: number | null;
  pdf: number | null;
};

export interface LinkStat {
  token: string;
  alias: string;
  revoked: string | null;
  kind: string | null;
  human: number;
  scanner: number;
  unfurl: number;
  pdf: number;
  first_open: string | null;
  last_human: string | null;
}

export interface DossierRow {
  token: string;
  kind: "general" | "company";
  company: string | null;
  role: string | null;
  applied_month: string | null;
  why: string | null;
  fit_json: string | null;
  timeline_json: string | null;
  resume_json: string;
  cover_json: string | null;
  pdf_key: string;
  show_system: number;
  /** R2 key of the cover letter PDF, or null when the link serves none. */
  cover_pdf_key: string | null;
  /** JSON list of the resume's Highlights bullets, or null (every row written before migration 0006). */
  highlights_json: string | null;
}

export async function findActiveLink(db: D1Database, token: string) {
  return db
    .prepare("SELECT token, alias, intro FROM links WHERE token = ?1 AND revoked IS NULL")
    .bind(token)
    .first<{ token: string; alias: string; intro: string }>();
}

export async function findDossier(db: D1Database, token: string): Promise<DossierRow | null> {
  return db
    .prepare(
      "SELECT token, kind, company, role, applied_month, why, fit_json, timeline_json, resume_json, cover_json, pdf_key, show_system, cover_pdf_key, highlights_json FROM dossiers WHERE token = ?1",
    )
    .bind(token)
    .first<DossierRow>();
}

// The link's revocation state decides first; a dossier row alone never serves a PDF.
/** The R2 key of an active link's resume or cover PDF, with the company and role its download is named after; null when there is none. */
export async function activePdf(db: D1Database, token: string, doc: "resume" | "cover"): Promise<{ key: string; company: string | null; role: string | null } | null> {
  const row = await db
    .prepare("SELECT d.pdf_key, d.cover_pdf_key, d.company, d.role FROM dossiers d JOIN links l ON l.token = d.token WHERE d.token = ?1 AND l.revoked IS NULL")
    .bind(token)
    .first<{ pdf_key: string; cover_pdf_key: string | null; company: string | null; role: string | null }>();
  const key = doc === "cover" ? row?.cover_pdf_key : row?.pdf_key;
  return row && key ? { key, company: row.company, role: row.role } : null;
}

export async function recordOpen(
  db: D1Database,
  open: {
    token: string;
    ua: string | null;
    asn: number | null;
    country: string | null;
    cls: OpenClass;
    event?: OpenEvent;
    ip?: string | null;
  },
  now: Date = new Date(),
): Promise<void> {
  const ip = open.ip?.trim().slice(0, MAX_IP) || null;
  const net = networkKey(ip);
  await db
    .prepare(
      `INSERT INTO opens (token, ts, ua, asn, country, class, event, ip, net, owner)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, EXISTS (SELECT 1 FROM owner_nets WHERE net = ?9))`,
    )
    .bind(open.token, now.toISOString(), open.ua?.slice(0, MAX_UA) ?? null, open.asn, open.country, open.cls, open.event ?? "open", ip, net)
    .run();
  await pruneIps(db, now);
}

// Clears raw IPs older than the retention window. The owner flag outlives them.
async function pruneIps(db: D1Database, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - IP_RETENTION_DAYS * MS_PER_DAY).toISOString();
  await db.prepare("UPDATE opens SET ip = NULL, net = NULL WHERE ts < ?1 AND (ip IS NOT NULL OR net IS NOT NULL)").bind(cutoff).run();
}

export interface OwnerNet {
  net: string;
  label: string | null;
  added: string;
}

// Marks a network as the owner's and flags the visits from it that still carry the network.
export async function markOwnerNet(db: D1Database, net: string, label: string | null, now: Date = new Date()): Promise<void> {
  if (!isNetworkKey(net)) throw new Error("not a network key");
  const cleanLabel = label?.trim().slice(0, MAX_LABEL) || null;
  await db
    .prepare("INSERT INTO owner_nets (net, label, added) VALUES (?1, ?2, ?3) ON CONFLICT(net) DO UPDATE SET label = excluded.label")
    .bind(net, cleanLabel, now.toISOString())
    .run();
  await db.prepare("UPDATE opens SET owner = 1 WHERE net = ?1").bind(net).run();
}

// Unmarks a network; visits that still carry it count again. Visits whose IP was already cleared keep their flag.
export async function unmarkOwnerNet(db: D1Database, net: string): Promise<void> {
  await db.prepare("DELETE FROM owner_nets WHERE net = ?1").bind(net).run();
  await db.prepare("UPDATE opens SET owner = 0 WHERE net = ?1").bind(net).run();
}

export async function ownerNets(db: D1Database): Promise<OwnerNet[]> {
  const { results } = await db.prepare("SELECT net, label, added FROM owner_nets ORDER BY added DESC").all<OwnerNet>();
  return results;
}

export interface RecentOpen {
  ts: string;
  alias: string;
  event: string;
  class: string;
  ip: string | null;
  country: string | null;
  owner: number;
}

// Newest visits first, for the owner's /mc view only.
export async function recentOpens(db: D1Database, limit: number): Promise<RecentOpen[]> {
  const { results } = await db
    .prepare(
      `SELECT o.ts, l.alias, o.event, o.class, o.ip, o.country, o.owner
         FROM opens o JOIN links l ON l.token = o.token
        ORDER BY o.ts DESC, o.id DESC LIMIT ?1`,
    )
    .bind(limit)
    .all<RecentOpen>();
  return results;
}

// Page opens and PDF downloads are counted apart: a download must never inflate the open count. The owner's own visits are left out.
export async function linkStats(db: D1Database): Promise<LinkStat[]> {
  const { results } = await db
    .prepare(
      `SELECT l.token, l.alias, l.revoked, d.kind,
              SUM(o.class = 'human' AND o.event = 'open' AND o.owner = 0) AS human,
              SUM(o.class = 'scanner' AND o.event = 'open' AND o.owner = 0) AS scanner,
              SUM(o.class = 'unfurl' AND o.event = 'open' AND o.owner = 0) AS unfurl,
              SUM(o.class = 'human' AND o.event = 'pdf' AND o.owner = 0) AS pdf,
              MIN(CASE WHEN o.event = 'open' AND o.owner = 0 THEN o.ts END) AS first_open,
              MAX(CASE WHEN o.class = 'human' AND o.event = 'open' AND o.owner = 0 THEN o.ts END) AS last_human
         FROM links l
         LEFT JOIN dossiers d ON d.token = l.token
         LEFT JOIN opens o ON o.token = l.token
        GROUP BY l.token ORDER BY last_human DESC NULLS LAST, l.alias`,
    )
    .all<RawLinkStat>();
  return results.map((r) => ({ ...r, kind: r.kind ?? null, human: r.human ?? 0, scanner: r.scanner ?? 0, unfurl: r.unfurl ?? 0, pdf: r.pdf ?? 0 }));
}

// Human page opens per UTC day since sinceDay (YYYY-MM-DD). PDF downloads and scanner/unfurl hits are left out.
export async function humanOpensPerDay(db: D1Database, sinceDay: string): Promise<{ day: string; n: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT substr(ts, 1, 10) AS day, COUNT(*) AS n
         FROM opens
        WHERE class = 'human' AND event = 'open' AND owner = 0 AND ts >= ?1
        GROUP BY day ORDER BY day`,
    )
    .bind(sinceDay)
    .all<{ day: string; n: number }>();
  return results;
}
