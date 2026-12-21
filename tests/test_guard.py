import re
from pathlib import Path

import pytest
import yaml

from jobfinder import guard
from jobfinder.guard import check_outbound, load_config, load_terms

REPO_ROOT = Path(__file__).resolve().parent.parent
requires_owner_guard_config = pytest.mark.skipif(
    not (REPO_ROOT / "profile" / "guard-config.yaml").is_file(), reason="no profile/guard-config.yaml: owner data, absent in a template copy")

FACT_SHEET = "- Savings: $2M+ (...)\n- Budget: $7M+ incl. headcount\n"  # fictional figures


def test_clean_text_passes():
    assert check_outbound("Led a transformation with $2M+ in savings and a $7M+ budget.", FACT_SHEET) == []


def test_dollar_amount_not_in_fact_sheet_is_flagged():
    findings = check_outbound("Saved $5M across programs.", FACT_SHEET)
    assert findings == ["line 1: dollar amount not in fact sheet: $5M"]


def test_comp_terms_are_flagged():
    text = "My current base salary is high.\nLooking for a bigger RSU grant and bonus.\nStock refresh was cut."
    findings = check_outbound(text, FACT_SHEET)
    assert any(f.startswith("line 1: comp term") for f in findings)
    assert any("rsu" in f for f in findings) and any("bonus" in f for f in findings)
    assert any(f.startswith("line 3") for f in findings)


@pytest.fixture
def instance_config(tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "guard-config.yaml").write_text(
        "comp_terms_extra: [golden handcuffs]\n"
        "grievance_terms_extra: ['make acme pay', 'not renew(?:ing|ed)']\n"
        "exempt_phrases: [company pay scale]\n",
        encoding="utf-8",
    )
    return load_config(tmp_path)


def test_grievance_terms_are_flagged_case_insensitive(instance_config):
    findings = check_outbound(
        "Leadership showed DISRESPECT; I want to make Acme pay.", FACT_SHEET, config=instance_config
    )
    assert len([f for f in findings if "grievance term" in f]) == 2


def test_word_boundaries_avoid_false_positives():
    assert check_outbound("Refreshed the platform; embonus is not a word.", FACT_SHEET) == []


def test_extra_confidential_terms(tmp_path):
    terms_file = tmp_path / "terms.txt"
    terms_file.write_text("# comment\nProject Falcon\n\n")
    terms = load_terms(terms_file)
    assert terms == ["Project Falcon"]
    assert check_outbound("Led project falcon.", FACT_SHEET, terms) == ["line 1: confidential term: project falcon"]


def test_missing_terms_file_is_empty(tmp_path):
    assert load_terms(tmp_path / "missing.txt") == []


COMP_FACT_SHEET = "- Comp $111k\u2013$222k\n- Savings: $2M+ (...)\n"


def test_money_in_comp_fact_sheet_lines_is_not_allowed():
    findings = check_outbound("Targeting $111k.", COMP_FACT_SHEET)
    assert any("$111k" in f for f in findings)
    assert check_outbound("Saved $2M+.", COMP_FACT_SHEET) == []


def test_money_forms_are_flagged():
    for text, excerpt in [
        ("Expecting 250,000 USD.", "250,000 USD"),
        ("Expecting USD 250,000.", "USD 250,000"),
        ("Expecting \u20ac250k base.", "\u20ac250k"),
        ("Expecting \u00a3200,000.", "\u00a3200,000"),
    ]:
        findings = check_outbound(text, COMP_FACT_SHEET)
        assert any(excerpt in f and "dollar amount" in f for f in findings), text


def test_money_forms_match_by_value():
    for text in ["Saved $2 million.", "Saved $2,000,000.", "Saved $2.0M.", "Saved 2 million dollars.", "Saved USD 2M."]:
        assert check_outbound(text, COMP_FACT_SHEET) == [], text


def test_non_usd_always_flagged_and_bare_numbers_ignored():
    assert check_outbound("Saved \u20ac2M.", COMP_FACT_SHEET)
    assert check_outbound("Managed 250,000 units across 40 sites.", COMP_FACT_SHEET) == []


def test_new_comp_and_grievance_terms():
    for text in ["My stock was cut.", "The pay was low.", "I want more equity.", "My comp is low.",
                 "My bonuses were cut.", "Vesting schedule.", "Target OTE.", "Under-paid.", "It was toxic.",
                 "I was laid off.", "Put on a PIP.", "Mistreated.", "The salaries."]:
        assert check_outbound(text, COMP_FACT_SHEET), text


def test_removed_terms_no_longer_false_positive():
    assert check_outbound("Use the TC tool.", COMP_FACT_SHEET) == []
    assert check_outbound("Annual refresher training.", COMP_FACT_SHEET) == []


