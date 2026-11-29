# Getting started

This walks through the first session with Steadyhand: from a copy of the template to a first scored list of jobs. The guided
command `/jf-start` does every step with you; this page explains what it does and what to do when something stops it.

## 1. Make your own private copy

Your copy will hold your resume, your search and your applications, so it must be private. A GitHub fork of a public
repository cannot be private, so do not fork. Instead:

1. `git clone https://github.com/abhijitbansal/steadyhand.git my-search`, then open that folder.
2. `git remote rename origin upstream`. The template stays reachable as `upstream`, so `/jf-update` can bring you new versions.
3. `gh repo create my-search --private --source . --push`. This creates your private repository and pushes your copy to it.

Check it any time with `uv run jf repo visibility`: it answers `private`, `public`, `no-remote` or `unknown`. `/jf-start`
refuses to write anything personal while the answer is not `private`.

## 2. Get the machine ready

Install git, uv, Node 24, Google Chrome, the GitHub CLI and Claude Code. Then run `uv run jf setup check` (it lists what is
missing) and `uv run jf setup install` (the project's own dependencies). In Claude Code, `/jf-setup` does both.

## 3. Run `/jf-start`

Start Claude Code in your copy and type `/jf-start`. It reads `uv run jf onboard status`, a checklist of thirteen steps, and
runs the first one that is not done. You can stop whenever you like; the next `/jf-start` picks up from the checklist, not
from memory.

1. **Starter files.** `uv run jf init --here --starter` writes empty, valid files: `profile/owner.yaml`, your fact sheet,
   your search criteria, an answer bank, a master resume, a company list and an empty tracker. It never overwrites a file.
2. **Your facts.** Give it your resume (PDF or DOCX) and, if you like, the text of your LinkedIn profile. It drafts your
   fact sheet from them and shows you every line. Nothing is invented: every claim a resume or cover note ever makes must
   trace to a line of that fact sheet.
3. **Your search.** A short interview about titles and seniority, the work you want, where you will work and the companies
   you prefer. It writes `profile/search-criteria.md`, including two filter lines (`Title filter:` and `Location filter:`)
   that drop postings you would never want before they reach you.
4. **Companies.** It proposes companies that fit, you keep the ones you want, and `uv run jf companies check` tests that
   each company's job board answers.
5. **Standing answers.** Name, email, phone, LinkedIn, work authorisation, sponsorship and relocation go into the answer
   bank, so the Chrome extension can fill forms for you.
6. **Your salary figure.** Type it yourself, in your own terminal window: `uv run jf bank set-comp`. It is hidden as you
   type and saved in a private file outside the repository; it never goes into chat or into a tracked file. Claude Code's
   `!` prefix does not give the command a terminal, so run it in a separate terminal window. Optional pay floors work the
   same way: `uv run jf floors set`.
7. **Your current employer (optional).** A block in `profile/employer.json` keeps searches, contacts and drafts away from
   your current employer.
8. **First search.** A board search (free, no Gmail needed), then a scoring run. Then type `/jf-local` to review the
   results in the local manager and add the ones you want as jobs.

## 4. Every day after that

`/jf-status` lists what is due, `/jf-find-jobs` searches again, `/jf-tailor` prepares documents for a job you pursue and
`/jf-apply` helps you fill its application form. The manager (`/jf-local`) does the same with buttons. The full guide is
[user-guide.md](user-guide.md).

## When something stops you

- **`jf repo visibility` says `public`.** Your `origin` is public: either you cloned the template and have not yet pushed
  to your own private repository (do steps 2 and 3 of section 1), or your own repository is public (make it private in
  its GitHub settings).
- **It says `unknown`.** `gh` is missing or signed out. Run `gh auth login` and check again.
- **`jf init --here --starter` refuses.** One of the files it would write already exists. It never overwrites; move your
  file aside or finish that step by hand.
- **`jf bank set-comp` says it reads from a terminal only.** You ran it through Claude Code's `!` prefix or a script. Open
  a terminal window in your copy and run it there.
- **A search returns hundreds of unrelated jobs.** Your `Title filter:` and `Location filter:` lines are `off`. Set them in
  `profile/search-criteria.md` (`engineering-leadership` or `off`; `us` or `off`) and run `uv run jf criteria render`.
- **`jf validate` reports problems.** Each line names the file and what is wrong; fix them before committing.
