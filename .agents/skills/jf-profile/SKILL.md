---
name: jf-profile
description: Update the profile after the first session. Imports a newer resume, adds a fact from a new role or result, edits or adds an archetype resume, or changes the search criteria. Use when the user's facts, resumes or search preferences change.
summary: "Update the profile after setup: import a newer resume, add a fact, edit an archetype resume or change the search criteria."
compatibility: "Reading a resume PDF or DOCX needs an agent that can read those files; everything else is plain file edits and jf commands."
---

Every new fact traces to a source the user gives (a resume file, pasted text, or their own words). Never invent a number, title or date, and never write a pay figure anywhere.

1. Ask what changed: a newer resume, a new fact, an archetype resume, or the criteria.
2. **Newer resume**: read it, list only what is new or different against `profile/fact-sheet.md`, show the proposed lines, and write the ones the user confirms. Keep every older line unless the user says it is wrong.
3. **New fact**: add it under the right role in `profile/fact-sheet.md`, in the user's words, with the source noted (`USER <date>` for their own words).
4. **Archetype resume** (optional: with none, tailoring starts from the master resume): an archetype is a folder `profile/resumes/archetypes/<name>/` (lowercase letters, digits and hyphens) holding `resume.html` and `resume.md`, the plain-text twin. Tailoring copies `resume.html`, so its top section is `<h2 class="highlights">Highlights for {{TARGET_ROLE}}</h2>` with the list under it, and the twin's is `## Highlights for {{TARGET_ROLE}}`. Start from the master resume (`master_resume_dir` in `profile/owner.yaml`, whose `resume.html` carries the same heading), reorder and trim for the archetype, and keep every line traceable to the fact sheet.
5. **Criteria**: edit `profile/search-criteria.md` with the user, keeping a `Score:` line per section and the `Title filter:` and `Location filter:` lines (`engineering-leadership` or `off`; `us` or `off`). Pay stays out of this file; floors are typed by the user with `uv run jf floors set` in their own terminal.
6. Finish with `uv run jf criteria render` and `uv run jf validate`, fix what they report, and commit on the session branch.
