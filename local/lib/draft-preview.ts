import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { CompanyDossier } from "@/lib/types";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { DRAFT_OPEN_STATUSES, type DraftDoc } from "./draft-links";
import { maskOutput, runJf } from "./jf";
import { SECURITY_HEADERS } from "./security-headers";

const DOCS: ReadonlySet<string> = new Set<DraftDoc>(["resume", "cover"]);
const RENDER_TIMEOUT_MS = 120_000; // above jf's own 90 second limit on Chrome, so jf ends Chrome itself and nothing is left running
const MAX_WAITING = 4;
const NOT_FOUND = "not found";

export type CaseView = Omit<CompanyDossier, "kind"> & { intro: string };
export type CaseViewResult = { ok: true; view: CaseView } | { ok: false; error: string };

const plain = (body: string, status: number) =>
  new Response(body, { status, headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

// One browser at a time: two clicks queue instead of starting two headless Chromes.
let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;
const swept = new Set<string>();

/** A crash can leave a render behind. Only the first render of this server looks, when none of its own can be in the folder. */
async function sweepOnce(dir: string): Promise<void> {
  if (swept.has(dir)) return;
  swept.add(dir);
  for (const name of await readdir(dir)) await rm(path.join(dir, name), { force: true }).catch(() => undefined);
}

function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

/**
 * GET /api/draft-pdf?job=&doc=resume|cover: a draft rendered now, for review before Approve. UI session only. The PDF is written in
 * the manager's own folder, outside the repository, and removed as soon as it is read.
 */
export async function handleDraftPdf(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const job = params.get("job");
  const doc = params.get("doc");
  if (job === null || doc === null || !DOCS.has(doc)) return plain(NOT_FOUND, 404);
  let entry;
  try {
    entry = (await getData()).jobs.find((j) => j.id === job);
  } catch {
    return plain(NOT_FOUND, 404);
  }
  if (!entry || !DRAFT_OPEN_STATUSES.has(entry.status)) return plain(NOT_FOUND, 404);
  const dir = path.join(path.dirname(cfg.pairTokenFile), "previews");
  const out = path.join(dir, `${randomUUID()}.pdf`);
  if (waiting >= MAX_WAITING) return plain("Too many previews are waiting. Try again in a moment.", 429);
  waiting += 1;
  return oneAtATime(async () => {
    try {
      if (req.signal.aborted) return plain("Closed.", 499);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await sweepOnce(dir);
      const result = await runJf(["draft-preview", job, "--doc", doc, "--out", out], { timeoutMs: RENDER_TIMEOUT_MS });
      if (result.code !== 0) return plain(`Could not render this draft: ${maskOutput(result.stderr)}`, 422);
      return new Response(new Uint8Array(await readFile(out)), {
        headers: { ...SECURITY_HEADERS, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="Draft-${doc}.pdf"`, "Cache-Control": "no-store" },
      });
    } catch {
      return plain("Could not render this draft.", 422);
    } finally {
      waiting -= 1;
      await rm(out, { force: true }).catch(() => undefined);
    }
  });
}

/** What the case page will show for this job's draft, or why it cannot be built (the checks Approve and a link would make). */
export async function loadCaseView(job: string): Promise<CaseViewResult> {
  try {
    const result = await runJf(["draft-preview", job, "--doc", "case"]);
    if (result.code !== 0) return { ok: false, error: maskOutput(result.stderr) };
    return { ok: true, view: JSON.parse(result.stdout) as CaseView };
  } catch {
    return { ok: false, error: "The preview could not be built." };
  }
}
