import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { resolveMaterial } from "./files";
import { SECURITY_HEADERS } from "./security-headers";

const NOT_FOUND = "not found";
const TEXT = "text/plain; charset=utf-8";
// Job HTML is deliberately text/plain: it must never execute on the local origin.
const TYPES: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".md": TEXT, ".txt": TEXT, ".html": TEXT, ".htm": TEXT, ".yaml": TEXT, ".yml": TEXT, ".json": TEXT,
};

export const contentTypeFor = (name: string): string => TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream";

/** RFC 5987 ext-value: percent-encode everything outside attr-char (encodeURIComponent leaves ' ( ) * ! alone). */
export const encodeFilename = (name: string): string =>
  encodeURIComponent(name).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

const notFound = () => new Response(NOT_FOUND, { status: 404, headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store" } });

/** The largest file the panel's Open and the plain extension file route read (a draft is a few KB; a PDF a few hundred). */
export const MAX_VIEW_BYTES = 2 * 1024 * 1024;
export const TOO_LARGE_TO_OPEN = "That file is too large to open here.";

/**
 * One listed material of one job as a response, or the bare 404. Shared by the UI and the extension routes. With `maxBytes`
 * a larger file is a 413 with a plain message instead of being read into memory.
 */
export async function serveMaterial(cfg: LocalConfig, job: string | null, name: string | null, maxBytes?: number): Promise<Response> {
  if (job === null || name === null) return notFound();
  try {
    const entry = (await getData()).jobs.find((j) => j.id === job);
    if (!entry) return notFound();
    const file = await resolveMaterial(cfg.root, job, name, entry.materials);
    if (file === null) return notFound();
    if (maxBytes !== undefined && (await stat(file)).size > maxBytes) {
      return Response.json({ error: TOO_LARGE_TO_OPEN, code: "too-large" }, { status: 413, headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store" } });
    }
    return new Response(new Uint8Array(await readFile(file)), {
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": contentTypeFor(name),
        "Content-Disposition": `inline; filename*=UTF-8''${encodeFilename(name)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return notFound();
  }
}

/** GET /api/file?job=&name=: only a name in that job's `materials` list, resolved inside the job folder. */
export async function handleFile(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  return serveMaterial(cfg, params.get("job"), params.get("name"));
}
