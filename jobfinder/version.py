"""The Steadyhand version: `pyproject.toml` holds it, and tests/test_version.py keeps the changelog, the README and the extension in step."""
from __future__ import annotations

import tomllib
from pathlib import Path

PYPROJECT = Path(__file__).resolve().parents[1] / "pyproject.toml"


def current() -> str:
    """Read from the checkout, not from the installed package's metadata: that stays at the old number after an update until the next `uv sync`."""
    return tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))["project"]["version"]
