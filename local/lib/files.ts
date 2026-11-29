import { lstat, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { DRAFT_COMPLETE } from "./documents-copy";

const JOB_REF = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,120}$/;
const UNSAFE_NAME = /[/\\\0]|\.\./;
/** Mirrors NOT_MATERIALS in jobfinder/localdata.py (a test compares them): the record and the raw answers are never served as a material. */
export const NOT_MATERIALS: ReadonlySet<string> = new Set(["job.md", "fields.yaml"]);
/** The six draft names must have a single link: a second name for job.md or fields.yaml would serve it under a draft's name. */
const SINGLE_LINK_NAMES: ReadonlySet<string> = new Set(DRAFT_COMPLETE);

/**
 * Absolute path of one material file of a job, or null. The name must be one of `listed` (the job's `materials` from
 * `jf local-data`, matched exactly), a plain file name that is not job.md, fields.yaml or a dotfile. The job folder and
 * the file are resolved with realpath and the file must stay inside `<root>/tracker/jobs/<job>/`. The entry itself must be
 * a regular file: any symlink is refused (a same-folder `resume.md -> job.md` would serve the record under a draft's name),
 * the resolved file's own name must be the name asked for, and the six draft names must not be hard-linked.
 */
export async function resolveMaterial(root: string, job: string, name: string, listed: readonly string[]): Promise<string | null> {
  if (!JOB_REF.test(job) || name === "" || UNSAFE_NAME.test(name) || name.startsWith(".") || NOT_MATERIALS.has(name) || !listed.includes(name)) return null;
  const jobs = path.join(root, "tracker", "jobs");
  try {
    const [jobsReal, dirReal] = await Promise.all([realpath(jobs), realpath(path.join(jobs, job))]);
    if (dirReal !== path.join(jobsReal, job)) return null; // the job folder is itself a link elsewhere
    const own = await lstat(path.join(dirReal, name));
    if (!own.isFile() || (SINGLE_LINK_NAMES.has(name) && own.nlink > 1)) return null; // a symlink is not a file here
    const fileReal = await realpath(path.join(dirReal, name));
    if (path.basename(fileReal) !== name || !fileReal.startsWith(dirReal + path.sep) || !(await stat(fileReal)).isFile()) return null;
    return fileReal; // the resolved path, so the caller opens exactly what was checked
  } catch {
    return null; // missing file or folder
  }
}
