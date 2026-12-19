/** The tailor run's fixed lists: its six draft files, its reviewer agent type, and what it may read. The archetypes and the master resume folder come from the owner's profile (`TailorProfile`). Like runner.ts and runner-config.ts it needs code-owner review. */
import { commandReadRelative, readFileTool, repoRule, type TailorProfile } from "./runner-config-base";

/**
 * The only files a tailor run may write: the six drafts, by exact name. An allow that names files fails closed on a
 * case-insensitive disk (`JOB.md`, `Resume.html` match no rule), where a folder rule minus a deny list does not.
 */
export const TAILOR_DRAFT_FILES = ["resume.html", "resume.md", "cover.md", "link-intro.txt", "case.yaml", "claims.md"] as const;
export const draftFileTools = (job: string, repo: string): string[] =>
  TAILOR_DRAFT_FILES.flatMap((name) => [`Write(${repoRule(repo, `tracker/jobs/${job}/${name}`)})`, `Edit(${repoRule(repo, `tracker/jobs/${job}/${name}`)})`]);

/**
 * The one agent type the tailor command dispatches (step 8, a fresh-context reviewer). `Agent(<type>)` is the rule syntax for a
 * subagent type; a bare `Agent` would admit every type, including ones with their own tool lists and hooks.
 */
export const REVIEWER_AGENT_TYPE = "general-purpose";

/** The archetype resumes the tailor command copies from (step 4) and the master it takes wording from: the files, not the folders. */
const tailorProfileReads = (profile: TailorProfile): string[] => [
  "profile/fact-sheet.md",
  ...profile.archetypes.flatMap((name) => [`profile/resumes/archetypes/${name}/resume.html`, `profile/resumes/archetypes/${name}/claims.md`]),
  `${profile.masterResumeDir}/resume.html`, `${profile.masterResumeDir}/resume.md`, `${profile.masterResumeDir}/claims.md`,
];

/**
 * What a tailor run may read, derived from `.claude/commands/jf-tailor-headless.md` (a test walks the command and fails when it names
 * a path that is not here): the command, the fact sheet, the archetype and master resumes, the job's `jd.md` and `job.md`, and the
 * six drafts it writes (Edit needs a prior Read, and the step 8 reviewer reads them). Every other file is refused.
 */
export const tailorReadTools = (job: string, repo: string, profile: TailorProfile): string[] =>
  [commandReadRelative("jf-tailor-headless"), ...tailorProfileReads(profile), `tracker/jobs/${job}/jd.md`, `tracker/jobs/${job}/job.md`, ...TAILOR_DRAFT_FILES.map((name) => `tracker/jobs/${job}/${name}`)]
    .map((relative) => readFileTool(repo, relative));
