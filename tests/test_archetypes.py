"""Archetypes are the folders under profile/resumes/archetypes (phase 4 Task 5, spec 6.8a): the runner's tailor allowlist and the hook
read the same list, so a template copy tailors from its own archetypes and nothing else widens the run."""
from pathlib import Path

from jobfinder import archetypes, localdata
from tests import owner_data

REPO = Path(__file__).resolve().parent.parent


def _make(root: Path, *names: str) -> Path:
    base = root / "profile" / "resumes" / "archetypes"
    for name in names:
        (base / name).mkdir(parents=True)
    return base


def test_names_follow_the_folders_sorted(tmp_path):
    _make(tmp_path, "platform", "research-lab")
    assert archetypes.names(tmp_path) == ("platform", "research-lab")


def test_odd_names_files_and_symlinks_are_ignored(tmp_path):
    base = _make(tmp_path, "good", "Bad", "a b", "-lead", "x" * 42)
    (base / "notes.md").write_text("x")
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    (base / "linked").symlink_to(outside)
    assert archetypes.names(tmp_path) == ("good",)


def test_no_folder_means_no_archetypes(tmp_path):
    assert archetypes.names(tmp_path) == ()


def test_a_profile_with_four_archetype_folders_lists_all_four_sorted(tmp_path):
    """A fake profile stands in for the owner's: the real folder names are the person's own and never ship."""
    _make(tmp_path, "storefront", "bridge-builder", "field-ops", "analytics-lead")
    assert archetypes.names(tmp_path) == ("analytics-lead", "bridge-builder", "field-ops", "storefront")


def test_local_data_owner_block_carries_archetypes_and_the_master_folder(tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "owner.yaml").write_text("display_name: Pat Doe\nfile_stem: Pat-Doe\nmaster_resume_dir: profile/resumes/main\n")
    _make(tmp_path, "platform")
    block = localdata._owner(tmp_path)
    assert block["archetypes"] == ["platform"] and block["master_resume_dir"] == "profile/resumes/main"


@owner_data.requires("profile/resumes/archetypes")
def test_engine_code_names_no_archetype():
    """The archetype names are the person's own folders: neither the hook nor the manager's run config may spell them out."""
    for path in (REPO / "scripts" / "hooks" / "runner_bash_guard.py", REPO / "local" / "lib" / "runner-config.ts"):
        text = path.read_text(encoding="utf-8")
        assert [name for name in archetypes.names(REPO) if f'"{name}"' in text] == [], path.name
