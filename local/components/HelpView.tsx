import type { DoctorCheck } from "@local/lib/doctor";
import { HOW_COMMANDS_WORK, gettingStarted } from "@local/lib/help-content";
import { agentsText, groupCommands, problemsFirst, type HelpCommand, type HelpGroup, type OnboardStep } from "@local/lib/help-data";
import { STATUS_TONE, STATUS_WORD, hintText, whenText } from "./doctor-display";

export interface HelpViewProps {
  /** Null when the checks could not run, which is not the same as nothing missing. */
  checks: readonly DoctorCheck[] | null;
  billed: { at: string; gmail: "ok" | "unavailable" } | null;
  commands: readonly HelpCommand[] | null;
  /** `jf onboard status`; null when it could not run (the Doctor's checks still show). */
  onboarding: readonly OnboardStep[] | null;
  /** The case-study site is on (`site_on` from `jf local-data`); false drops the case page, link and deploy words from the guide. Absent reads as on. */
  siteOn?: boolean;
}

const ONBOARD_WORD: Record<OnboardStep["state"], string> = { done: "Done", todo: "To do", optional: "Optional", unknown: "Could not tell" };
const ONBOARD_TONE: Record<OnboardStep["state"], string> = { done: "none", todo: "due", optional: "status", unknown: "status" };

function Onboarding({ onboarding }: Pick<HelpViewProps, "onboarding">) {
  if (onboarding === null) return null;
  const open = onboarding.filter((step) => step.state === "todo" || step.state === "unknown");
  if (open.length === 0) return <p role="status" data-testid="help-onboarding">Setup is complete: every step of <code>jf onboard status</code> is done.</p>;
  return (
    <div data-testid="help-onboarding">
      <p>Setup steps left, in order. <code>/jf-start</code> runs them for you.</p>
      <div className="table-wrap">
        <table className="stack lm-doctor-table">
          <thead>
            <tr>{["Step", "Status", "Detail", "What to do"].map((name) => <th key={name} scope="col">{name}</th>)}</tr>
          </thead>
          <tbody>
            {open.map((step) => (
              <tr key={step.id} data-status={step.state}>
                <td data-label="Step">{step.title}</td>
                <td data-label="Status"><span className="chip" data-tone={ONBOARD_TONE[step.state]}>{ONBOARD_WORD[step.state]}</span></td>
                <td data-label="Detail">{step.detail}</td>
                <td data-label="What to do">{step.command === null ? null : <code>{step.command}</code>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ProblemsTable({ problems }: { problems: readonly DoctorCheck[] }) {
  return (
    <div className="table-wrap">
      <table className="stack lm-doctor-table" data-testid="help-missing-table">
        <thead>
          <tr>{["Check", "Status", "Detail", "What to do"].map((name) => <th key={name} scope="col">{name}</th>)}</tr>
        </thead>
        <tbody>
          {problems.map((row) => (
            <tr key={row.id} data-status={row.status}>
              <td data-label="Check">{row.label}</td>
              <td data-label="Status"><span className="chip" data-tone={STATUS_TONE[row.status]}>{STATUS_WORD[row.status]}</span></td>
              <td data-label="Detail">{row.detail}</td>
              <td data-label="What to do">{row.hint === null ? null : hintText(row.hint)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Missing({ checks, billed }: Pick<HelpViewProps, "checks" | "billed">) {
  if (checks === null) return <p role="alert">The checks could not run. Open the <a href="/doctor">Doctor</a> page to try again.</p>;
  const { problems, okCount, total } = problemsFirst(checks);
  return (
    <>
      {problems.length === 0
        ? <p role="status">Nothing is missing: all {total} checks are OK.</p>
        : <><p>{okCount} of {total} checks are OK. These need a look, worst first.</p><ProblemsTable problems={problems} /></>}
      <p className="muted lm-hint">
        {billed === null ? "No Claude and Gmail check has run yet." : `Claude and Gmail last checked ${whenText(billed.at)}: ${billed.gmail === "ok" ? "both answered" : "Gmail did not answer"}.`}
        {" "}These results can be up to a minute old. The <a href="/doctor">Doctor</a> page has every check, Check again and that billed check.
      </p>
    </>
  );
}

function CommandsTable({ group }: { group: HelpGroup }) {
  return (
    <div className="table-wrap">
      <table className="stack lm-doctor-table">
        <thead>
          <tr>{["Command", "What it does", "Who runs it"].map((name) => <th key={name} scope="col">{name}</th>)}</tr>
        </thead>
        <tbody>
          {group.commands.map((command) => (
            <tr key={command.name}>
              <td data-label="Command"><code>{group.slash ? `/${command.name}` : command.name}</code></td>
              <td data-label="What it does">{command.summary}</td>
              <td data-label="Who runs it">{command.typedOnly ? "You type this one; an agent cannot start it" : agentsText(command.agents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Commands({ commands }: Pick<HelpViewProps, "commands">) {
  if (commands === null) return <p role="alert">The command list could not be read. Run <code>uv run jf skills list</code> in a terminal.</p>;
  return (
    <>
      {groupCommands(commands).map((group) => (
        <div key={group.id} className="lm-help-group" data-testid={`help-group-${group.id}`}>
          <h3>{group.title}</h3>
          <p className="muted lm-hint">{hintText(group.how)}</p>
          <CommandsTable group={group} />
        </div>
      ))}
    </>
  );
}

/** What is missing, how to get going, and what every command does, in that order. Rendered on the server: it holds no state and no token. */
export function HelpView({ checks, billed, commands, onboarding, siteOn = true }: HelpViewProps) {
  return (
    <div className="lm-doctor lm-help">
      <section aria-labelledby="help-missing-title" data-testid="help-missing">
        <h2 id="help-missing-title">What is missing</h2>
        <Missing checks={checks} billed={billed} />
        <Onboarding onboarding={onboarding} />
      </section>
      <section aria-labelledby="help-start-title" data-testid="help-start">
        <h2 id="help-start-title">Getting started</h2>
        <ol className="lm-help-steps">
          {gettingStarted(siteOn).map((step) => <li key={step.title}><strong>{step.title}.</strong> {hintText(step.text)}</li>)}
        </ol>
      </section>
      <section aria-labelledby="help-commands-title" data-testid="help-commands">
        <h2 id="help-commands-title">Commands</h2>
        <p>{hintText(HOW_COMMANDS_WORK)}</p>
        <Commands commands={commands} />
      </section>
    </div>
  );
}
