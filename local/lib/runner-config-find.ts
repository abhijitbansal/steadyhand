/** The find-jobs run's fixed lists: its modes' scratch files, read, write and shell rules, extra denies and the web exception. Like runner.ts and runner-config.ts it needs code-owner review. */
import { caseVariants, commandReadRelative, DRAFT_TOOL, type FindMode, GMAIL_ALLOWED_TOOLS, HEADLESS_FIND_MODES, readFileTool, type RunOptions, scratchEditRule, slotNames } from "./runner-config-base";

// ---- find-jobs ---------------------------------------------------------------------------------------------------------------

/**
 * Find jobs. Its files are fixed names under the run's own folder `tracker/candidates/<run>/`, never a folder: the model writes
 * numbered posting files (or mail bodies, or one link file) and `jf` reads them, so a URL or a posting never rides argv. The run
 * folder's `request.json` (mode, text, job, target run) is `jf`'s and the manager's: `jf` trusts it, so it is never writable, and
 * `candidates.json` is `jf`'s too. The numbers repeat jobfinder/candidates_schema.py (a drift test compares).
 */
export const FIND_POSTING_SLOTS = 25;
export const FIND_MAIL_SLOTS = 10;
/** A run id, `<date>-find-<8 hex>`: the same text as RUN_ID in jobfinder/candidates_schema.py, and also a valid JOB_REF, so the runner and the hook take it as the run's "job". */
export const FIND_RUN_ID = /^\d{4}-\d{2}-\d{2}-find-[0-9a-f]{8}$/;
/** The statuses a job may be in for a link run (`LINK_JOB_STATUSES` in candidates_schema.py): a later job has its application link already. */
export const FIND_LINK_STATUSES: readonly string[] = ["found", "scored", "skip", "pursue", "tailored"];
/** The three modes with the web (the web search, the one-job link lookup and the batch link lookup). Everything else keeps WebFetch and WebSearch denied. */
export const FIND_WEB_MODES: readonly FindMode[] = ["free", "link", "links"];
export const FIND_WEB_TOOLS: readonly string[] = ["WebFetch", "WebSearch"];
/** Only alerts reads mail: the three read tools of the Gmail connector, never `create_draft`. */
export const FIND_GMAIL_TOOLS: readonly string[] = GMAIL_ALLOWED_TOOLS.filter((tool) => tool !== DRAFT_TOOL);

const FIND_LINK_FILE = "link.txt";
/** A links run's one output file: a list of {id, url} that `jf candidates suggest-links` stores on the rows of its target run. */
const FIND_LINKS_FILE = "links.json";
const FIND_POSTING_FILES: readonly string[] = Array.from({ length: FIND_POSTING_SLOTS }, (_, i) => `posting-${i + 1}.json`);
const FIND_MAIL_FILES: readonly string[] = slotNames("mail", FIND_MAIL_SLOTS);
const findFolder = (run: string): string => `tracker/candidates/${run}`;

type HeadlessFindMode = (typeof HEADLESS_FIND_MODES)[number];
export const isHeadlessFindMode = (mode: unknown): mode is HeadlessFindMode => HEADLESS_FIND_MODES.some((m) => m === mode);
export const findHasWeb = (mode: FindMode | undefined): boolean => mode !== undefined && FIND_WEB_MODES.includes(mode);

/** The files the model writes in one mode (and reads back: a Write over an existing file needs a prior Read), by exact name. A boards run writes none: `jf fetch-ats` does. */
const FIND_SCRATCH_BY_MODE: Readonly<Record<HeadlessFindMode, readonly string[]>> = {
  alerts: [...FIND_POSTING_FILES, ...FIND_MAIL_FILES],
  boards: [],
  free: FIND_POSTING_FILES,
  score: FIND_POSTING_FILES,
  link: [FIND_LINK_FILE],
  links: [FIND_LINKS_FILE],
};

/** Every file a find run's folder may hold from the model, repository-relative (the manager's cleanup names them; `request.json` and `candidates.json` are not among them). */
export const FIND_SCRATCH_FILES = (run: string): string[] =>
  [...FIND_POSTING_FILES, ...FIND_MAIL_FILES, FIND_LINK_FILE, FIND_LINKS_FILE].map((name) => `${findFolder(run)}/${name}`);

const findScratchFor = (run: string, mode: FindMode | undefined): string[] =>
  (isHeadlessFindMode(mode) ? FIND_SCRATCH_BY_MODE[mode] : []).map((name) => `${findFolder(run)}/${name}`);

/** The comp-free copy of the search criteria (`jf criteria render`): the only criteria file a find run reads. */
export const FIND_CRITERIA_FILE = "profile/search-criteria.public.md";
/** Modes that judge a posting against the criteria. Boards and link read no criteria. */
const FIND_JUDGING_MODES: readonly FindMode[] = ["alerts", "free", "score"];
export const findNeedsCriteria = (mode: FindMode | undefined): boolean => mode !== undefined && FIND_JUDGING_MODES.includes(mode);

/**
 * What a find run reads: its command, its own request, the public criteria where it judges (never the private criteria, the fact
 * sheet, the bank or `jobfinder/comp.py`), its own scratch files, and in score mode the TARGET run's `candidates.json` (a score run
 * has none of its own). No other run's files, no ignore list, and no `candidates.json` in any other mode.
 */
const findReadTools = (run: string, repo: string, options: RunOptions): string[] =>
  [
    commandReadRelative("jf-find-jobs-headless"),
    ...(findNeedsCriteria(options.mode) ? [FIND_CRITERIA_FILE] : []),
    `${findFolder(run)}/request.json`,
    ...(options.mode === "score" && options.target ? [`${findFolder(options.target)}/candidates.json`] : []),
    ...findScratchFor(run, options.mode),
  ].map((relative) => readFileTool(repo, relative));

