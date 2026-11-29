"""`jf extension status`: whether extension/ is current and whether Chrome has loaded it from this folder.

Read-only apart from a `git fetch origin`. From Chrome's profile settings it reads one entry, the pinned extension id's, and nothing
else leaves this module: no other extension, setting or profile data. The answer is as of Chrome's last save, which can lag a few
seconds, and it cannot see pairing, which lives in the extension's own storage.

Chrome keeps no record of what it loaded. Measured 2026-11-04 on Chrome for macOS: pressing Reload on an unpacked extension leaves
`last_update_time` unchanged. So a file newer than that time is advice to press Reload and never changes the exit code.
"""
from __future__ import annotations

import json
import sys
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

from .localbranch import FETCH_TIMEOUT_SECONDS, _git, _ref_exists

CHROME_DATA_DIRS = {"darwin": "Library/Application Support/Google/Chrome", "linux": ".config/google-chrome"}
PREFERENCE_FILES = ("Secure Preferences", "Preferences")
LOADED_PATHS = ("manifest.json", "src", "icons")  # what Chrome reads; tests, docs and package files do not change the running extension
WEBKIT_EPOCH_OFFSET_SECONDS = 11_644_473_600  # Chrome's times are microseconds since 1601
ORIGIN_MAIN = "origin/main"
ORIGIN_MAIN_REF = "refs/remotes/origin/main"  # the full name: a local branch called origin/main would win over the short one
STATE_ORDER = ("installed", "disabled", "other-folder", "unreadable", "not-installed")
CANNOT_TELL = {"unreadable", "unknown"}
EXTENSIONS_PAGE = "chrome://extensions"


def chrome_data_dir() -> Path | None:
    relative = CHROME_DATA_DIRS.get(sys.platform)
    return Path.home() / relative if relative else None


def _profile_dirs(data_dir: Path) -> list[Path]:
    try:
        children = list(data_dir.iterdir())
    except FileNotFoundError:
        return []
    return sorted(p for p in children if p.is_dir() and (p.name == "Default" or p.name.startswith("Profile ")))


def _settings_of(document: object) -> dict | None:
    """The `extensions.settings` mapping. A missing block is an empty one (Chrome's `Preferences` has none); a wrong shape is None."""
    if not isinstance(document, dict):
        return None
    extensions = document.get("extensions", {})
    settings = extensions.get("settings", {}) if isinstance(extensions, dict) else None
    return settings if isinstance(settings, dict) else None


def _read_entry(profile: Path, ext_id: str) -> tuple[dict | None, bool]:
    """The pinned id's entry in one profile, and whether a settings file could not be read."""
    unreadable = False
    for name in PREFERENCE_FILES:
        try:
            document = json.loads((profile / name).read_text(encoding="utf-8"))
        except FileNotFoundError:
            continue
        except (OSError, ValueError, RecursionError):
            unreadable = True
            continue
        settings = _settings_of(document)
        if settings is None:
            unreadable = True
        elif ext_id in settings:
            if isinstance(settings[ext_id], dict):
                return settings[ext_id], False
            unreadable = True
    return None, unreadable


def _loaded_epoch(entry: dict) -> float | None:
    try:
        microseconds = int(entry.get("last_update_time"))
        return microseconds / 1_000_000 - WEBKIT_EPOCH_OFFSET_SECONDS if microseconds > 0 else None
    except (TypeError, ValueError, OverflowError):
        return None


def _utc_text(epoch: float | None) -> str | None:
    if epoch is None:
        return None
    try:
        return datetime.fromtimestamp(epoch, UTC).strftime("%Y-%m-%d %H:%M UTC")
    except (OSError, OverflowError, ValueError):
        return None


def _row_state(entry: dict | None, unreadable: bool, ext_path: Path) -> str:
    if entry is None:
        return "unreadable" if unreadable else "not-installed"
    if not isinstance(entry.get("path"), str):
        return "unreadable"
    try:
        same_folder = Path(entry["path"]).resolve() == ext_path.resolve()
    except (OSError, ValueError, RuntimeError):
        return "unreadable"
    if not same_folder:
        return "other-folder"
    return "disabled" if entry.get("disable_reasons") else "installed"


def _newest_mtime(ext_path: Path) -> float | None:
    newest = None
    for relative in LOADED_PATHS:
        root = ext_path / relative
        for path in ([root] if root.is_file() else root.rglob("*")):
            try:
                if path.is_file():
                    mtime = path.stat().st_mtime
                    newest = mtime if newest is None else max(newest, mtime)
            except OSError:
                continue
    return newest


def chrome_status(data_dir: Path, ext_path: Path, ext_id: str) -> dict:
    try:
        folders = _profile_dirs(data_dir)
    except OSError:
        return {"state": "unreadable", "profiles": [], "reload_advised": False, "site_access_on_click": None}
    rows, loaded_entry = [], None
    for folder in folders:
        entry, unreadable = _read_entry(folder, ext_id)
        state = _row_state(entry, unreadable, ext_path)
        known = entry or {}
        rows.append({"profile": folder.name, "state": state, "path": known["path"] if state == "other-folder" else None,
                     "loaded_at": _utc_text(_loaded_epoch(known))})
        if state == "installed" and loaded_entry is None:
            loaded_entry = known
    states = {row["state"] for row in rows}
    loaded = _loaded_epoch(loaded_entry) if loaded_entry else None
    newest = _newest_mtime(ext_path)
    withheld = loaded_entry.get("withholding_permissions") if loaded_entry else None
    return {
        "state": next((s for s in STATE_ORDER if s in states), "not-installed"),
        "profiles": rows,
        "reload_advised": loaded is not None and newest is not None and newest > loaded,
        "site_access_on_click": withheld if isinstance(withheld, bool) else None,
    }


