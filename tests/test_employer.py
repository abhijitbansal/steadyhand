"""The one current-employer predicate, configured in profile/employer.json (phase 1, Task 5). Every case of the old
single-employer predicate, renamed to the fictional employer Vandelay (tests/fixtures/employer/vandelay.json)."""
import json
import shutil
from pathlib import Path

import pytest

from jobfinder import cli, employer

FIXTURE = Path(__file__).parent / "fixtures" / "employer" / "vandelay.json"
E = employer.load(FIXTURE)

EMPLOYER = [
    "vandelay.com", "VANDELAY.COM", "Vandelay.Com", "mail.vandelay.com", "corp.eu.vandelay.com", "vandelay.com.", "vandelayindustries.example",
    "x.vandelayindustries.example", "mail.vandelay.example", "importers.vandelay.example", "vandelay.de", "vandelay.fr", "vandelay.it", "vandelay.es",
    "vandelay.eu", "mail.vandelay.de", "vandelay.co.uk", "vandelay.co.za", "vandelay.co.nz", "x.vandelay.co.uk", "vandelay.com.br", "vandelay.com.au",
    "vandelay.com.mx", "VANDELAY.CO.UK", "vandelay.ai", "vandelaylatex.com", "vandelay-latex.com", "mail.vandelaylatex.com", "vandelayindustries.com",
    "vandelay-industries.com", "VandelayLatex.COM", "vandelay.org", "vandelay.example", "vandelaylatex.example",
]
NOT_EMPLOYER = [
    "avandelay.com", "vandelay.com.example", "notvandelay.com", "acme.ai", "stanvandelay.edu", "oxvandelay.ac.uk", "vandelayfoundation.org", "vandelayham.edu",
    "vandelaysville.org", "x.vandelay.example.com", "vandelaylatexx.example", "vandelay.co.example", "latexware.example", "vandelayware.example", "",
]


@pytest.mark.parametrize("domain", EMPLOYER)
def test_employer_predicate_parity_caught(domain):
    assert employer.is_employer_domain(domain, E), domain
    assert employer.is_employer_address(f"someone@{domain}", E), domain


@pytest.mark.parametrize("domain", NOT_EMPLOYER)
def test_employer_predicate_parity_look_alikes_pass(domain):
    assert not employer.is_employer_domain(domain, E), domain


@pytest.mark.parametrize("domain", ["vandelay.com​", "glоbex.com", "ｇlobex.com", "café.example", "xn--vandelay.comé"])
def test_a_non_ascii_name_is_refused_even_without_a_config(domain):
    assert employer.is_employer_domain(domain, E)
    assert employer.is_employer_domain(domain, None)


@pytest.mark.parametrize("value", [None, 5, [], b"vandelay.com"])
def test_a_value_that_is_not_text_is_refused_even_without_a_config(value):
    for config in (E, None):
        assert employer.is_employer_domain(value, config)
        assert employer.is_employer_address(value, config)


def test_an_address_without_a_domain_is_refused():
    assert employer.is_employer_address("nobody", E)
    assert employer.is_employer_address("nobody", None)
    assert not employer.is_employer_address("jane@acme.ai", E)


@pytest.mark.parametrize("company", [
    "Vandelay", "vandelay", "VANDELAY", "Vandelay Latex", "Vandelay Industries", "Vandelay-Latex", "vandelay.latex", "Vandelaylatex", "Vandelay Imports",
    "VandelayLatex", "Vandelay Importers", "The Vandelay Co", "Acme Vandelay",
])
def test_a_company_word_in_a_company_name_is_caught(company):
    assert employer.mentions_employer(company, E), company


@pytest.mark.parametrize("company", ["Acme AI", "Stanvandelay", "Oxvandelay Dynamics", "Bradvandelay Labs", "Avandelayable AI", "Vandelayham Group",
                                     "Vandelayware Group", "", "Vandelay4x4"])
