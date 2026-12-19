"""The compensation scan of a draft, shared by `jf tailor-finalize` (which the owner triggers).

`jf tailor-guard`, which a headless run calls, deliberately has no part in this: any answer from it about compensation, even
"found in cover.md", lets the run bisect the number by file (measured: 6 calls). Only finalize reports a hit, and only by
file name; the value is never echoed.
"""
from __future__ import annotations

import html
import re
from html.parser import HTMLParser
from pathlib import Path

from . import bank, localdata, private_answers

BANK_MISSING = "answer bank missing, so the compensation scan could not run"
PRIVATE_MISSING = (f"compensation check cannot run: {private_answers.SYMBOLIC_PATH} is missing; "
                   "the person types `uv run jf bank set-comp` (their figure) or `uv run jf bank set-comp --none` (no figure) "
                   "in their own terminal window")
PRIVATE_UNUSABLE = f"compensation check cannot run: {private_answers.SYMBOLIC_PATH} is unusable (a YAML mapping of bank key to text)"
BANK_UNREADABLE ="the answer bank could not be read, so the compensation scan could not run"
_WHITESPACE = re.compile(r"\s+")


class _TextOnly(HTMLParser):
    def __init__(self, gap: str) -> None:
        super().__init__(convert_charrefs=True)
        self.gap, self.parts = gap, []

    def handle_data(self, data: str) -> None:
        self.parts.append(data)

    def _tag(self, *_ignored) -> None:
        self.parts.append(self.gap)

    handle_starttag = handle_endtag = handle_startendtag = _tag


def readable_forms(text: str) -> list[str]:
    """The text as a reader sees it, in the shapes a number can hide in: as written; with tags removed and nothing put in
    their place (`10<span></span>0000`); and with tags replaced by a space and whitespace collapsed (`100 <b>000</b>`).
    Entities are unescaped in the last two (`100&#44;000`)."""
    forms = [text]
    for gap in ("", " "):
        reader = _TextOnly(gap)
        try:
            reader.feed(text)
            reader.close()
        except Exception:  # noqa: BLE001 - an unreadable page still gets the raw scan
            continue
        plain = html.unescape("".join(reader.parts))
        forms.append(_WHITESPACE.sub(" ", plain) if gap else plain)
    return list(dict.fromkeys(forms))


def comp_findings(root: Path, texts: dict[str, str]) -> list[str]:
    """`compensation value found in <name>` for each text that carries a `comp: true` bank value, however it is split or
    escaped. Fails closed when the bank is missing or unreadable. The value is never echoed."""
    if not (root / bank.BANK_PATH).is_file():
        return [BANK_MISSING]
    try:
        has_comp = localdata.comp_literal_matcher(root)
    except private_answers.PrivateAnswersMissing:
        return [PRIVATE_MISSING]  # a scan that silently scans nothing is forbidden
    except private_answers.PrivateAnswersError:
        return [PRIVATE_UNUSABLE]
    except bank.BankError:
        return [BANK_UNREADABLE]
    return [f"compensation value found in {name}" for name, text in texts.items() if any(has_comp(form) for form in readable_forms(text))]
