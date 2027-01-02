# Privacy and data flow

Steadyhand runs on your computer. This page says what stays there, what leaves it, and who sees it when it does.

The short version:

- **Steadyhand reports nothing about you to anyone.** It has no account, no analytics and no telemetry. The only network calls it makes itself are the ones listed below, and each goes to a service you chose.
- **Your files stay in your own private repository** and on your machine.
- **Claude reads what the agent reads.** Whenever you use a Claude skill, or the manager starts a Claude run, the text the agent reads in that run goes to Anthropic.
- **Gmail, LinkedIn and Cloudflare are involved only if you use them.** Each is listed below.

## What stays on your machine

Everything you give Steadyhand is a plain file in your copy of the repository:

- Your fact sheet, resumes, search criteria and answer bank (`profile/`).
- Your jobs, messages, contacts, submitted answers and the files you sent (`tracker/`), and your company list (`research/`).
- Your salary figure and pay floors. They are in `<config>/jf-local/private-answers.yaml`, outside the repository. The file is mode 0600 and git ignores it. No agent reads it (project settings deny the reads, as a best-effort backstop). Two `jf` commands print the figure: `jf bank show` prints every stored answer and is denied to agents, and `jf bank resolve` prints it when the comp entry's policy is `fill`. The starter ships that entry as `always-ask`, which `resolve` withholds. If you change it to `fill`, then `/jf-apply` may run `resolve` on a pay question, and the figure lands in that session and goes to Claude.
- The extension pairing token (`<config>/jf-local/pair-token`).

`<config>` is `$JF_CONFIG_DIR`, else `$XDG_CONFIG_HOME`, else `~/.config`.

The local manager listens only on `127.0.0.1` (your own computer). The Chrome extension talks only to that address. Neither is reachable from another machine.

## What `jf` and the manager send themselves

Most `jf` commands run only on your machine and send nothing. These use the network (this table is the list as of this version; it may miss a call that a later change adds, so please report one that is missing):

| Command | What it contacts | What it sends |
|---|---|---|
| `jf fetch-ats`, `jf companies check` | The public job-board pages of the companies you listed (Greenhouse, Lever, Ashby) | A normal web request for each board. The company's board sees your address and the company name you chose. No resume, no profile data. |
| `jf fetch-posting`, and the manager's **Generate** for a job that has no posting text | The public job-board APIs of Greenhouse, Lever and Ashby, and nothing else (never LinkedIn, never the address in the link itself) | The board name and the job id from the job's own link. When a link carries a Greenhouse id but no board name, up to three guesses made from the company's name or website. No resume, no profile data. |
| `jf revalidate` | The posting addresses of your open jobs (never LinkedIn, never a local or private address) | A normal web request for each posting. |
| `jf session start`, `jf upstream sync`, `jf extension status`, `jf git push` | GitHub, through `git` | Git's own traffic. A push sends your commits to your private repository. |
| `jf repo visibility` and the setup checks | GitHub, through the `gh` command | A repository lookup. |
| `jf setup install` | Package servers, through `uv` and `npm` | Package downloads only. |
| `jf local` (the manager) | Mostly your own computer (`127.0.0.1`). When your checkout is on `main` it first runs a read-only `git fetch origin`. Its Doctor page asks GitHub, through `gh`, about your pull request and deploy settings. With the case-study site on, **Check again** requests your own site. | Git's and `gh`'s own traffic, and a request for your own page. No profile data. |
| The daily Doctor check (a built manager only) | Claude and the Gmail connector | One Claude run that does one Gmail search for the last day and reads no message. It bills your Claude plan. Turn it off with `JF_DOCTOR_SCHEDULE=0`. |

## What Anthropic (Claude) sees

Claude is the AI behind every skill and every headless run. You use it through Claude Code, with your own Claude plan or API account. Anthropic's terms and privacy policy govern what it does with what you send. Read them: Steadyhand cannot change them.

What reaches Claude is whatever the agent reads or writes in that session:

