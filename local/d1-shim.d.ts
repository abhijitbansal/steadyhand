// site/lib/db.ts is pulled into the type graph (site/lib/dashboard.ts imports its types) and names the
// Cloudflare D1 binding. The local app never touches D1; this shim is just enough surface for it to type-check.
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
}
