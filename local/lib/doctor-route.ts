import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { runFreeChecks, type DoctorCheck, type DoctorDeps } from "./doctor";
import { jsonResponse } from "./http";
import { runLogDir } from "./runner";
import { DOCTOR_LAST_FILE, hasExactlyKeys, isStrictTime, readDoctorRecord, type DoctorBilled } from "./runner-doctor";
import { sharedState } from "./shared-state";

// The writer (runner-doctor.ts, called by the runner when a Doctor run ends) owns the file's name and shape; this module reads it back.
export { DOCTOR_LAST_FILE };
export type { DoctorBilled };

/**
 * GET /api/doctor[?refresh=1]: the free checks (doctor.ts) and, apart from them, the result of the last billed Doctor run. UI auth.
 * The checks are kept for 60 seconds so a page that polls, or two tabs, share one run of them; `refresh=1` ("Check again") runs them now.
 */

export const DOCTOR_CACHE_MS = 60_000;
const UNAVAILABLE = 502;
const FAILED_MESSAGE = "the Doctor could not run its checks";

type RunChecks = (cfg: LocalConfig) => Promise<DoctorCheck[]>;
interface Cache {
  at: number;
  checks: DoctorCheck[] | null;
  inflight: Promise<DoctorCheck[]> | null;
}

const cache = (): Cache => sharedState<Cache>("doctor-cache", () => ({ at: 0, checks: null, inflight: null }));

/** Tests start from an empty cache. */
export function resetDoctorCache(): void {
  Object.assign(cache(), { at: 0, checks: null, inflight: null });
}

/**
 * The last billed result, or null when there is none or the file is not exactly that shape: the three keys `at` (a strict ISO time), `claude: true`
 * and `gmail` ("ok" or "unavailable"), no more and no fewer. The file is opened without following a link and only as a plain file
 * (`readDoctorRecord`), so a planted link cannot make the page show another file's words.
 */
export function readBilled(cfg: LocalConfig): DoctorBilled | null {
  const raw = readDoctorRecord(runLogDir(cfg), DOCTOR_LAST_FILE);
  if (raw === null || !hasExactlyKeys(raw, ["at", "claude", "gmail"])) return null;
  const { at, claude, gmail } = raw;
  if (!isStrictTime(at) || claude !== true) return null;
  return gmail === "ok" || gmail === "unavailable" ? { at, claude: true, gmail } : null;
}

async function load(cfg: LocalConfig, run: RunChecks, now: () => number, refresh: boolean): Promise<DoctorCheck[]> {
  const kept = cache();
  const fresh = kept.checks !== null && now() - kept.at >= 0 && now() - kept.at < DOCTOR_CACHE_MS;
  if (!refresh && fresh) return kept.checks as DoctorCheck[];
  if (kept.inflight !== null) return kept.inflight;
  const work = run(cfg).then((checks) => {
    kept.checks = checks;
    kept.at = now();
    return checks;
  });
  kept.inflight = work;
  try {
    return await work;
  } finally {
    if (kept.inflight === work) kept.inflight = null;
  }
}

/** The checks and the last billed result, with no auth: for the Doctor page, which is itself behind the UI gate. Throws when the checks cannot run. */
export async function doctorData(cfg: LocalConfig, refresh = false): Promise<{ checks: DoctorCheck[]; billed: DoctorBilled | null }> {
  const checks = await load(cfg, (c) => runFreeChecks(c, { force: refresh }), Date.now, refresh);
  return { checks, billed: readBilled(cfg) };
}

/** Tests inject `run` (replaces the checks) or `deps` (the checks run for real, with these tools, clock and environment) and the route's clock. */
export async function handleDoctor(req: Request, cfg: LocalConfig, hooks: { run?: RunChecks; deps?: Partial<DoctorDeps>; now?: () => number } = {}): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const refresh = new URL(req.url).searchParams.get("refresh") === "1";
  try {
    const run = hooks.run ?? ((c: LocalConfig) => runFreeChecks(c, { ...hooks.deps, force: refresh }));
    const checks = await load(cfg, run, hooks.now ?? Date.now, refresh);
    return jsonResponse({ ok: true, checks, billed: readBilled(cfg) });
  } catch {
    return jsonResponse({ ok: false, error: FAILED_MESSAGE }, UNAVAILABLE); // anything thrown may carry a path: fixed words only
  }
}
