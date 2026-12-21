"""Read and write markdown files that start with a YAML frontmatter block."""
from __future__ import annotations

import os
import re
import secrets
import shutil
from dataclasses import dataclass
from pathlib import Path

import yaml

DELIMITER = "---"
_PATTERN = re.compile(r"\A---\n(.*?)^---[ \t]*(?:\n|\Z)(.*)\Z", re.DOTALL | re.MULTILINE)


# Every reason a tracker file can be unreadable; callers that skip bad files catch this.
class FrontmatterError(ValueError):
    """Raised when a file does not hold a valid frontmatter block."""


SKIPPABLE = (FrontmatterError, OSError, UnicodeDecodeError)
YAML_LINE_WIDTH = 4096


def one_line(exc: BaseException) -> str:
    """Exception text collapsed to one line, safe inside a bullet or a status line."""
    return " ".join(str(exc).split())


class _PlainDumper(yaml.SafeDumper):
    """Never emit &anchor / *alias markers: the files are hand-edited."""

    def ignore_aliases(self, data) -> bool:
        return True


@dataclass(frozen=True)
class Doc:
    meta: dict
    body: str = ""


def parse(text: str) -> Doc:
    normalized = text.replace("\r\n", "\n")
    match = _PATTERN.match(normalized)
    if not match:
        raise FrontmatterError("expected a '---' delimited YAML block at the top of the file")
    try:
        meta = yaml.safe_load(match.group(1)) or {}
    except (yaml.YAMLError, ValueError, TypeError) as exc:
        raise FrontmatterError(f"invalid YAML: {exc}") from exc
    if not isinstance(meta, dict):
        raise FrontmatterError("frontmatter must be a mapping of key: value pairs")
    return Doc(meta=meta, body=match.group(2))


def dump(doc: Doc) -> str:
    raw = yaml.dump(
        doc.meta, Dumper=_PlainDumper, sort_keys=False, allow_unicode=True,
        default_flow_style=False, width=YAML_LINE_WIDTH,
    )
    return f"{DELIMITER}\n{raw}{DELIMITER}\n{doc.body}"


def read(path: Path) -> Doc:
    return parse(path.read_text(encoding="utf-8"))


_TEMP_NAME = re.compile(r"^\.(?P<target>.+)\.(?P<pid>[0-9]{1,10})\.[0-9a-f]{8}\.tmp$")  # what `write` names its temp file


def _writer_gone(pid: int) -> bool:
    """True only when no process has this id. A live pid (even one reused since) or one that cannot be checked is not gone: a temp file is never taken from a writer that may be running."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except (PermissionError, OverflowError, OSError):
        return False
    return False


def leftover_temps(folder: Path, target: str | None = None) -> list[Path]:
    """The temp files of `write` in `folder` whose writer is gone (a kill between the write and the rename), sorted; only those of the file `target` when given."""
    found = []
    for path in sorted(folder.glob(".*.tmp")):
        match = _TEMP_NAME.match(path.name)
        if match and (target is None or match["target"] == target) and _writer_gone(int(match["pid"])):
            found.append(path)
    return found


def write(path: Path, doc: Doc) -> None:
    """Write a frontmatter file, whole or not at all."""
    write_whole(path, dump(doc))


def write_whole(path: Path, text: str) -> None:
    """Replace the file whole or not at all. Parallel tailor runs each run `jf update`, while another run's `jf validate` or `jf index` reads
    every job.md, so a truncate-then-write would show a reader half a file. The text goes to a temp file in the same folder and is renamed
    over the old one. The temp name is a dot file ending `.tmp` (git-ignored under tracker/, so a kill between the two steps leaves
    nothing the Commit page or `git add` picks up). A temp file a kill did leave is removed by the next write of that file and reported by `jf validate`
    (`leftover_temps`: only when its writer is gone)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    for stale in leftover_temps(path.parent, path.name):
        stale.unlink(missing_ok=True)  # a writer killed between its write and its rename left a full copy of this file (owner-only notes and history included)
    temp = path.with_name(f".{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        with open(temp, "x", encoding="utf-8") as handle:  # the umask decides the mode, as write_text did for a new file
            handle.write(text)
        try:
            shutil.copymode(path, temp)  # an existing file keeps its mode
        except FileNotFoundError:
            pass
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)  # gone after a rename; removes the temp file when the write or the rename failed
