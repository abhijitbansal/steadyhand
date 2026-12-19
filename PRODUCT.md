# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Senior job seekers and technical builders who run a serious, selective search and could run a local tool themselves. They are wary of mass-apply bots and of anything that could send the wrong thing in their name.

## Purpose

Steadyhand is a local-first job search system: find, score, tailor, apply, record and follow up, with the applicant deciding at every gate.

## Position

Its different mechanism is contained AI with human gates. Searches land candidates, not jobs. Tailored claims trace to a fact sheet and pass a leak guard. A side panel fills forms, and the person submits. Drafts are created and never sent.

## Stance of the public site

Showcase, do not sell. It presents a working tool that people can customise, improve and learn from, and use for only the job search, for everything, or for anything between. Visitors decide for themselves whether to use it.

## Capabilities (from README.md and docs/user-guide.md)

- Three doors: a local manager on 127.0.0.1, a Chrome side panel, and the `jf` CLI with slash commands.
- Find: alert emails, company boards (Greenhouse, Lever, Ashby) and web search, all landing as candidates for review.
- Score: five subscores, a band and a deterministic pay check.
- Tailor: a contained Claude run drafts six files; `jf tailor-finalize` guards them and renders the PDF.
- Apply: exact answer-bank matches are filled and the resume and cover letter attached, also in a form embedded in an iframe; a free-text question can get a drafted answer, every claim checked against the fact sheet; the person submits.
- Record and follow up: an application record (from the panel or the manager), Gmail drafts, and reminders.
- Per-company case-study links, revocable. A fictional demo workspace via `jf init`.

## Constraints

- The public site uses fictional data only ("Jordan Example" and the example workspace). No owner name, employer, tracker, profile content, compensation figure or private motive.
- No invented customers, testimonials, benchmarks or prices.
- Billing figures in the docs are configured caps, not measured spend.
- Never claim auto-apply. It never submits and never sends.
- The extension is unpacked (Developer mode), not on the Chrome Web Store. Claude usage is required for AI runs.

## Status

- Address: the default GitHub Pages address, which shows the template author's account name. The page content never names a person.
- Open source: the repository is public and the site says it is in beta testing. The pages point to the getting-started steps in the repository (`docs/getting-started.md`) for installing.
- This showcase belongs to the template, not to your search. Its Pages deploy is off by default; a copy leaves it alone (see the README).
