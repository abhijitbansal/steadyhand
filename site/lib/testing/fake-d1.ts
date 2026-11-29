import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = ["0001_init.sql", "0002_dossiers.sql", "0003_show_system.sql", "0004_visit_ip.sql", "0005_cover_pdf.sql", "0006_highlights.sql"].map((name) =>
  readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8"),
);

// Minimal fake of the D1 slice db.ts uses, backed by in-memory node:sqlite.
export function fakeD1(sqlite: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const stmt = sqlite.prepare(sql);
      const make = (args: unknown[]) => ({
        bind: (...next: unknown[]) => make(next),
        first: async () => (stmt.get(...(args as never[])) as unknown) ?? null,
        run: async () => {
          stmt.run(...(args as never[]));
          return { success: true };
        },
        all: async () => ({ results: stmt.all(...(args as never[])) }),
      });
      return make([]);
    },
  } as unknown as D1Database;
}

// A fresh in-memory database with every migration applied, in order (node:sqlite enforces foreign keys, as D1 does).
export function freshDb(): { sqlite: DatabaseSync; db: D1Database } {
  const sqlite = new DatabaseSync(":memory:");
  for (const sql of MIGRATIONS) sqlite.exec(sql);
  return { sqlite, db: fakeD1(sqlite) };
}
