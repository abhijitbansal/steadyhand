import { JOB_REF, pageValidateLine, validateProblemCount, validateProblems } from "./actions";
import { authorize } from "./auth";
import { getData } from "./data";
import { jsonResponse } from "./http";
import { runJf } from "./jf";
import { getRunStatus, runnerLoad } from "./runner";
import type { LocalConfig } from "./config";

const WARNING = /^warning: /;
const POSTING_WORDS = new Set(["gone", "reachable", "unknown", "not-checked"]);
const FILTER_WORDS = new Set(["fits", "outside-filters"]);
/** jf revalidate stops itself at 40 seconds; the wait is a little longer, so its answer arrives. */
const RECHECK_TIMEOUT_MS = 55_000;
const LIVE_SCRATCH = /leftover (?:find-jobs|Check email) scratch file/;
export interface RecheckRow { id: string; company: string; title: string; posting: string; filters: string }

/** The rows of `jf revalidate --json`, keeping only the words it may print and joining the names the page already has. */
export function recheckRows(stdout: string, names: ReadonlyMap<string, { company: string; title: string }>): RecheckRow[] {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((row: { id?: unknown; posting?: unknown; filters?: unknown }) => {
    const name = typeof row?.id === "string" ? names.get(row.id) : undefined;
    if (!name || typeof row.posting !== "string" || typeof row.filters !== "string" || !POSTING_WORDS.has(row.posting) || !FILTER_WORDS.has(row.filters)) return [];
    return [{ id: row.id as string, ...name, posting: row.posting, filters: row.filters }];
  });
}

/** While a run is going, its own scratch files are in use, and "delete it" would be wrong. */
export const withoutLiveScratch = (stdout: string, runActive: boolean): string =>
  runActive ? stdout.split("\n").filter((line) => !LIVE_SCRATCH.test(line)).join("\n") : stdout;

async function recheck(job: string | undefined): Promise<RecheckRow[] | null> {
  try {
    const done = await runJf(["revalidate", "--json", ...(job ? ["--job", job] : [])], { timeoutMs: RECHECK_TIMEOUT_MS });
    if (done.code === 2) return null;
    const names = new Map((await getData()).jobs.map((row) => [row.id, { company: row.company, title: row.title }]));
    return recheckRows(done.stdout, names);
  } catch {
    return null;
  }
}

async function check(job: string | undefined): Promise<Record<string, unknown>> {
  const [validate, rows] = await Promise.all([runJf(["validate"]).catch(() => null), recheck(job)]);
  const base = {
    checked: rows?.length ?? 0,
    gone: (rows ?? []).filter((row) => row.posting === "gone"),
    outside_filters: (rows ?? []).filter((row) => row.filters === "outside-filters"),
    not_checked: (rows ?? []).filter((row) => row.posting === "not-checked").length,
    unknown: (rows ?? []).filter((row) => row.posting === "unknown").length,
    recheck_failed: rows === null,
  };
  if (validate === null || validate.code === 2) return { ok: true, validated: false, valid: false, problems: [], problem_count: 0, warnings: [], ...base };
  const runActive = runnerLoad().runActive || getRunStatus().state === "running";
  const stdout = withoutLiveScratch(validate.stdout, runActive);
  const count = validateProblemCount(stdout);
  return {
    ok: true,
    validated: true,
    valid: count === 0,
    problems: validateProblems(stdout, 20),
    problem_count: count,
    warnings: stdout.split("\n").filter((line) => WARNING.test(line)).map((line) => pageValidateLine(line.replace(WARNING, ""))),
    run_active: runActive,
    ...base,
  };
}

/** One sweep at a time: a second tab or press shares the one already going. */
const inFlight = new Map<string, Promise<Record<string, unknown>>>();

/**
 * POST /api/validate {job?}: run `jf validate` and `jf revalidate` for the manager's own page. Free and read-only: no model and no write.
 * The job names come from the page's own data; `jf` prints ids and fixed words, and a validate line a page may not show whole is cut to
 * where to look. Not on the hosted site.
 */
export async function handleValidate(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const body: unknown = await req.json().catch(() => null);
  const named = typeof body === "object" && body !== null ? (body as { job?: unknown }).job : undefined;
  if (named !== undefined && (typeof named !== "string" || !JOB_REF.test(named))) return jsonResponse({ ok: false, error: "job is not a valid job reference" }, 400);
  const job = named as string | undefined;
  const key = job ?? "*";
  const going = inFlight.get(key) ?? check(job).finally(() => inFlight.delete(key));
  inFlight.set(key, going);
  try {
    return jsonResponse(await going);
  } catch {
    return jsonResponse({ ok: false, error: "The check did not run." }, 500);
  }
}
