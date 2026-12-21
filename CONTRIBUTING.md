# Contributing to Steadyhand

Thank you for wanting to help. Steadyhand is a local-first job search tool. Contributions to the tool are welcome: bug reports, fixes, docs, and recipes for application systems it does not know yet. Steadyhand is in beta: expect rough edges, and replies may take a while.

## Two ways to use this repository

- **To run your own job search:** make a private copy. Never fork it. Follow [docs/getting-started.md](docs/getting-started.md). Your copy will hold your resume and your search.
- **To contribute to Steadyhand itself:** fork it on GitHub (a public fork is right here, because it holds only code), make a branch, and open a pull request. **Never put your own data in a contribution.** No resume, no fact sheet, no real company names from your search, no email text, no salary figure, nothing from your `profile/`, `tracker/` or `research/` folders. Use invented people and companies such as Jordan Example and Example Co.

## Reporting a problem or an idea

- Open an issue and pick **Report a bug** or **Request a feature**. Say what you did, what you expected and what happened. Paste the command and the error message.
- Do **not** paste your own data into an issue. Cut it out or replace it with an invented example.
- For a security problem, do not open a public issue. Read [SECURITY.md](SECURITY.md).

## Setting up to work on the code

You need `git`, `uv`, Node 24 (24.15 or newer to run the extension tests), Google Chrome and the GitHub CLI (`gh`, signed in with `gh auth login`; `uv run jf setup check` fails without it).

```
uv sync
npm --prefix local ci
npm --prefix extension ci
npm --prefix site ci
npm --prefix pages ci
```

Use `npm ci`, never `npm install`, so the lock files stay as they are.

Run the checks before you open a pull request:

```
uv run pytest -q
(cd extension && npm test)
(cd local && npm run typecheck && npm test && npm run build)
(cd site && npm run typecheck && npm test)
npm run build --prefix pages
```

The same checks run on every pull request (the `test`, `site`, `local` and `extension` jobs in `.github/workflows/ci.yml`; the `pages` job builds the showcase site, which is the last command above).

## How to make a change

1. Read [AGENTS.md](AGENTS.md). It holds the rules that every change must keep. The important ones:
   - Nothing ever sends an email, clicks Submit or invents a fact.
   - The salary figure and pay floors never appear in a tracked file, a test or outbound text.
   - Every write to the tracker goes through `uv run jf ...`.
2. Write the test first. Watch it fail for the right reason. Then write the smallest change that makes it pass.
3. Keep tests and fixtures fictional. A reviewer will turn down a fixture that looks like a real person's resume or a real employer's data, even with names changed.
4. Keep the change small and on one topic. One pull request, one idea.
5. Start from a fresh branch: `uv run jf session start --prefix feat --topic <topic>`.
6. Commit messages read `<type>: <what changed>`. Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`.
7. If a user would notice the change, add a line to `CHANGELOG.md`, under `## Unreleased` at the top (add that heading when it is missing). Say what changed for the user, not what the code does.
8. Open the pull request. Say what changed and how you tested it.

## Making a release

The version lives in `pyproject.toml`. `tests/test_version.py` fails until every other place agrees.

1. Pick the number: while Steadyhand is at `0.x`, a new feature or a changed behaviour raises the middle number, and a fix alone raises the last one.
2. Set it in `pyproject.toml` and `extension/manifest.json`. Then run `uv lock` and `npm --prefix extension version <number> --no-git-tag-version`, which write the lock files.
3. In `CHANGELOG.md`, turn `## Unreleased` into `## <number> (beta), <yyyy-mm-dd>: <a few words>`.
4. In `README.md`, change the version badge and rewrite **What's new in <number>**: at most five lines, the ones a user would care about.
5. After the pull request is merged, the maintainer tags it `v<number>-beta` and publishes the GitHub release with that changelog entry.

## Rules that are not negotiable

These protect the people who use Steadyhand, so a pull request that weakens one will not be merged:

- Never send email on a user's behalf. Gmail drafts only.
- Never click Submit on an application, or Connect, Message, Follow or Easy Apply on LinkedIn.
- Never let an agent read a user's private answers file. Never add code that prints or logs the salary figure or pay floors. Two commands print the figure today (`jf bank show` and `jf bank resolve` on a `fill` comp entry; see [docs/privacy.md](docs/privacy.md)). Do not add a third.
- Never add telemetry, analytics or any call that sends user data anywhere. [docs/privacy.md](docs/privacy.md) lists the network calls Steadyhand makes; keep it true when you add one.
- Never loosen a guard, a deny rule or a containment list to make a feature easier.

## Writing docs

Write for a job seeker who is not an engineer. Short sentences. Say what to do, then why. Name the product Steadyhand and its command `jf`.

## Licence

By contributing you agree that your contribution is licensed under the project's MIT licence (see `LICENSE`).