/** The model's own output files only, by exact name, as `Edit(//...)` rules (see `scratchEditRule`). The run is offered Write, not Edit: a file is rewritten whole. */
const findWriteTools = (run: string, repo: string, mode: FindMode | undefined): string[] =>
  findScratchFor(run, mode).map((relative) => scratchEditRule(repo, relative));

/** One exact rule per command shape of `.claude/commands/jf-find-jobs-headless.md`; the hook (scripts/hooks/runner_bash_guard.py) repeats them and refuses shell metacharacters. */
const findShellTools = (run: string, mode: FindMode | undefined): string[] => {
  const posting = (n: number): string => `${findFolder(run)}/${FIND_POSTING_FILES[n]}`;
  const each = (count: number, build: (n: number) => string): string[] => Array.from({ length: count }, (_, n) => `Bash(${build(n)})`);
  switch (mode) {
    case "boards":
      return [`Bash(uv run jf fetch-ats --candidates ${run})`];
    case "alerts":
      return [
        "Bash(uv run jf gmail-query alerts)",
        ...each(FIND_POSTING_SLOTS, (n) => `uv run jf candidates add --run ${run} --json ${posting(n)}`),
        ...each(FIND_MAIL_SLOTS, (n) => `uv run jf linkedin-ids ${findFolder(run)}/${FIND_MAIL_FILES[n]}`),
      ];
    case "free":
      return each(FIND_POSTING_SLOTS, (n) => `uv run jf candidates add --run ${run} --json ${posting(n)}`);
    case "score":
      return each(FIND_POSTING_SLOTS, (n) => `uv run jf candidates score --run ${run} --json ${posting(n)}`);
    case "link":
      return [`Bash(uv run jf candidates suggest-link --run ${run})`];
    case "links":
      return [`Bash(uv run jf candidates suggest-links --run ${run})`];
    default:
      return [];
  }
};

export const findAllowedTools = (run: string, repo: string, options: RunOptions): string[] => [
  ...findReadTools(run, repo, options),
  ...findWriteTools(run, repo, options.mode),
  ...findShellTools(run, options.mode),
  ...(options.mode === "alerts" ? FIND_GMAIL_TOOLS : []),
  ...(findHasWeb(options.mode) ? FIND_WEB_TOOLS : []),
];

/**
 * The find-only denies: the candidate commands a run must not have, the ignore list, and everything that changes a job. Belt over an
 * allow list of exact rules. No bare `Edit` here: the CLI applies it to every tool that edits a file, so it would also deny the
 * `Write` of the run's own scratch files (a deny beats an allow). The protected files are denied by path, under FIND_PROTECTED_WRITES.
 */
export const FIND_EXTRA_DENIES: readonly string[] = [
  "Bash(uv run jf candidates list*)", "Bash(uv run jf candidates accept*)", "Bash(uv run jf candidates ignore*)",
  "Bash(uv run jf candidates new-run*)", "Bash(uv run jf candidates finish*)", "Bash(uv run jf ignore*)",
  "Bash(uv run jf upsert*)", "Bash(uv run jf update*)", "Bash(uv run jf tailor*)",
];

/** Tracker files a find run never writes or edits, whatever its allow rules say (a deny beats an allow). */
export const FIND_PROTECTED_WRITES: readonly string[] = [
  "tracker/jobs/**", "tracker/contacts/**", "tracker/INDEX.md", "tracker/state.json", "tracker/ignored.yaml",
  "tracker/candidates/**/request.json", "tracker/candidates/**/candidates.json",
];

/**
 * Files a find run never reads, as Read denies under their case variants. The allow list names exact files, so this is defence in
 * depth. They are NOT added to SENSITIVE_FILE_NAMES: that list also becomes `Bash(*<stem>*)`, and `Bash(*score*)` would deny
 * `jf candidates score`. A run reads no `candidates.json` unless it is a score run (which reads its target's).
 */
const FIND_UNREADABLE_NAMES: readonly string[] = ["fact-sheet.md", "search-criteria.md", "comp.py", "ignored.yaml"];

/** Folders a find run never reads (Read denies under their case variants): `jf-score` holds the pay floors in its SKILL.md, the file the old `score.md` deny protected. */
const FIND_UNREADABLE_DIRS: readonly string[] = ["jf-score"];

export const findReadDenies = (mode: FindMode | undefined): string[] => [
  ...[...FIND_UNREADABLE_NAMES, ...(mode === "score" ? [] : ["candidates.json"])].flatMap((name) => caseVariants(name).map((variant) => `Read(**/${variant})`)),
  ...FIND_UNREADABLE_DIRS.flatMap((dir) => caseVariants(dir).map((variant) => `Read(**/${variant}/**)`)),
];

/** The Gmail tools a find run's mode does not get, denied on top of GMAIL_OTHER_TOOLS: all four, or `create_draft` alone in alerts mode (the three read tools are allowed there). */
export const findGmailDenies = (mode: FindMode | undefined): string[] => (mode === "alerts" ? [DRAFT_TOOL] : [...GMAIL_ALLOWED_TOOLS]);

/** Alerts runs `jf linkedin-ids`, which the broad `jf link*` deny would swallow: the broad rule is dropped for alerts and the real `jf link` subcommands are denied instead. */
export const FIND_LINK_DENY = "Bash(uv run jf link*)";
export const FIND_LINK_EXACT_DENIES: readonly string[] = ["Bash(uv run jf link)", "Bash(uv run jf link *)"];

/** The fixed denies a find run drops in its web modes, the same way: it is a per-kind exception, and ALWAYS_DENIED keeps them for every other kind. */
export const WEB_UNDENIED: ReadonlySet<string> = new Set(FIND_WEB_TOOLS);
