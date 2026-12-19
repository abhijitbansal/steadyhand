/** The Help page's fixed words. `like this` shows as code. */
export interface HelpStep {
  title: string;
  text: string;
}

export const GETTING_STARTED: readonly HelpStep[] = [
  { title: "Get the machine ready", text: "Type `/jf-setup` in Claude Code. It checks uv, Node, git, Chrome and Claude Code, and installs the dependencies." },
  { title: "Start this manager", text: "Type `/jf-local`. It opens a signed-in tab, and it never commits, pushes or opens a pull request." },
  { title: "Install the extension", text: "Type `/jf-extension` and follow its steps, then press Pair the extension on the Pair page and press Pair in the extension panel." },
  { title: "Run /jf-start", text: "Type `/jf-start` in Claude Code. It reads `jf onboard status`, runs the first setup step that is not done (your facts, criteria, companies and standing answers), and can stop and pick up again at any time. Your standing answers also live on the Answer bank page." },
  { title: "Find jobs", text: "Search on the Find jobs page, then Add or Ignore each result. Nothing becomes a job until you add it." },
  { title: "Prepare the documents", text: "On a scored job's page press Generate; the job moves to Pursuing by itself when the run starts. Review the Resume PDF, Cover letter PDF and Case page, then press Approve documents." },
  { title: "Publish the link", text: "Use Commit and push from the git chip in the header. Ask an agent to open the pull request, then merge it yourself. The case-study link goes live after the deploy." },
  { title: "Apply", text: "Open the Job page link, then use Fill and attach in the extension panel. For a free-text question, Draft answer writes one you read and edit before you use it. You press Submit, then Mark applied. If the panel cannot record it, a tailored job's page records it under Stage: Submitted it? Record it and move to Applied." },
  { title: "Follow up", text: "Press Check email on the job's page, or type `/jf-check-email`. `/jf-status` lists what is due. Drafts are never sent for you." },
];

/** With the case-study site off there is no case page, no link and no deploy: the two steps that talk about them change, the rest stay. */
const SITE_OFF_STEPS: Readonly<Record<string, HelpStep>> = {
  "Prepare the documents": { title: "Prepare the documents", text: "On a job's page move it to Pursue, then press Generate. Review the Resume PDF and Cover letter PDF, then press Approve documents." },
  "Publish the link": { title: "Save your work", text: "Use Commit and push from the git chip in the header. Ask an agent to open the pull request, then merge it yourself." },
};

/** The getting-started steps for this workspace: `siteOn` false (site_url unset in profile/owner.yaml) drops the case-study words. */
export const gettingStarted = (siteOn: boolean): readonly HelpStep[] => (siteOn ? GETTING_STARTED : GETTING_STARTED.map((step) => SITE_OFF_STEPS[step.title] ?? step));

export const HOW_COMMANDS_WORK = "Commands starting with `/jf-` are typed in Claude Code; any other agent can load one by name. Buttons in this manager start the headless ones for you. Underneath, every tracker change goes through `uv run jf`, which you can also run in a terminal.";
