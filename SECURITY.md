# Security policy

Steadyhand handles the most personal files a job seeker has: a resume, a salary figure, application answers and email. A security flaw here matters. Thank you for reporting one carefully.

## Reporting a vulnerability

**Do not open a public issue or pull request for a security problem.**

Report it privately:

1. Open this repository's **Security** tab on GitHub and choose **Report a vulnerability** (GitHub's private vulnerability reporting). Only you and the maintainers see it.
2. If that button is not there, open a public issue that says only "I have a security report and need a private way to send it". Do not put any detail in it. A maintainer will reply with a private way.

Please include:

- What you found and where (file, command or page).
- The steps to reproduce it, and what an attacker gains.
- Your Steadyhand version (the top version in `CHANGELOG.md`; if your copy has an `upstream` remote, also the first 7 characters of `git merge-base HEAD upstream/main`, the template commit your copy is built on; if it has none, leave that out) and your operating system. Do not paste `git log -1` of your own branch: it shows your name, your email and your last commit subject.

Do not include real personal data. Use invented names and numbers in your example.

Steadyhand is a small project and no reply time is guaranteed, but a security report comes first. We will tell you when it is fixed and, if you like, credit you in the changelog.

## What counts

In scope:

- Anything that makes Steadyhand send, submit, click or publish without the person deciding.
- Anything that exposes the salary figure, pay floors, answer bank values, the extension pairing token or other private data: in a tracked file, a log, an error message, a web page, a Claude run or an export.
- A way for a web page, a job posting or an email to steer an agent past its limits (prompt injection that crosses a guard).
- A way to reach the local manager or its extension routes from another machine or another web page.
- A path out of a headless run's tool list, or past a hook or deny rule.
- A leak from the optional hosted site (an unlisted page, a login bypass, a private file served).

Out of scope: attacks that need the person's own account or machine to be compromised already, and the hooks and deny rules being "best-effort" (they say so; they are a backstop, not a boundary).

## The security model in short

Steadyhand is **local first**. These rules are the design, and a change that weakens one is a bug:

- **Your data stays on your machine** and in your own private repository. Steadyhand has no server, no account and no telemetry. `docs/privacy.md` lists the network calls it makes.
- **The local manager listens on `127.0.0.1` only.** Its pages need a one-time sign-in link, and the Chrome extension must be paired with a token before it can use the manager. The token is shown only in `uv run jf local`'s own output and on the manager's own Pair page.
- **Nothing is sent, submitted or published for you.** Email is drafts only. The extension and the Claude Chrome tool stop before Submit, and a hook blocks most clicks that would submit (it judges by tool name and does not catch every browser driver or every way to submit; the written rule binds the agent). Case-study pages go live only after you merge and the deploy runs.
- **The salary figure and pay floors are isolated.** You type them in your own terminal. They live in a private file outside the repository. No agent reads that file (project settings deny it, as a best-effort backstop), and the draft checks scan for the figure without printing it. Two `jf` commands can print the figure: `jf bank show` (denied to agents) and `jf bank resolve` when you set the comp entry to `fill`; the starter ships it as `always-ask`. See `docs/privacy.md`.
- **Headless Claude runs are contained.** Each kind of run has an exact list of files it may read and write and commands it may run. The tool allow and deny lists enforce that, a hook checks shell calls and some file calls, and the settings check refuses a list that is wider than the run's own.
- **Every outbound claim traces to your fact sheet**, and a guard checks outbound text for pay figures, internal terms and grievance wording.
- **The hosted site is optional and off by default.** When on, the private dashboard sits behind Cloudflare Access and the site verifies the login itself.

The fuller account is in `AGENTS.md` (the hard rules), `docs/local/README.md` (the manager's security model and its known residual risks) and `extension/README.md`.

## Supported versions

Only the latest version of the `main` branch is supported. Update your copy with `/jf-update`.