def test_a_company_that_only_contains_the_letters_is_not_caught(company):
    assert not employer.mentions_employer(company, E), company


def test_a_company_that_is_not_text_is_not_caught():
    assert not employer.mentions_employer(None, E)
    assert not employer.mentions_employer(5, E)


def test_employer_absent_no_block(tmp_path):
    assert employer.load(tmp_path / "employer.json") is None
    assert not employer.is_employer_domain("vandelay.com", None)
    assert not employer.mentions_employer("Vandelay", None)


@pytest.mark.parametrize("text", [
    "{not json", "[]", json.dumps({"name": "Vandelay"}),
    json.dumps({**json.loads(FIXTURE.read_text()), "domains": []}),
    json.dumps({**json.loads(FIXTURE.read_text()), "domains": ["glоbex.com"]}),
    json.dumps({**json.loads(FIXTURE.read_text()), "outreach_cleared": "no"}),
    json.dumps({**json.loads(FIXTURE.read_text()), "extra": 1}),
])
def test_employer_malformed_fails_closed(tmp_path, text):
    path = tmp_path / "employer.json"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(employer.EmployerConfigError, match="profile/employer.json"):
        employer.load(path)


def test_the_second_level_suffix_list_matches_the_shared_platforms_module():
    """employer.py must load by itself, so it keeps its own copy; the two must not drift."""
    from jobfinder import platforms
    assert employer._SECOND_LEVEL == platforms.SECOND_LEVEL


def _workspace(tmp_path, owner_text: str, employer_text: str | None) -> Path:
    (tmp_path / "profile").mkdir(parents=True)
    (tmp_path / "profile" / "owner.yaml").write_text(owner_text, encoding="utf-8")
    if employer_text is not None:
        (tmp_path / "profile" / "employer.json").write_text(employer_text, encoding="utf-8")
    return tmp_path


OWNER = "display_name: Jordan Example\nfile_stem: Jordan-Example\ncurrent_employer: {flag}\n"


def test_employer_check_valid_or_absent_and_not_required(tmp_path):
    root = _workspace(tmp_path / "a", OWNER.format(flag="false"), None)
    assert cli.main(["--root", str(root), "employer", "check"]) == 0
    root = _workspace(tmp_path / "b", OWNER.format(flag="true"), FIXTURE.read_text())
    assert cli.main(["--root", str(root), "employer", "check"]) == 0


def test_employer_required_missing_refuses(tmp_path, capsys):
    root = _workspace(tmp_path, OWNER.format(flag="true"), None)
    assert cli.main(["--root", str(root), "employer", "check"]) == 1
    assert "profile/employer.json" in capsys.readouterr().out
    from jobfinder import employer_cmd
    assert any("profile/employer.json" in e for e in employer_cmd.validate_errors(root))


def test_email_seeds_refuses_when_the_employer_block_is_required_but_missing(tmp_path):
    """Final review M2: the runner checks before a run, but `jf email-seeds` itself must not build a search without the block."""
    from jobfinder import email_seeds
    from jobfinder.store import TrackerError

    root = _workspace(tmp_path, OWNER.format(flag="true"), None)
    (root / "tracker" / "jobs" / "2026-10-10-acme-vp").mkdir(parents=True)
    (root / "tracker" / "jobs" / "2026-10-10-acme-vp" / "job.md").write_text("---\nid: 2026-10-10-acme-vp\ncompany: Acme\nurls: []\n---\n")
    with pytest.raises(TrackerError, match="profile/employer.json"):
        email_seeds.seeds(root, "2026-10-10-acme-vp")


def test_employer_check_invalid_file_exits_1_and_names_no_value(tmp_path, capsys):
    root = _workspace(tmp_path, OWNER.format(flag="false"), json.dumps({"name": "Vandelay"}))
    assert cli.main(["--root", str(root), "employer", "check"]) == 1
    out = capsys.readouterr().out
    assert "profile/employer.json" in out and "Vandelay" not in out
