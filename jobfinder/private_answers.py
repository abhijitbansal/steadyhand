"""Answers that never go into git: today the figure of the bank's `comp: true` entry.

The file is `<config>/jf-local/private-answers.yaml` (beside the extension pairing token): a YAML mapping of bank key to
value, folder mode 0700, file mode 0600. `<config>` is $JF_CONFIG_DIR, else $XDG_CONFIG_HOME, else ~/.config.
$JF_PRIVATE_ANSWERS names another file (tests, odd setups); a path outside `<config>/jf-local/` loses the headless runs'
read deny on that folder.

Messages here carry the path and key names only, never a value and never a YAML source line.
"""
from __future__ import annotations

import contextlib
import os
import re
import tempfile
from pathlib import Path

import yaml

from .bank import BankError

ENV_OVERRIDE = "JF_PRIVATE_ANSWERS"
FOLDER = "jf-local"
FILE_NAME = "private-answers.yaml"
# The only spelling of the location that reaches a tracked file or a page: the same on every machine.
SYMBOLIC_PATH = f"<config>/{FOLDER}/{FILE_NAME}"
FOLDER_MODE = 0o700
FILE_MODE = 0o600


# "I have no figure": the person's explicit choice, recorded beside the figures. A key `_no_figure.<comp entry key>` holding `yes`.
# It carries no secret. It stands in for the figure only where a scan needs one (the scans then run with nothing to match, by choice,
# never silently), and a saved figure always wins over it.
DECLINED_PREFIX = "_no_figure."
DECLINED_VALUE = "yes"


class PrivateAnswersError(BankError):
    """The private answers file is unusable (bad shape, unreadable). jf exit code 2."""


class PrivateAnswersMissing(PrivateAnswersError):
    """The private answers file, or a comp key inside it, is absent."""


MISSING_MESSAGE = (
    f"the private answers file is missing or lacks the comp key ({SYMBOLIC_PATH}); the person types "
    "`uv run jf bank set-comp` (their figure) or `uv run jf bank set-comp --none` (no figure) in their own terminal window, "
    "or runs jf bank privatize-comp on a bank that still holds it"
)
UNUSABLE_MESSAGE = (
    f"the private answers file is unusable ({SYMBOLIC_PATH}); fix it: a YAML mapping of bank key to a text value"
)


def explain(exc: PrivateAnswersError) -> str:
    """A fixed sentence for a caller that must not forward the exception: the symbolic path and the fix, no value, no
    local path and no parser text."""
    return MISSING_MESSAGE if isinstance(exc, PrivateAnswersMissing) else UNUSABLE_MESSAGE


def config_dir() -> Path:
    """$JF_CONFIG_DIR, else $XDG_CONFIG_HOME, else ~/.config (the rule `jf local` uses for the pairing token)."""
    base = os.environ.get("JF_CONFIG_DIR") or os.environ.get("XDG_CONFIG_HOME")
    return Path(base).expanduser() if base else Path.home() / ".config"


def path() -> Path:
    override = os.environ.get(ENV_OVERRIDE)
    if override:
        return Path(override).expanduser().resolve()
    return (config_dir() / FOLDER / FILE_NAME).resolve()


def _shape_error(where: Path) -> PrivateAnswersError:
    return PrivateAnswersError(f"{where} must be a YAML mapping of bank key to a text value "
                               "(a whole number may be written bare; quote anything else, e.g. key: 'text')")


_INT_TAG = "tag:yaml.org,2002:int"


class _Loader(yaml.SafeLoader):
    """SafeLoader that reads only plain decimal (`250000`, `0`) as a number. YAML 1.1 would read `0250000` as octal,
    `0x10` as hex and `190:20:30` as base 60, a different figure in plain digits; here those stay text exactly as typed."""


_Loader.yaml_implicit_resolvers = {
    first: [(tag, pattern) for tag, pattern in resolvers if tag != _INT_TAG]
    for first, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}
_PLAIN_DECIMAL = re.compile(r"^(?:0|[1-9][0-9]*)$")
_Loader.add_implicit_resolver(_INT_TAG, _PLAIN_DECIMAL, list("0123456789"))


def _construct_int(loader: yaml.SafeLoader, node: yaml.ScalarNode):
    """An int only from plain decimal, even under an explicit `!!int` tag; any other form stays text as typed."""
    text = loader.construct_scalar(node)
    return int(text) if _PLAIN_DECIMAL.match(text) else text


_Loader.add_constructor(_INT_TAG, _construct_int)


def _as_text(value):
    """A bare whole number (`key: 250000`, how a figure is naturally typed) reads as its digits; anything else unchanged.
    `_Loader` makes an int only from plain decimal, so the digits are the ones typed. bool is an int in Python, not a figure."""
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    return value


def load() -> dict[str, str]:
    """The private answers. Raises PrivateAnswersMissing when the file is absent and PrivateAnswersError when unusable."""
    where = path()
    try:
        text = where.read_text(encoding="utf-8")
    except FileNotFoundError:
        raise PrivateAnswersMissing(f"{where} is missing") from None
    except OSError as exc:
        raise PrivateAnswersError(f"cannot read {where}: {exc.strerror or exc}") from None
    try:
        data = yaml.load(text, Loader=_Loader)  # noqa: S506  (a SafeLoader subclass)
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        position = f" at line {mark.line + 1}, column {mark.column + 1}" if mark else ""
        # The parser's own text quotes the offending source line, which can be the figure: position only.
        raise PrivateAnswersError(f"{where}: invalid YAML{position}") from None
    if not isinstance(data, dict) or not data:
        raise _shape_error(where)
    data = {key: _as_text(value) for key, value in data.items()}
    if not all(isinstance(key, str) and isinstance(value, str) for key, value in data.items()):
        raise _shape_error(where)
    return data


def load_or_empty() -> dict[str, str]:
    """For callers that fail soft: {} when the file is absent. A file that exists but is unusable still raises."""
    try:
        return load()
    except PrivateAnswersMissing:
        return {}


def declined(held: dict[str, str], key: str) -> bool:
    """True when `held` records that the person has no figure for bank entry `key`. A figure under the key itself outranks it."""
    return held.get(DECLINED_PREFIX + key) == DECLINED_VALUE


def without_declined(held: dict[str, str], key: str) -> dict[str, str]:
    return {name: value for name, value in held.items() if name != DECLINED_PREFIX + key}


def save(mapping: dict[str, str]) -> Path:
    """Write the mapping: folder 0700, file 0600, a temp file beside it, fsync, then an atomic replace."""
    if not isinstance(mapping, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in mapping.items()):
        raise PrivateAnswersError("private answers must map bank key to a text value; nothing written")
    where = path()
    where.parent.mkdir(mode=FOLDER_MODE, parents=True, exist_ok=True)
    if where.parent.name == FOLDER:  # like the pairing token's folder; a $JF_PRIVATE_ANSWERS folder of another name is not ours to chmod
        where.parent.chmod(FOLDER_MODE)
    text = yaml.safe_dump(mapping, sort_keys=True, allow_unicode=True, default_flow_style=False)
    fd, name = tempfile.mkstemp(dir=where.parent, prefix=f".{where.name}.", suffix=".tmp")
    try:
        os.fchmod(fd, FILE_MODE)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, where)
    except BaseException:
        with contextlib.suppress(OSError):
            Path(name).unlink()
        raise
    return where
