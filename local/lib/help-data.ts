import type { DoctorCheck } from "./doctor";
import { runJf, type JfRunner } from "./jf";

/** One row of `jf skills list --json`, with only the fields the Help page shows. Repository text from skill frontmatter, not owner data. */
export interface HelpCommand {
  name: string;
  agents: string;
  summary: string;
  group: string;
  typedOnly: boolean;
}

export interface HelpGroup {
  id: string;
  title: string;
  how: string;
  /** Names you type carry a slash; the rest are loaded or run for you. */
  slash: boolean;
  commands: HelpCommand[];
}

const GROUPS: readonly Omit<HelpGroup, "commands">[] = [
  { id: "start", title: "Start here", how: "Type these in Claude Code. An agent can start one for you unless its row says otherwise.", slash: true },
  { id: "daily", title: "Daily work", how: "Type these in Claude Code. An agent can start one for you unless its row says otherwise, and many have a button in this manager too.", slash: true },
  { id: "support", title: "Application support", how: "`/jf-apply` loads these while it fills a form. You do not run them by hand.", slash: false },
  { id: "headless", title: "Run by this manager", how: "These run behind buttons, never by hand: Generate, Check email, Find jobs and Check Gmail and Claude.", slash: false },
  { id: "other", title: "Other", how: "Not sorted into a group yet.", slash: true },
];

const SKILL_NAME = /^jf-[a-z0-9-]{1,60}$/;
const GENERAL_LINK = "links:general"; // a note that the general link is not in the owner data: never something to fix
const LINKS_SUMMARY = "links";
const LINK_ROW = "links:";
const JF_TIMEOUT_MS = 20_000;
const SEVERITY: readonly DoctorCheck["status"][] = ["failing", "warning", "not-checked"];

export interface MissingSummary {
  problems: DoctorCheck[];
  okCount: number;
  total: number;
}

/** The rows that need something, worst first and otherwise in the Doctor's order, and how many checks are fine. All the links count as one check. */
export function problemsFirst(checks: readonly DoctorCheck[]): MissingSummary {
  const failing = checks.filter((check) => check.id !== GENERAL_LINK && check.status !== "ok");
  const byJob = failing.some((check) => check.id.startsWith(LINK_ROW));
  const shown = failing.filter((check) => !(byJob && check.id === LINKS_SUMMARY)); // the job rows say it, and say which
  const top = checks.filter((check) => !check.id.startsWith(LINK_ROW));
  return {
    problems: SEVERITY.flatMap((status) => shown.filter((check) => check.status === status)),
    okCount: top.filter((check) => check.status === "ok").length,
    total: top.length,
  };
}

/** The list, or null when any row is not what `jf skills list --json` writes. */
export function parseCommands(stdout: string): HelpCommand[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const commands: HelpCommand[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    const { name, agents, sentence: summary, group, typed_only: typedOnly } = item ?? {};
    if (typeof name !== "string" || !SKILL_NAME.test(name) || typeof agents !== "string" || typeof summary !== "string" || typeof group !== "string" || typeof typedOnly !== "boolean") return null;
    commands.push({ name, agents, summary, group, typedOnly });
  }
  return commands;
}

/** `jf skills list` words this for the README, where "its compatibility line" points at the skill's frontmatter. */
export function agentsText(agents: string): string {
  if (agents === "any agent with the tools in its compatibility line") return "Any agent with the tools it needs";
  return agents === "any agent" ? "Any agent" : agents;
}

export async function helpCommands(run: JfRunner = runJf): Promise<HelpCommand[] | null> {
  try {
    const result = await run(["skills", "list", "--json"], { timeoutMs: JF_TIMEOUT_MS });
    return result.code === 0 ? parseCommands(result.stdout) : null;
  } catch {
    return null;
  }
}

/** The page's groups in order, without empty ones. A group this page does not know shows under Other. */
export function groupCommands(commands: readonly HelpCommand[]): HelpGroup[] {
  const known = new Set(GROUPS.map((group) => group.id));
  return GROUPS.map((group) => ({ ...group, commands: commands.filter((command) => (known.has(command.group) ? command.group : "other") === group.id) })).filter((group) => group.commands.length > 0);
}

/** One row of `jf onboard status --json`: step names, states and commands, never owner values (the salary step says only whether it is set). */
export interface OnboardStep {
  id: string;
  title: string;
  state: "done" | "todo" | "optional" | "unknown";
  detail: string;
  command: string | null;
}

const ONBOARD_STATES: readonly OnboardStep["state"][] = ["done", "todo", "optional", "unknown"];
const ONBOARD_ID = /^[a-z][a-z0-9-]{0,40}$/;
const ONBOARD_TEXT_MAX = 300;
const clipText = (text: string): string => (text.length > ONBOARD_TEXT_MAX ? `${text.slice(0, ONBOARD_TEXT_MAX - 1)}…` : text);

/** The steps, or null when the output is not what `jf onboard status --json` writes. */
export function parseOnboard(stdout: string): OnboardStep[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  const rows = (raw as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(rows)) return null;
  const steps: OnboardStep[] = [];
  for (const item of rows as Record<string, unknown>[]) {
    const { id, title, state, detail, command } = item ?? {};
    if (typeof id !== "string" || !ONBOARD_ID.test(id) || typeof title !== "string" || typeof detail !== "string") return null;
    if (typeof state !== "string" || !ONBOARD_STATES.includes(state as OnboardStep["state"])) return null;
    if (command !== null && typeof command !== "string") return null;
    steps.push({ id, title: clipText(title), state: state as OnboardStep["state"], detail: clipText(detail), command: command === null ? null : clipText(command) });
  }
  return steps;
}

export async function onboardSteps(run: JfRunner = runJf): Promise<OnboardStep[] | null> {
  try {
    const result = await run(["onboard", "status", "--json"], { timeoutMs: JF_TIMEOUT_MS });
    return result.code === 0 ? parseOnboard(result.stdout) : null;
  } catch {
    return null;
  }
}
