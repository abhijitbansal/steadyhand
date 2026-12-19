"""Hidden input for figures the owner types and no agent may see: the pay floors (`jf floors set`) and, from phase 2, the
salary answer. The value is read with getpass (nothing echoes), checked as plain digits, and never printed back."""
from __future__ import annotations

import getpass
import re
import sys

PLAIN_FIGURE = re.compile(r"[1-9][0-9]*")
TRIES = 3


def require_terminal(command: str) -> None:
    """A person types it at a terminal: without one, getpass would read piped stdin, so an agent could pass a value in. Refused.
    Claude Code's `!` prefix gives no terminal either, so the refusal names a terminal window, not `!`."""
    if not sys.stdin.isatty():
        raise ValueError(f"this reads from a terminal only, so the owner types the value: run it in your own terminal window "
                         f"from the workspace folder ({command})")


def read_word(prompt: str, word: str, command: str) -> None:
    """The person types `word` (any case, spaces around it ignored) at a terminal to confirm a choice. Three tries, then ValueError.
    Same terminal rule as read_digits: a pipe never reaches getpass."""
    require_terminal(command)
    for _ in range(TRIES):
        if getpass.getpass(prompt).strip().lower() == word:
            return
    raise ValueError(f"the word {word} was not typed, so nothing was recorded")


def read_digits(prompt: str, command: str = "uv run jf floors set") -> str:
    """Plain digits with no leading zero, typed without echo. Three tries, then ValueError; the typed text is never shown."""
    require_terminal(command)
    for attempt in range(TRIES):
        value = getpass.getpass(prompt).strip()
        if PLAIN_FIGURE.fullmatch(value):
            return value
        if attempt < TRIES - 1:
            print("that was not plain digits (no commas, spaces, signs or leading zero); try again", file=sys.stderr)
    raise ValueError("enter plain digits with no leading zero, for example 150000; nothing saved")
