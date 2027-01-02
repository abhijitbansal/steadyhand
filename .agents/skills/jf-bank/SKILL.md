---
name: jf-bank
description: Add or edit standing answers for application forms, and learn new ones from a form the user just filled. Use when the user wants to change an answer, or after an application left questions the bank could not answer.
compatibility: "Any agent that can run jf; the manager's Answer bank page does the same by mouse."
---

The answer bank is `profile/answer-bank.yaml`; `profile/application-answers.md` is generated from it. Change it only through `uv run jf bank add|set|remove`, which re-render the answers file and keep every other entry byte for byte.

1. **Add or change an answer**: `uv run jf bank add --key <key> --label-text "<question>" --value "<answer>" --policy fill`, or `uv run jf bank set <key> --value "<answer>"`. Use `always-ask` for answers that change per job and `never-fill` for consents, EEO and legal questions the applicant answers themselves. Four legal answers may be saved as `always-ask` with a value when the person asks for it, under these keys only: `truthfulness-terms`, `criminal-history`, `i9-statement`, `at-will-statement`. Each is selected only after they confirm that form's wording.
2. **Learn from a form**: run `uv run jf bank resolve --fields <labels.json>` on the saved form labels. For each `needs-human` label, propose a new entry (key, question, a label pattern and a policy) and add the ones the user accepts. A `fuzzy` match never releases a value.
3. **Salary**: never ask for the figure and never write it. The user types it in their own terminal window: `uv run jf bank set-comp` (hidden input; Claude Code's `!` prefix gives no terminal, so it refuses there). `jf bank set` and `jf bank remove` refuse the comp entry. A person with no figure types `uv run jf bank set-comp --none` in their own terminal window and enters the word `none`; you never run it. The starter ships the comp entry as `always-ask`; if the person sets its policy to `fill`, `jf bank resolve` prints the figure into the session that runs it, so tell them that before they do.
4. Run `uv run jf bank check` and `uv run jf validate`, then commit `profile/answer-bank.yaml` and `profile/application-answers.md` on the session branch.
