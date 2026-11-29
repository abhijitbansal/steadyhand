"""Small key/value store for last-run markers (e.g. the last /jf-check-email date)."""
from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path


def _path(root: Path) -> Path:
    return root / "tracker" / "state.json"


def _load(root: Path) -> dict:
    path = _path(root)
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"tracker/state.json is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("tracker/state.json is not valid JSON: expected an object")
    return data


def get(root: Path, key: str) -> str | None:
    return _load(root).get(key)


def put(root: Path, key: str, value: str) -> None:
    data = {**_load(root), key: value}
    path = _path(root)
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".state-", suffix=".tmp")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as tmp:
            tmp.write(json.dumps(data, indent=2, sort_keys=True) + "\n")
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise
