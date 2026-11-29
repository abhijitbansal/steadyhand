"""profile/owner.yaml: the per-person identity file (Steadyhand phase 1, Task 1)."""
import json
from pathlib import Path

import pytest

from jobfinder import cli, owner
from jobfinder.store import TrackerError

REPO = Path(__file__).resolve().parent.parent
EXAMPLE = REPO / "examples" / "workspace"
SHOW_KEYS = {"display_name", "file_stem", "site_url", "show_credit", "current_employer", "master_resume_dir"}

VALID = """display_name: Jordan Example
file_stem: Jordan-Example
contact_email: jordan@example.com
site_url: null
github_handle: null
pronouns: null
current_employer: false
master_resume_dir: profile/resumes/master
show_credit: true
"""


def write_owner(root: Path, text: str) -> Path:
    (root / "profile").mkdir(parents=True, exist_ok=True)
    path = root / "profile" / "owner.yaml"
    path.write_text(text, encoding="utf-8")
    return path


def test_owner_loads_example():
    loaded = owner.load(EXAMPLE)
    assert loaded.file_stem == "Jordan-Example"
    assert loaded.display_name == "Jordan Example"
    assert loaded.site_url is None


def test_owner_loads_defaults(tmp_path):
    write_owner(tmp_path, "display_name: Sam Q\nfile_stem: Sam-Q\n")
    loaded = owner.load(tmp_path)
    assert loaded.master_resume_dir == Path("profile/resumes/master")
    assert loaded.show_credit is True
    assert loaded.current_employer is False
    assert loaded.pronouns is None


@pytest.mark.parametrize("stem", ["../x", "a b", "Jörg-Ä", "A.*", "", "A" * 61, "lower-case", "A--B"])
def test_owner_file_stem_rejected(tmp_path, stem):
    write_owner(tmp_path, VALID.replace("file_stem: Jordan-Example", f"file_stem: {json.dumps(stem)}"))
    with pytest.raises(TrackerError, match="file_stem"):
        owner.load(tmp_path)


def test_owner_missing_file(tmp_path):
    assert owner.load_or_none(tmp_path) is None
    with pytest.raises(TrackerError, match="profile/owner.yaml"):
        owner.load(tmp_path)


@pytest.mark.parametrize("url", ["http://x.example", "https://x.example/path", "ftp://x.example", "https://"])
def test_owner_site_url_rejected(tmp_path, url):
    write_owner(tmp_path, VALID.replace("site_url: null", f"site_url: {url}"))
    with pytest.raises(TrackerError, match="site_url"):
        owner.load(tmp_path)


def test_owner_site_url_accepted(tmp_path):
    write_owner(tmp_path, VALID.replace("site_url: null", "site_url: https://cases.example.com"))
    assert owner.load(tmp_path).site_url == "https://cases.example.com"


def test_owner_website_and_linkedin_default_to_none(tmp_path):
    write_owner(tmp_path, VALID)
    loaded = owner.load(tmp_path)
    assert loaded.website is None and loaded.linkedin is None


def test_owner_website_and_linkedin_accepted_as_written(tmp_path):
    """A path is allowed (a LinkedIn profile has one) and nothing is normalised: the pages show what the owner typed."""
    text = VALID + "website: https://jordan.example.com\nlinkedin: https://linkedin.com/in/jordan-example\n"
    write_owner(tmp_path, text)
    loaded = owner.load(tmp_path)
    assert loaded.website == "https://jordan.example.com"
    assert loaded.linkedin == "https://linkedin.com/in/jordan-example"


@pytest.mark.parametrize("key", ["website", "linkedin"])
@pytest.mark.parametrize("url", ["http://x.example", "javascript:alert(1)", "https://", "https://x.example/a b", "x.example",
                                 "https://x.example/" + "a" * 200, "5", "https://x.example/\"quote", "https://x.example/<tag>"])
def test_owner_website_and_linkedin_rejected(tmp_path, key, url):
    write_owner(tmp_path, VALID + f"{key}: {json.dumps(url)}\n")
    with pytest.raises(TrackerError, match=key):
        owner.load(tmp_path)


