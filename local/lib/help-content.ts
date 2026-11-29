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
  { title: "Prepare the documents", text: "On a job's page move it to Pursue, then press Generate. Review the Resume PDF, Cover letter PDF and Case page, then press Approve documents." },
  { title: "Publish the link", text: "Use Commit and push from the git chip in the header. Ask an agent to open the pull request, then merge it yourself. The case-study link goes live after the deploy." },
  { title: "Apply", text: "Open the Job page link, then use Fill and attach in the extension panel. For a free-text question, Draft answer writes one you read and edit before you use it. You press Submit, then Mark applied (or Record application on the job's page, for a tailored job)." },
  { title: "Follow up", text: "Press Check email on the job's page, or type `/jf-check-email`. `/jf-status` lists what is due. Drafts are never sent for you." },
];

export const HOW_COMMANDS_WORK = "Commands starting with `/jf-` are typed in Claude Code; any other agent can load one by name. Buttons in this manager start the headless ones for you. Underneath, every tracker change goes through `uv run jf`, which you can also run in a terminal.";
