"""template/manifest.yaml: which paths the Steadyhand template ships and which never leave this repository.

The export (`jf template export`), the owner scans and `jf upstream sync` read this one list, so they cannot disagree.
A path ships when it matches an include and no exclude. Globs: `**` crosses folders, `*` and `?` stay in one folder.
"""
from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

MANIFEST = Path("template") / "manifest.yaml"
OVERLAY = "template/overlay"


@lru_cache(maxsize=512)
def _compile(glob: str) -> re.Pattern:
    out, index = [], 0
    while index < len(glob):
        if glob.startswith("**/", index):
            out.append("(?:.*/)?")
            index += 3
        elif glob.startswith("**", index):
            out.append(".*")
            index += 2
        elif glob[index] == "*":
            out.append("[^/]*")
            index += 1
        elif glob[index] == "?":
            out.append("[^/]")
            index += 1
        else:
            out.append(re.escape(glob[index]))
            index += 1
    return re.compile("".join(out) + r"\Z")


def _matches(globs: tuple[str, ...], path: str) -> bool:
    return any(_compile(glob).match(path) for glob in globs)


@dataclass(frozen=True)
class Manifest:
    include: tuple[str, ...]
    exclude: tuple[str, ...]

    def ships(self, path: str) -> bool:
        return _matches(self.include, path) and not _matches(self.exclude, path)

    def never_ships(self, path: str) -> bool:
        return _matches(self.exclude, path)


def load(root: Path) -> Manifest:
    data = yaml.safe_load((Path(root) / MANIFEST).read_text(encoding="utf-8")) or {}
    include, exclude = data.get("include") or [], data.get("exclude") or []
    if not all(isinstance(g, str) and g for g in [*include, *exclude]):
        raise ValueError(f"{MANIFEST}: include and exclude must be lists of globs")
    return Manifest(tuple(include), tuple(exclude))


def tracked_files(root: Path) -> list[str]:
    done = subprocess.run(["git", "ls-files", "-z"], cwd=root, capture_output=True, check=True)
    return sorted(name for name in done.stdout.decode("utf-8").split("\0") if name)


def exported_files(root: Path) -> list[str]:
    """Tracked files that ship (committed content only: an untracked note under an included path never publishes)."""
    manifest = load(root)
    return [path for path in tracked_files(root) if manifest.ships(path)]


def overlay_files(root: Path) -> list[str]:
    """Overlay files as their target paths (template/overlay/README.md ships as README.md)."""
    prefix = OVERLAY + "/"
    return [path[len(prefix):] for path in tracked_files(root) if path.startswith(prefix)]
