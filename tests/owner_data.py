"""Tests that check the owner's own committed files (the bank, the criteria, the archetype resumes, the claims) skip in a copy
without them, such as a fresh Steadyhand template (scripts/engine_only_tests.py runs the suite that way). Behaviour tests never
use this: they build their own workspace from examples/workspace or a fixture."""
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]


def present(*paths: str) -> bool:
    return all((REPO / p).exists() for p in paths)


def requires(*paths: str):
    return pytest.mark.skipif(not present(*paths), reason=f"owner data absent ({', '.join(paths)}): a template copy has none")


# Phase 3: the hosted site ships in the template from phase 4, and template/overlay/ exists only in the private repository.
# Tests that read either skip where it is absent (the clean room runs the exported template), and run again as soon as it ships.
HAS_SITE = (REPO / "site").is_dir()
HAS_OVERLAY = (REPO / "template" / "overlay").is_dir()
requires_site = pytest.mark.skipif(not HAS_SITE, reason="site/ is not in this copy (the template ships it from phase 4)")
private_repo_only = pytest.mark.skipif(not HAS_OVERLAY, reason="template/overlay/ exists only in the private repository")


def owner_instance(*paths: str):
    """For a test that pins this repository's OWN content (its archetype names, its answer-bank entries, its resume count): it
    runs only in the private repository. `requires` alone is not enough, because a user's copy has those paths too (the starter
    creates them, `/jf-profile` adds to them) and holds different content, so the pin would fail their `uv run pytest`."""
    def decorate(fn):
        return private_repo_only(requires(*paths)(fn))
    return decorate
