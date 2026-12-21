"""One version everywhere: `pyproject.toml` holds it, and the changelog, the README, the extension and the lock files repeat it. A release that misses one fails here."""
import json
import re
import tomllib
from datetime import date
from pathlib import Path

import pytest

from jobfinder import cli, version

REPO = Path(__file__).resolve().parents[1]
CURRENT = version.current()
RELEASE = re.compile(r"^## (\d+\.\d+\.\d+)(?: \((?:alpha|beta)\))?, (\d{4}-\d{2}-\d{2}): \S.*$")


def _read(name):
    return (REPO / name).read_text(encoding="utf-8")


def _headings():
    return [line for line in _read("CHANGELOG.md").splitlines() if line.startswith("## ")]


def _releases():
    """(version, date) of each released entry, in file order."""
    return [match.groups() for match in map(RELEASE.match, _headings()) if match]


def test_the_top_release_in_the_changelog_is_the_current_version():
    assert _releases()[0][0] == CURRENT


def test_every_changelog_heading_is_a_release_or_one_unreleased_block_at_the_top():
    odd = [line for line in _headings() if not RELEASE.match(line)]
    assert odd in ([], ["## Unreleased"]), f"write a heading as `## <version>, <yyyy-mm-dd>: <summary>` or `## Unreleased`: {odd}"
    if odd:
        assert _headings()[0] == "## Unreleased"


def test_releases_are_newest_first():
    numbers = [tuple(map(int, number.split("."))) for number, _day in _releases()]
    days = [date.fromisoformat(day) for _number, day in _releases()]
    assert numbers == sorted(set(numbers), reverse=True)
    assert days == sorted(days, reverse=True)


def test_the_readme_names_the_version_in_its_badge_and_in_whats_new_and_links_the_changelog():
    readme = _read("README.md")
    assert re.findall(r"badge/version-(.+?)-informational", readme) == [CURRENT]
    assert f"![Version {CURRENT}]" in readme
    news = re.search(r"^## What's new in (\S+)\n(.*?)^## ", readme, re.MULTILINE | re.DOTALL)
    assert news and news[1] == CURRENT
    assert "(CHANGELOG.md)" in news[2]


@pytest.mark.parametrize("name", ["extension/manifest.json", "extension/package.json", "extension/package-lock.json"])
def test_the_extension_carries_the_version(name):
    body = json.loads(_read(name))
    assert body["version"] == CURRENT
    assert body.get("packages", {}).get("", body)["version"] == CURRENT


def test_the_python_lock_file_carries_the_version():
    packages = tomllib.loads(_read("uv.lock"))["package"]
    assert [p["version"] for p in packages if p["name"] == "jobfinder"] == [CURRENT]


def test_jf_version_prints_it(capsys):
    with pytest.raises(SystemExit) as stop:
        cli.main(["--version"])
    assert stop.value.code == 0
    assert capsys.readouterr().out.strip() == f"Steadyhand {CURRENT}"
