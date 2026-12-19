# Your own rules for this search (read with AGENTS.md; keep this file private)

CLAUDE.md imports this file, so every agent session reads it. AGENTS.md holds the engine rules every copy shares. Here go the rules
that belong to your search: this file may narrow a rule or add one, and it never relaxes a hard rule in AGENTS.md.
/jf-start fills the placeholders below with you. Edit the file by hand whenever something changes.

## Who and how

- Job search workspace for the person named in `profile/owner.yaml`.
- Pronouns: not set. Agents write your name or rephrase, never a guessed pronoun. To set them, edit `pronouns` in `profile/owner.yaml`.
- Positioning (the story your outbound material tells; /jf-start asks and writes it, from the Positioning part of your criteria and your fact sheet): not written yet.
- Your private reason for searching never appears in any outbound file.

## Current employer

- Current employer: none recorded (`current_employer: false` in `profile/owner.yaml`; no `profile/employer.json`).
- Outreach cleared: no
- Do not contact or draft outreach to people at your current employer about joining until you change the line above to `Outreach cleared: yes`
  and write below why (for example, that a lawyer cleared it). This file is the authority. `profile/employer.json` has an
  `outreach_cleared` field that mirrors it for the tools; `uv run jf validate` fails when the two disagree.
