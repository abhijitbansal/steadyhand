---
name: jf-status
description: Show overdue, due-soon and waiting-on-you items from the job tracker
---

Run `uv run jf validate`, then `uv run jf index`, then `uv run jf status`. Print the status output as-is. If validate reported problems, list them first with the file path and the fix you suggest; do not auto-edit.