- **Interactive skills** (`/jf-start`, `/jf-find-jobs`, `/jf-score`, `/jf-tailor`, `/jf-apply` and the rest): the files the agent opens (your fact sheet, resumes, the job's files, your answer bank for standing answers), the web pages and mail it reads, and what you type.
- **Headless runs** (started by the manager or the Chrome panel): only the files in that run's list. A tailor run reads your fact sheet, your resumes and one job. A find run reads your comp-free search criteria and its own scratch files, never your fact sheet. Plan with Claude and Draft answer read one form or one question, your fact sheet and the job's posting. Apply with Claude is the one run with a browser: it sees the application page in Chrome as it fills it, the saved answers that page asks for, what you answer in the panel, and the resume and cover letter it attaches. It reads neither your fact sheet nor your answer bank, and the panel keeps it away from a page that shows pay you typed (`docs/local/apply-run.md` lists the limits of that). The exact lists are in `docs/local/README.md`.
- **Your salary figure and pay floors, not by default.** They live in a file no agent reads, and project settings deny the reads. The figure reaches Claude only if you set the comp entry's policy to `fill` and an apply session resolves a pay field. Leave it `always-ask` to keep it out. Text a headless run is given is masked: money becomes `[amount]`, and a request that holds your salary figure is withheld whole.

Claude does not send anything on your behalf. It creates Gmail drafts and never sends.

## What Gmail sees and shares

The Gmail connector is optional. You add it to Claude Code yourself.

- `/jf-find-jobs` and the manager's job-alert search read your LinkedIn alert emails. Check email reads threads for one company. Each search is fixed by the manager: one query, at most 20 results.
- The text of every mail the agent reads goes to Claude, like any other file.
- Steadyhand creates **drafts** only. It never sends, replies or forwards. You read each draft in Gmail and send it yourself.
- The daily Doctor check makes one Gmail search and reads no message.

## What LinkedIn sees

- Steadyhand never logs in to LinkedIn for you and never clicks Connect, Message, Follow or Easy Apply.
- The interactive `/jf-find-jobs` can browse LinkedIn in your own Chrome, signed in as you. It is read-only, opens at most 25 job pages a run and stops at a login wall or captcha. LinkedIn sees ordinary page views from your account. Text of the pages it reads goes to Claude.
- A search that starts from alert mail stores LinkedIn addresses without opening them.
- The Chrome extension refuses to fill, attach to or add a LinkedIn page. Its scan there is read-only and stays in your browser.

## What the Chrome extension sees

It reads an application page only when you press a button on it (Scan, Fill and attach, Plan with Claude, Add this page as a job), and, after you press Start under Apply with Claude, for as long as that run goes on. It sends what it reads only to your own manager on `127.0.0.1`. From there, text goes to Claude only if you started a billed run (for example Plan with Claude), and then in the masked form described above. Apply with Claude differs: Claude works on the page itself, so it sees what the page shows.

## What GitHub sees

Your private repository holds your whole search: resumes, messages, answers you submitted, and the job files. GitHub can see all of it, and so can anyone you add to the repository. Pull-request checks (GitHub Actions) log their output; the logs can show file names. Keep the repository private. `uv run jf repo visibility` checks it, and `/jf-start` refuses to write personal data into a public one.

## What Cloudflare sees (only if you turn on the optional site)

The case-study site is off until you set it up (`/jf-site-setup`). When it is on:

- Cloudflare hosts the pages you choose to publish: your name, your contact links, and for each company a page with your resume highlights, your cover letter text and a resume PDF. Anyone with a link can read that page.
- Cloudflare and the site record who opens a page: time, browser, network, country and whether it looks like a person or a scanner. You see this in your private dashboard.
- Cloudflare Access sees the email address you use to sign in to the dashboard.

Nothing is published without you merging a pull request and the deploy running.

## Cost

Steadyhand is free. Claude runs bill your Claude plan or your Claude API account. See "Platforms and cost" in `docs/getting-started.md` for each run's limit and for how to turn off the once-a-day Doctor check (`JF_DOCTOR_SCHEDULE=0`).

## Your controls

- Use only the parts you want. The command line alone makes only the network calls listed above.
- Skip the Gmail connector, LinkedIn browsing and the Chrome extension: each is optional.
- Read what a run may do before you start it: each confirm box says what it reads.
- To remove your data, delete your repository and the `<config>/jf-local/` folder.
