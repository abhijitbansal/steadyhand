import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DoctorCheck } from "@local/lib/doctor";
import { GETTING_STARTED, gettingStarted } from "@local/lib/help-content";
import type { OnboardStep } from "@local/lib/help-data";
import { HelpView } from "./HelpView";

const row = (id: string, status: DoctorCheck["status"], hint: string | null = "Run `uv run jf x`."): DoctorCheck => ({ id, label: `Label ${id}`, status, detail: `Detail ${id}`, usedFor: "u", hint, checkedAt: "2026-11-05T00:00:00.000Z" });
const COMMANDS = [
  { name: "jf-local", agents: "any agent", summary: "Start the manager.", group: "start", typedOnly: true },
  { name: "jf-status", agents: "any agent", summary: "Show what is due.", group: "daily", typedOnly: false },
  { name: "jf-ats-ashby", agents: "any agent", summary: "Ashby recipe.", group: "support", typedOnly: false },
  { name: "jf-doctor", agents: "Claude Code only", summary: "Headless check.", group: "headless", typedOnly: false },
];
const render = (over: Partial<Parameters<typeof HelpView>[0]> = {}) =>
  renderToStaticMarkup(<HelpView checks={[row("a", "ok", null), row("b", "warning"), row("c", "failing")]} billed={null} commands={COMMANDS} onboarding={null} {...over} />);

describe("HelpView", () => {
  it("puts what is missing first, then getting started, then the commands", () => {
    const html = render();
    const places = ["help-missing", "help-start", "help-commands"].map((id) => html.indexOf(`data-testid="${id}"`));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect([...places].sort((x, y) => x - y)).toEqual(places);
  });

  it("lists only the rows that need something, worst first, with their fix as code", () => {
    const html = render();
    expect(html).not.toContain("Label a");
    expect(html.indexOf("Label c")).toBeLessThan(html.indexOf("Label b"));
    expect(html).toContain("<code>uv run jf x</code>");
    expect(html).toContain("1 of 3 checks are OK");
  });

  it("says so plainly when nothing is missing", () => {
    const html = render({ checks: [row("a", "ok", null)] });
    expect(html).toContain("Nothing is missing: all 1 checks are OK.");
    expect(html).not.toContain('data-testid="help-missing-table"');
  });

  it("links to the Doctor for the whole table and the billed check, and reports the last billed result", () => {
    expect(render()).toContain('href="/doctor"');
    expect(render()).toContain("No Claude and Gmail check has run yet");
    expect(render({ billed: { at: "2026-11-05T01:02:00.000Z", gmail: "unavailable" } })).toContain("2026-11-05 01:02 UTC");
  });

  it("says the checks could not run instead of saying nothing is missing", () => {
    const html = render({ checks: null });
    expect(html).toContain("The checks could not run");
    expect(html).not.toContain("Nothing is missing");
  });

  it("shows each group with slash names only for what you type, and marks what only you can start", () => {
    const html = render();
    expect(html).toContain("<code>/jf-local</code>");
    expect(html).toContain("<code>/jf-status</code>");
    expect(html).toContain("<code>jf-ats-ashby</code>");
    expect(html).toContain("<code>jf-doctor</code>");
    expect(html).toContain("You type this one");
  });

  it("keeps the guide when the command list could not be read", () => {
    const html = render({ commands: null });
    expect(html).toContain("The command list could not be read");
    expect(html).toContain("uv run jf skills list");
    expect(html).toContain('data-testid="help-start"');
  });

  it("the guide gets a scored job to Generate, says who opens the pull request, and finishes pairing", () => {
    const html = render();
    expect(html).toMatch(/moves to Pursuing by itself/i);
    expect(html).toMatch(/Ask an agent to open the pull request/);
    expect(html).toMatch(/press Pair in the extension panel/);
  });

  it("with the case-study site off the guide says nothing about a case page, a link or a deploy, and keeps every other step", () => {
    const off = render({ siteOn: false });
    for (const words of ["Case page", "case-study", "deploy", "Publish the link"]) expect(off, words).not.toContain(words);
    for (const words of ["Approve documents", "Commit and push", "Fill and attach", "Mark applied", "<code>/jf-start</code>"]) expect(off, words).toContain(words);
    expect(off).toMatch(/Ask an agent to open the pull request/);
    expect(gettingStarted(false)).toHaveLength(GETTING_STARTED.length);
    expect(gettingStarted(false)[0].title).toBe("Run /jf-start");
    const on = render({ siteOn: true });
    expect(on).toContain("The case-study link goes live after the deploy.");
    expect(render()).toBe(on); // siteOn left out reads as on
  });

  it("says the results can be a minute old", () => {
    expect(render()).toContain("up to a minute old");
  });

  it("the getting-started steps name real pages and commands", () => {
    const html = render();
    for (const words of ["/jf-setup", "/jf-local", "/jf-extension", "Answer bank", "Find jobs", "Generate", "Approve documents", "Commit and push", "Fill and attach", "Mark applied", "Check email"]) expect(html).toContain(words);
  });

  it("step 1 of getting started is /jf-start, before the manager and the extension (the salary choice comes first)", () => {
    expect(GETTING_STARTED[0].title).toBe("Run /jf-start");
    expect(GETTING_STARTED.findIndex((step) => step.title === "Start this manager")).toBeGreaterThan(0);
    expect(render()).toContain("<code>/jf-start</code>");
  });

  it("lists the setup steps that are not done, with their command", () => {
    const onboarding: OnboardStep[] = [
      { id: "machine", title: "Machine ready", state: "done", detail: "tools ready", command: null },
      { id: "owner", title: "Who you are", state: "todo", detail: "starter name", command: "/jf-start" },
      { id: "repo-private", title: "Private repository", state: "unknown", detail: "gh could not answer", command: "uv run jf repo visibility" },
    ];
    const html = render({ onboarding });
    expect(html).toContain("Who you are") ;
    expect(html).toContain("Private repository");
    expect(html).not.toContain("Machine ready");
    expect(html).toContain("<code>/jf-start</code>");
  });

  it("says setup is complete when every step is done or optional", () => {
    const onboarding: OnboardStep[] = [{ id: "machine", title: "Machine ready", state: "done", detail: "ok", command: null }];
    expect(render({ onboarding })).toContain("Setup is complete");
  });
});
