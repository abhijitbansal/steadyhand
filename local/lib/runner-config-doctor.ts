/** The doctor run's fixed values: its run id shape, its one Gmail query and its extra denies. Like runner.ts and runner-config.ts it needs code-owner review. */
import { GMAIL_ALLOWED_TOOLS, SEARCH_TOOL } from "./runner-config-base";

// ---- doctor ------------------------------------------------------------------------------------------------------------------

/**
 * Doctor. The daily billed check that Claude answers and the Gmail connector is connected: one `search_threads` and one line back. It has `Read` of its
 * own command file and that one Gmail tool, nothing else: no Write, Edit or Bash, no `get_thread` or `get_message` (it never opens a message), no
 * `create_draft`. The run id (`<date>-doctor-<8 hex>`, also a valid JOB_REF) stands where a job id stands for the other kinds. These three repeat
 * scripts/hooks/runner_bash_guard.py, which does not take the manager's word for the query (a drift test in runner-doctor.test.ts compares them).
 */
export const DOCTOR_RUN_ID = /^\d{4}-\d{2}-\d{2}-doctor-[0-9a-f]{8}$/;
export const DOCTOR_QUERY = "newer_than:1d";
export const DOCTOR_PAGE_SIZE = 1;

/** Tools a doctor run never has, denied on top of the fixed list (it is not offered them either: `--tools` is `Read`). Belt over an allow list of two rules. */
export const DOCTOR_EXTRA_DENIES: readonly string[] = ["Bash", "Write", "Edit"];
/** The Gmail tools a doctor run does not get: all of the connector's allowed four but the search. */
export const DOCTOR_GMAIL_DENIES: readonly string[] = GMAIL_ALLOWED_TOOLS.filter((tool) => tool !== SEARCH_TOOL);