def test_confidential_term_matching_is_flexible():
    for text in ["Led Project  Falcon.", "Led Project-Falcon.", "Led Project\nFalcon.", "Led PROJECT FALCON!"]:
        assert check_outbound(text, COMP_FACT_SHEET, ["Project Falcon"]) == [
            f"line 1: confidential term: project falcon"
        ], text
    assert check_outbound("Wrote C++ daily.", COMP_FACT_SHEET, ["C++"])
    assert check_outbound("Led (Falcon) work.", COMP_FACT_SHEET, ["(Falcon)"])
    assert check_outbound("Led (Falcon) work.", COMP_FACT_SHEET, ["Falcon"])
    assert check_outbound("Falconry.", COMP_FACT_SHEET, ["Falcon"]) == []
    assert check_outbound("Anything.", COMP_FACT_SHEET, ["", "  "]) == []


def test_split_term_reports_starting_line():
    findings = check_outbound("ok\nLed Project\nFalcon work.", COMP_FACT_SHEET, ["Project Falcon"])
    assert findings == ["line 2: confidential term: project falcon"]


# --- guard config (instance terms live in profile/guard-config.yaml, not in code) ---


def test_generic_defaults_carry_no_person_specific_terms():
    assert not [t for t in guard.GRIEVANCE_TERMS if "vandelay" in t or "renewing" in t]
    assert guard.grievance_hits("They are not renewing me; make Vandelay pay.", guard.GuardConfig()) == []


def _owner_plain_grievance_terms() -> list[str]:
    """The owner's own grievance terms (profile/guard-config.yaml) that are plain words, read here so no test names them."""
    data =yaml.safe_load((REPO_ROOT / guard.CONFIG_PATH).read_text(encoding="utf-8")) or {}
    return [t for t in data.get("grievance_terms_extra") or [] if re.fullmatch(r"[a-z ]+", t)]


@requires_owner_guard_config
def test_committed_instance_config_still_flags_person_specific_terms():
    config = load_config(REPO_ROOT)
    terms = _owner_plain_grievance_terms()
    assert terms
    for term in terms:
        assert any(f"grievance term: {term}" in f for f in check_outbound(f"They said: {term}.", FACT_SHEET, config=config)), term


@requires_owner_guard_config
def test_default_config_resolves_to_committed_instance_file():
    term = _owner_plain_grievance_terms()[0]
    assert guard.grievance_hits(term) == [f"grievance term: {term}"]


def test_config_extra_comp_terms_flagged(instance_config):
    assert check_outbound("Wary of golden handcuffs.", FACT_SHEET) == []
    assert check_outbound("Wary of golden handcuffs.", FACT_SHEET, config=instance_config)


def test_config_extra_grievance_regex_flagged(instance_config):
    for text in ["My contract was not renewed.", "They are not renewing."]:
        assert check_outbound(text, FACT_SHEET, config=instance_config), text


def test_exempt_phrase_removed_before_matching(instance_config):
    text = "Reviewed the company pay scale."
    assert check_outbound(text, FACT_SHEET) != []
    assert check_outbound(text, FACT_SHEET, config=instance_config) == []
    assert check_outbound("Reviewed the company pay scale and my pay.", FACT_SHEET, config=instance_config) != []


def test_exempt_phrase_never_hides_money(tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "guard-config.yaml").write_text("exempt_phrases: ['$99k']\n", encoding="utf-8")
    config = load_config(tmp_path)
    assert any("dollar amount" in f for f in check_outbound("Targeting $99k.", FACT_SHEET, config=config))


def test_public_helpers_accept_config(instance_config):
    assert guard.has_comp_term("golden handcuffs", instance_config)
    assert not guard.has_comp_term("company pay scale", instance_config)
    assert guard.grievance_hits("make acme pay", instance_config) == ["grievance term: make acme pay"]


def test_load_config_missing_file_is_empty(tmp_path):
    assert load_config(tmp_path) == guard.GuardConfig()


@pytest.mark.parametrize("body", [
    "unknown_key: [x]\n",
    "comp_terms_extra: just-a-string\n",
    "grievance_terms_extra: ['(unclosed']\n",
    "exempt_phrases: [1, 2]\n",
    "- not\n- a mapping\n",
])
def test_load_config_rejects_bad_files(tmp_path, body):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "guard-config.yaml").write_text(body, encoding="utf-8")
    with pytest.raises(ValueError):
        load_config(tmp_path)


# --- explicit roots: `jf --root X` uses X's profile/guard-config.yaml ---


def _config_root(tmp_path, body):
    (tmp_path / "profile").mkdir(parents=True, exist_ok=True)
    (tmp_path / "profile" / "guard-config.yaml").write_text(body, encoding="utf-8")
    return tmp_path


def test_default_config_takes_the_explicit_root(tmp_path):
    root = _config_root(tmp_path, "grievance_terms_extra: ['make acme pay']\ncomp_terms_extra: [golden handcuffs]\n")
    config = guard.default_config(root)
    assert config == load_config(root)
    assert guard.grievance_hits("they should make acme pay", config)
    assert guard.has_comp_term("golden handcuffs", config)


def test_default_config_root_without_file_is_the_generic_defaults(tmp_path):
    # Documented behaviour: no profile/guard-config.yaml under the root means generic terms only.
    assert guard.default_config(tmp_path) == guard.GuardConfig()
    assert guard.grievance_hits("make Vandelay pay", guard.default_config(tmp_path)) == []