def code_status(repo: Path, fetch: bool) -> dict:
    fetched = fetch and _git(repo, "fetch", "origin", "--quiet", timeout=FETCH_TIMEOUT_SECONDS).returncode == 0
    unknown = {"state": "unknown", "differing_files": 0, "fetched": fetched}
    if not _ref_exists(repo, ORIGIN_MAIN_REF):
        return unknown
    paths = [f"extension/{relative}" for relative in LOADED_PATHS]
    changed = _git(repo, "diff", "--name-only", ORIGIN_MAIN_REF, "--", *paths)
    untracked = _git(repo, "ls-files", "--others", "--exclude-standard", "--", *paths)  # Chrome loads these too
    if changed.returncode != 0 or untracked.returncode != 0:
        return unknown
    count = len(set(changed.stdout.splitlines()) | set(untracked.stdout.splitlines()))
    return {"state": "differs" if count else "latest", "differing_files": count, "fetched": fetched}


def _next_steps(chrome: dict, code: dict, pinned_ok: bool, ext_path: str, install_steps: Sequence[str]) -> list[str]:
    steps: list[str] = []
    if not pinned_ok:
        steps.append("Stop: the id from the manifest key does not match local/lib/extension-id.ts, so the manager would refuse this extension.")
    if code["state"] == "differs":
        steps.append(f"Unless these are your own edits, merge {ORIGIN_MAIN} into this branch or start a new session branch, then press Reload on the extension's card.")
    state = chrome["state"]
    if state == "not-installed":
        steps += install_steps
    elif state == "other-folder":
        steps.append(f"If you meant to use this folder, remove the loaded copy at {EXTENSIONS_PAGE}, click Load unpacked, choose {ext_path} and pair again.")
    elif state == "disabled":
        steps.append(f"Turn the extension on at {EXTENSIONS_PAGE}.")
    return steps


def _notes(chrome: dict, code: dict) -> list[str]:
    notes = []
    if not code["fetched"]:
        notes.append(f"compared with the last fetch of {ORIGIN_MAIN}, not a new one")
    if chrome["reload_advised"]:
        notes.append("extension files changed after Chrome's recorded load: press Reload on the extension's card if you have not since. "
                     "Chrome does not record a Reload, so this note stays afterwards")
    if chrome["site_access_on_click"] is False:
        notes.append("site access does not look like On click: set it on the extension's details page")
    notes.append("Chrome's saved settings can lag a few seconds")
    notes.append("pairing is not checked here: the panel header says Connected when it is paired")
    return notes


def _verdict(chrome_state: str, code_state: str, steps: Sequence[str]) -> str:
    if chrome_state in CANNOT_TELL:
        return "cannot-tell"
    if steps:
        return "action-needed"
    return "cannot-tell" if code_state == "unknown" else "ready"


def report(info: dict, repo: Path, fetch: bool, install_steps: Sequence[str]) -> dict:
    ext_path = Path(info["path"])
    data_dir = chrome_data_dir()
    chrome = chrome_status(data_dir, ext_path, info["id"]) if data_dir else {"state": "unknown", "profiles": [], "reload_advised": False, "site_access_on_click": None}
    code = code_status(repo, fetch)
    steps = _next_steps(chrome, code, info["pinned_id_matches"], info["path"], install_steps)
    verdict = _verdict(chrome["state"], code["state"], steps)
    return {"verdict": verdict, "path": info["path"], "id": info["id"], "version": info["version"], "code": code, "chrome": chrome,
            "notes": _notes(chrome, code), "next": steps}


CHROME_TEXT = {
    "installed": "installed from this folder, enabled",
    "disabled": "installed from this folder, turned off",
    "other-folder": "installed from another folder",
    "not-installed": "not installed",
    "unreadable": "could not read Chrome's settings, so this cannot say",
    "unknown": "Chrome's settings folder is not known on this platform, so this cannot say",
}


def _code_text(code: dict) -> str:
    if code["state"] == "latest":
        return f"latest: matches {ORIGIN_MAIN}. There is no build step: Chrome loads this folder as it is"
    if code["state"] == "differs":
        count = code["differing_files"]
        return f"differs from {ORIGIN_MAIN} in {count} file{'' if count == 1 else 's'} Chrome loads"
    return f"could not compare with {ORIGIN_MAIN}"


def _profile_text(row: dict) -> str:
    parts = [f"  {row['profile']}: {CHROME_TEXT[row['state']]}"]
    if row["path"]:
        parts.append("(" + "".join(c for c in row["path"] if c.isprintable()) + ")")  # a value from Chrome's file, so no terminal escapes
    if row["loaded_at"]:
        parts.append(f"(loaded or installed {row['loaded_at']})")
    return " ".join(parts)


def render(data: dict) -> str:
    lines = [f"extension folder: {data['path']}", f"extension id: {data['id']}", f"version: {data['version']}", f"code: {_code_text(data['code'])}",
             f"chrome: {CHROME_TEXT[data['chrome']['state']]}"]
    lines += [_profile_text(row) for row in data["chrome"]["profiles"]]
    lines.append(f"verdict: {data['verdict']}")
    lines += [f"note: {note}" for note in data["notes"]]
    if data["next"]:
        lines.append("next:")
        lines += [f"  {n}. {step}" for n, step in enumerate(data["next"], 1)]
    return "\n".join(lines)