@pytest.mark.parametrize("key", ["website", "linkedin"])
def test_owner_website_and_linkedin_must_be_text(tmp_path, key):
    write_owner(tmp_path, VALID + f"{key}: 5\n")
    with pytest.raises(TrackerError, match=key):
        owner.load(tmp_path)


def test_owner_website_may_be_exactly_200_characters(tmp_path):
    url = "https://x.example/" + "a" * (200 - len("https://x.example/"))
    write_owner(tmp_path, VALID + f"website: {url}\n")
    assert owner.load(tmp_path).website == url


@pytest.mark.parametrize("path", [EXAMPLE, REPO / "examples" / "starter"])
def test_example_owner_files_name_the_new_fields(path):
    """Both example files list `website` and `linkedin` (fictional in the workspace, null in the starter) so a person sees the keys."""
    text = (path / "profile" / "owner.yaml").read_text(encoding="utf-8")
    assert "\nwebsite:" in text and "\nlinkedin:" in text
    loaded = owner.load(path)
    assert (loaded.website is None) == (loaded.linkedin is None)


@pytest.mark.parametrize("value", ["/abs/path", "profile/../tracker", "tracker/jobs", "profile/resumes"])
def test_owner_master_dir_rejected(tmp_path, value):
    write_owner(tmp_path, VALID.replace("master_resume_dir: profile/resumes/master", f"master_resume_dir: {value}"))
    with pytest.raises(TrackerError, match="master_resume_dir"):
        owner.load(tmp_path)


@pytest.mark.parametrize("value", ["profile/resumes/archetypes", "profile/resumes/Master", "profile/resumes/my resume", "profile/resumes/a*",
                                   "profile/resumes/-x", "profile/resumes/x_y", "profile/resumes/" + "a" * 42, "profile/resumes/a,b",
                                   "profile/resumes/(x)"])
def test_owner_master_dir_must_pass_the_rule_the_local_manager_applies(tmp_path, value):
    """Final review B-F3: local/lib/runner-config.ts refuses these (^profile/resumes/[a-z0-9][a-z0-9-]{0,40}$, never `archetypes`) with only
    "Claude could not be started"; jf validate must say so up front."""
    write_owner(tmp_path, VALID.replace("master_resume_dir: profile/resumes/master", f"master_resume_dir: {json.dumps(value)}"))
    assert any("master_resume_dir" in e for e in owner.validate_errors(tmp_path))
    with pytest.raises(TrackerError, match="master_resume_dir"):
        owner.load(tmp_path)


@pytest.mark.parametrize("value", ["profile/resumes/master", "profile/resumes/master-exec", "profile/resumes/2026-main",
                                   "profile/resumes/" + "a" * 41])
def test_owner_master_dir_accepts_the_manager_rule(tmp_path, value):
    write_owner(tmp_path, VALID.replace("master_resume_dir: profile/resumes/master", f"master_resume_dir: {value}"))
    assert owner.load(tmp_path).master_resume_dir == Path(value)


@pytest.mark.parametrize("address", ["a@b.com?bcc=x@y.com", "a@b.com&body=hi", "a@b.com#x", "a b@c.com", "mailto:a@b.com", "a@b", "a@b.com, c@d.com",
                                     "<a@b.com>", "@b.com", "a@@b.com", "a@b.com\nb@c.com", "a@b.c", "x" * 250 + "@b.com", "a@b.com:25"])
def test_owner_contact_email_must_be_one_plain_address(tmp_path, address):
    """Final review C finding 11 (site/lib/contact.ts): the pages put it in `mailto:`, so `?bcc=`, `&body=`, `#`, spaces and `:` are refused here."""
    write_owner(tmp_path, VALID.replace("contact_email: jordan@example.com", f"contact_email: {json.dumps(address)}"))
    assert any("contact_email" in e for e in owner.validate_errors(tmp_path))
    with pytest.raises(TrackerError, match="contact_email"):
        owner.load(tmp_path)


@pytest.mark.parametrize("address", ["jordan@example.com", "first.last+tag@sub.example.co.uk", "j_o-r@dan.example.io"])
def test_owner_contact_email_accepts_a_plain_address(tmp_path, address):
    write_owner(tmp_path, VALID.replace("contact_email: jordan@example.com", f"contact_email: {address}"))
    assert owner.load(tmp_path).contact_email == address


