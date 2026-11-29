"""Shared fixtures. Every test runs with its own private-answers file, so nothing here ever reads the owner's real one."""
import os
from pathlib import Path

import pytest
import yaml

from jobfinder import private_answers

# The fictional example workspace's comp figure (examples/workspace/private-answers.example.yaml).
EXAMPLE_COMP_KEY = "salary-expectation"
EXAMPLE_COMP_VALUE = "100000"
# Fictional pay floors (comp.floors()), the same as tests/fixtures/floors.answers.yaml: no engine file holds a real one.
TEST_FLOORS = {"_floor_pass": "180000", "_floor_review": "160000"}


def write_private_answers(path: Path, mapping: dict) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(mapping), encoding="utf-8")
    os.chmod(path, 0o600)
    return path


@pytest.fixture(autouse=True, scope="session")
def _private_answers_env(tmp_path_factory):
    """Point JF_PRIVATE_ANSWERS at a throwaway file holding the example workspace's fictional figure, for the whole session
    (module-scoped fixtures build their workspaces before any function-scoped fixture runs).

    Tests that need the file missing or different call `private_answers_file` or delenv/setenv themselves.
    """
    path = tmp_path_factory.mktemp("private") / "private-answers.yaml"
    write_private_answers(path, {EXAMPLE_COMP_KEY: EXAMPLE_COMP_VALUE, **TEST_FLOORS})
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv(private_answers.ENV_OVERRIDE, str(path))
        yield path


@pytest.fixture
def private_answers_file(tmp_path, monkeypatch):
    """Factory: write a private-answers file with `mapping` and point JF_PRIVATE_ANSWERS at it (None = leave it absent)."""

    def make(mapping: dict | None) -> Path:
        path = tmp_path / "private-config" / "jf-local" / "private-answers.yaml"
        if mapping is not None:
            write_private_answers(path, mapping)
        monkeypatch.setenv(private_answers.ENV_OVERRIDE, str(path))
        return path

    return make
