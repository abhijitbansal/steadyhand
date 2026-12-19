"""`jf template export --out DIR` (phase 3 Task 3, spec 6.5): an allowlisted, owner-free copy, fail-closed."""
import subprocess
from pathlib import Path

import pytest

from jobfinder import cli, template_export

MANIFEST = """include:
  - jobfinder/**
  - .agents/skills/**
  - .claude/skills/**
  - template/manifest.yaml
exclude:
  - profile/**
  - README.md
  - template/overlay/**
"""


def git(cwd, *args):
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t",
           "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "HOME": str(cwd)}
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, env=env)


def _chunk(kind: bytes, body: bytes) -> bytes:
    import struct
    import zlib
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


# A well-formed PNG with no text chunks: the gate unpacks PNGs, and one it cannot read is a finding.
_PNG = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", b"\x00" * 13) + _chunk(b"IEND", b"")


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "private"
    files = {
        "template/manifest.yaml": MANIFEST,
        "jobfinder/a.py": "VALUE = 1\n",
        ".agents/skills/jf-x/SKILL.md": "---\nname: jf-x\ndescription: x\n---\n",
        "profile/owner.yaml": "display_name: Quentin Marlowe\nfile_stem: Quentin-Marlowe\n",
        "README.md": "Private notes of Quentin.\n",
        "template/overlay/README.md": "# Steadyhand\n",
        "jobfinder/logo.png": None,
    }
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if text is None:
            path.write_bytes(_PNG)
        else:
            path.write_text(text)
    link = root / ".claude" / "skills" / "jf-x"
    link.parent.mkdir(parents=True)
    link.symlink_to("../../.agents/skills/jf-x")
    git(root, "init", "-q")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "init")
    return root


def test_a_clean_tree_exports_with_the_overlay(repo, tmp_path):
    out = tmp_path / "steadyhand"
    result = template_export.export(repo, out)
    assert result.findings == []
    assert (out / "README.md").read_text() == "# Steadyhand\n"
    assert (out / "jobfinder" / "a.py").is_file() and not (out / "profile").exists()
    assert not (out / "template" / "overlay").exists()
    assert (out / ".claude" / "skills" / "jf-x").is_symlink()
    assert result.binaries == ["jobfinder/logo.png"]


def test_a_planted_owner_term_fails_and_writes_nothing(repo, tmp_path, capsys):
    (repo / "jobfinder" / "a.py").write_text("AUTHOR = 'Quentin'\n")
    git(repo, "commit", "-qam", "plant")
    out = tmp_path / "steadyhand"
    assert cli.main(["--root", str(repo), "template", "export", "--out", str(out)]) == 1
    printed = capsys.readouterr()
    assert "jobfinder/a.py: owner 1" in printed.out and "nothing written" in printed.out
    assert "uentin" not in printed.out + printed.err
    assert not out.exists()
    assert [p.name for p in tmp_path.iterdir() if p.name.startswith(".steadyhand")] == []


def test_an_existing_non_empty_out_is_refused_and_untouched(repo, tmp_path, capsys):
    out = tmp_path / "busy"
    out.mkdir()
    (out / "mine.txt").write_text("keep")
    assert cli.main(["--root", str(repo), "template", "export", "--out", str(out)]) == 2
    assert [p.name for p in out.iterdir()] == ["mine.txt"]


def test_a_dirty_shipped_path_is_refused(repo, tmp_path, capsys):
    (repo / "jobfinder" / "a.py").write_text("VALUE = 2\n")
    assert cli.main(["--root", str(repo), "template", "export", "--out", str(tmp_path / "o")]) == 2
    assert "uncommitted" in capsys.readouterr().err


def test_an_untracked_file_under_a_shipped_path_never_ships(repo, tmp_path):
    (repo / "jobfinder" / "note.txt").write_text("scratch\n")
    out = tmp_path / "steadyhand"
    template_export.export(repo, out)
    assert not (out / "jobfinder" / "note.txt").exists()


def test_the_owners_plugin_trim_never_ships_but_the_rest_of_the_settings_do(repo, tmp_path):
    """`enabledPlugins` names plugins and marketplaces only the owner has installed: the owner keeps it, a copy never gets it."""
    import json
    settings = {"permissions": {"deny": ["Bash(git push --force*)"]},
                "enabledPlugins": {"some-plugin@owner-marketplace": False},
                "hooks": {"PreToolUse": []}}
    (repo / ".claude" / "settings.json").write_text(json.dumps(settings, indent=2) + "\n")
    (repo / "template" / "manifest.yaml").write_text(MANIFEST.replace("  - .claude/skills/**\n",
                                                                      "  - .claude/skills/**\n  - .claude/settings.json\n"))
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "settings")
    out = tmp_path / "steadyhand"
    assert template_export.export(repo, out).findings == []
    shipped = json.loads((out / ".claude" / "settings.json").read_text())
    assert "enabledPlugins" not in shipped
    assert shipped == {"permissions": {"deny": ["Bash(git push --force*)"]}, "hooks": {"PreToolUse": []}}
    assert list(shipped) == ["permissions", "hooks"]
    assert (out / ".claude" / "settings.json").read_text().endswith("}\n")


def test_stripping_the_settings_never_writes_outside_the_build_folder(tmp_path):
    """A tracked `.claude` symlink would point the settings write at a folder outside the build (review F22)."""
    import json
    outside = tmp_path / "outside"
    outside.mkdir()
    target = outside / "settings.json"
    target.write_text(json.dumps({"enabledPlugins": {"p@m": False}, "hooks": {}}))
    build = tmp_path / "build"
    build.mkdir()
    (build / ".claude").symlink_to(outside)
    with pytest.raises(ValueError, match="outside the build"):
        template_export._strip_personal_settings(build)
    assert json.loads(target.read_text()) == {"enabledPlugins": {"p@m": False}, "hooks": {}}