@pytest.mark.parametrize("text", ["- a list\n", "display_name: X\n", "display_name: X\nfile_stem: X\nextra_key: 1\n"])
def test_owner_shape_rejected(tmp_path, text):
    write_owner(tmp_path, text)
    with pytest.raises(TrackerError, match="profile/owner.yaml"):
        owner.load(tmp_path)


def test_owner_globs_escape_stem():
    o = owner.load(EXAMPLE)
    assert owner.resume_glob(o) == "Jordan-Example-Resume-*.pdf"
    assert owner.cover_glob(o) == "Jordan-Example-Cover-Letter-*.pdf"
    pattern = owner.output_name_re(o)
    assert pattern.match("Jordan-Example-Resume-Acme.pdf")
    assert pattern.match("Jordan-Example-Cover-Letter-Acme.txt")
    assert not pattern.match("Other-Person-Resume-Acme.pdf")


def test_owner_show_json_fields(capsys):
    assert cli.main(["--root", str(EXAMPLE), "owner", "show", "--json"]) == 0
    shown = json.loads(capsys.readouterr().out)
    assert set(shown) == SHOW_KEYS
    assert shown["file_stem"] == "Jordan-Example"
    assert shown["master_resume_dir"] == "profile/resumes/master-exec"


def test_owner_show_missing_exits_2(tmp_path, capsys):
    assert cli.main(["--root", str(tmp_path), "owner", "show", "--json"]) == 2
    assert "profile/owner.yaml" in capsys.readouterr().err


def test_validate_reports_bad_owner(tmp_path):
    write_owner(tmp_path, VALID.replace("file_stem: Jordan-Example", "file_stem: bad stem"))
    assert any("file_stem" in e for e in owner.validate_errors(tmp_path))


def test_validate_quiet_without_owner_file(tmp_path):
    assert owner.validate_errors(tmp_path) == []


def test_validate_does_not_ask_for_the_optional_private_notes_file(tmp_path, monkeypatch):
    """Spec 6.9: the private notes file is optional for every copy, so a missing one is no warning (the never-read rule stays)."""
    from jobfinder import validate

    monkeypatch.delenv("CI", raising=False)
    (tmp_path / "profile").mkdir()
    assert not any("your own backup" in w for w in validate.validate_warnings(tmp_path))


# ---- phase 1 review minors (phase 2 Task 3) ----

def _parsed(extra: str = "", stem: str = "Jordan-Example"):
    import yaml
    return owner.parse(yaml.safe_load(VALID.replace("file_stem: Jordan-Example", f"file_stem: {stem}") + extra))


def test_owner_rejects_non_string_keys():
    """L3: a YAML key such as `1:` beside string keys gave a TypeError from sorted(); it must name the file and the key."""
    with pytest.raises(TrackerError) as info:
        _parsed("1: x\nzz: y\n")
    assert "profile/owner.yaml" in str(info.value) and "key" in str(info.value)


@pytest.mark.parametrize("stem", ["Jordan-Resume", "Cover-Jordan", "Jordan-Letter", "Jordan-resume"])
def test_file_stem_rejects_resume_cover_letter_parts(stem):
    """L4: a stem part Resume, Cover or Letter makes the resume and cover file names ambiguous."""
    with pytest.raises(TrackerError, match="file_stem"):
        _parsed(stem=stem)


def test_file_stem_max_is_50():
    """L5: the site cuts download-name parts at 50 characters, so a longer stem would not survive whole."""
    assert owner.MAX_STEM == 50
    with pytest.raises(TrackerError, match="file_stem"):
        _parsed(stem="Jordan-" + "A" * 44)
    assert _parsed(stem="Jordan-" + "A" * 43).file_stem.endswith("A")


def test_example_workspace_has_an_employer_file():
    """L10: the example shows the employer block format with a fictional employer."""
    from jobfinder import employer

    block = employer.load(EXAMPLE / "profile" / "employer.json")
    assert block is not None and block.name == "Vandelay Industries" and block.outreach_cleared is False