def test_default_config_notices_a_changed_file(tmp_path):
    root = _config_root(tmp_path, "comp_terms_extra: [first term]\n")
    assert guard.has_comp_term("first term", guard.default_config(root))
    _config_root(tmp_path, "comp_terms_extra: [second term, and a longer tail]\n")
    assert guard.has_comp_term("second term", guard.default_config(root))
    assert not guard.has_comp_term("first term", guard.default_config(root))


@requires_owner_guard_config
def test_committed_instance_config_file_exists_and_flags_person_specific_terms():
    config = guard.default_config(REPO_ROOT)
    for term in _owner_plain_grievance_terms():
        assert guard.grievance_hits(term, config) == [f"grievance term: {term}"]


def _guard_root(tmp_path, config_body=None):
    (tmp_path / "profile").mkdir(parents=True, exist_ok=True)
    (tmp_path / "profile" / "fact-sheet.md").write_text(FACT_SHEET, encoding="utf-8")
    if config_body is not None:
        (tmp_path / "profile" / "guard-config.yaml").write_text(config_body, encoding="utf-8")
    draft = tmp_path / "draft.txt"
    draft.write_text("We should make Acme pay and make Vandelay pay.\n", encoding="utf-8")
    return draft


def test_cli_guard_uses_the_explicit_roots_config(tmp_path, capsys):
    from jobfinder import cli

    draft = _guard_root(tmp_path, "grievance_terms_extra: ['make acme pay']\n")
    assert cli.main(["--root", str(tmp_path), "guard", str(draft)]) == 1
    out = capsys.readouterr().out
    assert "grievance term: make acme pay" in out and "make vandelay pay" not in out  # this root's file, not the repo's


def test_cli_guard_root_without_config_uses_generic_defaults(tmp_path, capsys):
    from jobfinder import cli

    draft = _guard_root(tmp_path)
    cli.main(["--root", str(tmp_path), "guard", str(draft)])
    out = capsys.readouterr().out
    assert "grievance term" not in out  # the repo's own instance terms are not applied to another root


def test_cli_guard_without_a_fact_sheet_runs_and_cites_nothing(tmp_path, capsys):
    """A fresh template copy has no profile/ yet, and its CI guards the shipped site content. No fact sheet means no figure is
    citable: every dollar amount is a finding, and text with none is clean."""
    from jobfinder import cli

    clean, money = tmp_path / "clean.txt", tmp_path / "money.txt"
    clean.write_text("A plain sentence with no figures.\n", encoding="utf-8")
    money.write_text("Cut costs by $2M.\n", encoding="utf-8")
    assert cli.main(["--root", str(tmp_path), "guard", str(clean)]) == 0
    assert cli.main(["--root", str(tmp_path), "guard", str(money)]) == 1
    assert "dollar amount not in fact sheet" in capsys.readouterr().out


def test_exempt_phrases_never_widen_the_fact_sheet_allow_list(tmp_path):
    root = _config_root(tmp_path, "exempt_phrases: [pay scale]\n")
    config = load_config(root)
    fact_sheet = "- pay scale $500k\n- Savings: $2M+\n"
    findings = check_outbound("Targeting $500k.", fact_sheet, config=config)
    assert any("dollar amount not in fact sheet" in f for f in findings)
    assert check_outbound("Saved $2M+.", fact_sheet, config=config) == []


def test_link_and_replay_guards_use_the_explicit_roots_config(tmp_path):
    from jobfinder import links, replay

    _guard_root(tmp_path, "grievance_terms_extra: ['make acme pay']\n")
    assert any("grievance term: make acme pay" in f for f in links._guard(tmp_path, "make acme pay"))
    assert any("grievance term: make acme pay" in f for f in replay.check_replay(tmp_path, {"x": "make acme pay"}, []))
    bare = tmp_path / "bare"
    (bare / "profile").mkdir(parents=True)
    (bare / "profile" / "fact-sheet.md").write_text(FACT_SHEET, encoding="utf-8")
    assert not any("grievance" in f for f in links._guard(bare, "make Vandelay pay"))


def test_the_fact_sheet_is_read_for_citable_amounts_once_however_many_texts_are_checked(monkeypatch):
    # `jf validate` checks hundreds of texts against one fact sheet; reading it again for each made validate take seconds.
    lines = []
    real = guard._money_amounts
    monkeypatch.setattr(guard, "_money_amounts", lambda text: lines.append(text) or real(text))
    fact_sheet = "- Saved $3M+ once.\n- A line only this test has."
    for _ in range(5):
        assert check_outbound("Saved $3M+.", fact_sheet) == []
    assert lines.count("- Saved $3M+ once.") == 1


def test_a_cached_fact_sheet_never_answers_for_another_sheet_or_config():
    plain, strict = guard.GuardConfig(), guard.GuardConfig(comp_terms_extra=("windfall",))
    sheet = "- A windfall of $4M+."
    assert check_outbound("Got $4M+.", sheet, config=plain) == []
    assert check_outbound("Got $4M+.", sheet, config=strict) != []
    assert check_outbound("Got $4M+.", "- Nothing citable.", config=plain) != []
    assert isinstance(guard._allowed_values(sheet, plain), frozenset)  # shared between callers, so it must not be mutable
