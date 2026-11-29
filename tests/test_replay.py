import json
import shutil
from pathlib import Path

import pytest

from jobfinder import cli, replay, score

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
JOB = "2026-10-01-acme-ai-vp-engineering"
CLAIMS_HEAD = "| Claim | Fact-sheet line |\n|---|---|\n"
FACT = '"Savings: $2M+ from replacing bought software with in-house tools."'


def _data():
    return replay.build_replay_report(FIXTURE, JOB, "an AI platform startup", ["Acme"]).data


def _tracker(tmp_path, claims=None, reasons=None, company=None, drop_found=False, applied=True, location=None, fact_extra=""):
    """Copy of the fixture tracker with the Acme job's claims, reasons and fields overridden."""
    root = tmp_path / "t"
    shutil.copytree(FIXTURE, root)
    job_dir = root / "tracker" / "jobs" / JOB
    if claims is False:
        (job_dir / "claims.md").unlink()
    elif claims is not None:
        (job_dir / "claims.md").write_text(CLAIMS_HEAD + claims, encoding="utf-8")
    text = (job_dir / "job.md").read_text(encoding="utf-8")
    if reasons is not None:
        head, rest = text.split("score_reasons:\n", 1)
        text = head + "score_reasons:\n" + "".join(f"- '{r}'\n" for r in reasons) + rest[rest.index("applied_on:"):]
    if company:
        text = text.replace("company: Acme AI", f"company: {company}")
    if location:
        text = text.replace("location: Remote - US", f"location: {location}")
    if fact_extra:
        fact = root / "profile" / "fact-sheet.md"
        fact.write_text(fact.read_text(encoding="utf-8") + fact_extra, encoding="utf-8")
    if drop_found:
        text = text.replace("found: 2026-10-01\n", "")
    if not applied:
        text = text.replace("applied_on: 2026-10-03\n", "")
    (job_dir / "job.md").write_text(text, encoding="utf-8")
    return root


def _build(root, redact=("Acme",), alias="an AI platform startup"):
    return replay.build_replay_report(root, JOB, alias, list(redact)).data


def _claim_texts(data):
    return [c["claim"] for c in data["steps"][3]["claims"]]


def _export(root, out, alias="a vendor", *extra):
    return cli.main(["--root", str(root), "export-replay", JOB, "--alias", alias, *extra, "--out", str(out)])


def test_steps_in_order():
    assert [s["key"] for s in _data()["steps"]] == ["discovery", "requirements", "score", "tailoring", "human_gate"]


def test_no_company_title_url_or_comp():
    text = json.dumps(_data())
    for leaked in ("Acme", "VP Engineering", "jobs.example.com", "260000", "300000", "$260K", "$300K", "clears the bar", "Ideal company"):
        assert leaked not in text, leaked


def test_requirements_keep_jd_side_only():
    step = _data()["steps"][1]
    assert step["requirements"] == [
        {"text": "platform org at scale for an AI platform startup customers", "status": "match"},
        {"text": "closes enterprise deals", "status": "gap"},
    ]
    assert step["location_gate"] == "pass"


def test_score_withholds_comp():
    step = _data()["steps"][2]
    assert "comp" not in step["weights"] and step["withheld"] == ["a private factor"] and step["total"] == 84


def test_tailoring_drops_jd_rows_and_keeps_evidence():
    claims = _data()["steps"][3]["claims"]
    assert [c["claim"] for c in claims] == [
        "Built team from zero to 12; org peaked at 90+",
        "$2M+ savings from in-house tools",
        "Led platform work like an AI platform startup's agent stack",
    ]


def test_human_gate_counts_messages_without_bodies():
    step = _data()["steps"][4]
    assert step == {"key": "human_gate", "title": "Human gate", "agent_stopped_at": "Submit", "applied_day": 2, "messages": {"in": 1, "out": 1}}


def test_check_replay_flags_leftover_name_and_bad_number():
    data = _data()
    data["steps"][3]["claims"].append({"claim": "Saved $9M at Acme", "evidence": FACT})
    findings = replay.check_replay(FIXTURE, data, ["Acme AI", "Acme"])
    assert any("names 'Acme" in f for f in findings) and any("not in fact sheet" in f for f in findings)


def test_fixture_rows_pass_check():
    assert replay.check_replay(FIXTURE, _data(), ["Acme AI", "Acme"]) == []


def test_cli_writes_only_when_clean(tmp_path):
    out = tmp_path / "replay.json"
    assert _export(FIXTURE, out, "an AI platform startup", "--redact", "Acme") == 0
    assert json.loads(out.read_text())["alias"] == "an AI platform startup"
    out.unlink()
    # Without --redact, "Acme's" survives the full-name replacement; the auto-check (company words > 3 chars) catches it.
    assert _export(FIXTURE, out, "an AI platform startup") == 1
    assert not out.exists()


def test_jd_evidence_row_is_dropped(tmp_path):
    root = _tracker(tmp_path, f"| JD says Shelbyville | JD: Acme is Shelbyville-based |\n| ok | {FACT} |\n")
    assert _claim_texts(_build(root)) == ["ok"]


def test_row_without_quote_is_dropped(tmp_path):
    root = _tracker(tmp_path, f"| scoping | Honest scoping; no quote here |\n| ok | {FACT} |\n")
    assert _claim_texts(_build(root)) == ["ok"]


def test_untraced_quote_is_a_finding(tmp_path):
    root = _tracker(tmp_path, '| made up | "Led a team of 900 engineers" |\n')
    report = replay.build_replay_report(root, JOB, "an AI platform startup", ["Acme"])
    assert "replay claim not traced to fact sheet: made up" in report.trace_findings


def test_ellipsis_joined_fragments_pass(tmp_path):
    root = _tracker(tmp_path, '| combo | "started from nothing … org peaked at 90+" |\n')
    report = replay.build_replay_report(root, JOB, "an AI platform startup", ["Acme"])
    assert _claim_texts(report.data) == ["combo"] and report.trace_findings == []


def test_comp_requirement_with_amount_is_dropped(tmp_path):
    root = _tracker(tmp_path, reasons=["gap: 250K base floor -> x", "match: platform org at scale -> y"])
    report = replay.build_replay_report(root, JOB, "an AI platform startup", ["Acme"])
    assert report.data["steps"][1]["requirements"] == [{"text": "platform org at scale", "status": "match"}]
    assert [d for d in report.dropped if d[0] == "comp"] == [("comp", "gap requirement")]  # no comp wording echoed
    assert replay.check_replay(root, report.data, ["Acme"]) == []


@pytest.mark.parametrize("reason", [
    "gap: base tops out below my floor <- jd.md",
    "gap: posted base 235000 is in the review band -> none",
])
def test_comp_requirements_are_dropped(tmp_path, reason):
    root = _tracker(tmp_path, reasons=[reason, "match: platform org at scale -> y"])
    report = replay.build_replay_report(root, JOB, "an AI platform startup", ["Acme"])
    assert [r["text"] for r in report.data["steps"][1]["requirements"]] == ["platform org at scale"]
    assert [reason_ for reason_, _ in report.dropped].count("comp") == 1


def test_comp_requirement_drop_is_reported_on_stderr(tmp_path, capsys):
    root = _tracker(tmp_path, reasons=["gap: base tops out below my floor <- jd.md", "match: platform org at scale -> y"])
    assert _export(root, tmp_path / "o.json", "a vendor", "--redact", "Acme") == 0
    err = capsys.readouterr().err
    assert "replay: dropped (comp) gap requirement" in err and "floor" not in err


def test_planted_bare_amount_in_claim_is_a_finding():
    data = _data()
    data["steps"][3]["claims"].append({"claim": "Earned 300K", "evidence": FACT})
    assert "replay contains a bare amount" in replay.check_replay(FIXTURE, data, ["Acme"])


def test_redact_is_word_bounded(tmp_path):
    root = _tracker(tmp_path, f"| Wrote code in a new mode | {FACT} |\n")
    assert _claim_texts(_build(root, redact=("Ode",))) == ["Wrote code in a new mode"]


def test_auto_word_company_not_flagged(tmp_path):
    root = _tracker(tmp_path, f"| Ran a company-wide program | {FACT} |\n", company="Initech & Company")
    assert _export(root, tmp_path / "o.json", "a consultancy") == 0


def test_auto_word_is_case_sensitive(tmp_path):
    out = tmp_path / "o.json"
    ok = _tracker(tmp_path / "a", f"| Led work at scale | {FACT} |\n", company="Scale Labs")
    assert _export(ok, out) == 0
    bad = _tracker(tmp_path / "b", f"| Used Scale tooling | {FACT} |\n", company="Scale Labs")
    assert _export(bad, out) == 1


def test_alias_with_backslash_is_literal(tmp_path):
    alias = r"a \1 co"
    data = _build(_tracker(tmp_path), alias=alias)
    assert data["alias"] == alias and data["steps"][3]["claims"][2]["claim"] == f"Led platform work like {alias}'s agent stack"


def test_title_becomes_the_role_not_alias(tmp_path):
    root = _tracker(tmp_path, f"| Applied as VP Engineering | {FACT} |\n")
    assert _claim_texts(_build(root)) == ["Applied as the role"]


def test_three_column_row_skipped_and_label_stripped(tmp_path):
    root = _tracker(tmp_path, f"| a | b | c |\n| Resume/cover: Built tools | {FACT} |\n")
    assert _claim_texts(_build(root)) == ["Built tools"]


def test_missing_found_is_replay_error(tmp_path):
    with pytest.raises(replay.ReplayError):
        _build(_tracker(tmp_path, drop_found=True))


def test_location_gate_fail_lists_gate(tmp_path):
    data = _build(_tracker(tmp_path, reasons=[score.GATE_LOCATION, "match: x -> y"]))
    assert data["steps"][1]["location_gate"] == "fail" and data["steps"][2]["gates"] == [score.GATE_LOCATION]


def test_not_applied_gives_none(tmp_path):
    assert _build(_tracker(tmp_path, applied=False))["steps"][4]["applied_day"] is None


def test_missing_claims_file_exits_2(tmp_path):
    out = tmp_path / "o.json"
    assert _export(_tracker(tmp_path, claims=False), out) == 2
    assert not out.exists()


def test_identity_label_row_is_dropped(tmp_path):
    root = _tracker(tmp_path, f'| I live in Springfield | Identity: "Springfield, IL" |\n| ok | {FACT} |\n')
    assert _claim_texts(_build(root)) == ["ok"]


def test_row_quoting_identity_line_is_dropped(tmp_path):
    root = _tracker(tmp_path, f'| Based nearby | "Springfield, IL" |\n| ok | {FACT} |\n')
    assert _claim_texts(_build(root)) == ["ok"]


def test_location_city_in_claim_blocks_export(tmp_path):
    root = _tracker(tmp_path, f"| Shipped in Shelbyville | {FACT} |\n", location="Shelbyville, MI")
    out = tmp_path / "o.json"
    assert _export(root, out) == 1 and not out.exists()


def test_location_city_in_requirement_blocks_export(tmp_path):
    root = _tracker(tmp_path, f"| ok | {FACT} |\n", reasons=["match: Shelbyville presence -> y"], location="Shelbyville, MI")
    out = tmp_path / "o.json"
    assert _export(root, out) == 1 and not out.exists()


def test_remote_location_blocks_nothing(tmp_path):
    root = _tracker(tmp_path, f"| Remote work in the US | {FACT} |\n")
    assert _export(root, tmp_path / "o.json") == 0


def test_redact_term_inside_fact_sheet_quote_stays_clean(tmp_path):
    out = tmp_path / "o.json"
    assert _export(FIXTURE, out, "a vendor", "--redact", "Acme", "--redact", "harness") == 0


def test_amount_check_is_case_insensitive(tmp_path):
    root = _tracker(tmp_path, fact_extra="- Raised 300K seed\n")
    data = _build(root)
    data["steps"][3]["claims"].append({"claim": "Earned 300k", "evidence": FACT})
    assert "replay contains a bare amount" not in replay.check_replay(root, data, ["Acme"])


def test_amount_check_is_word_bounded(tmp_path):
    root = _tracker(tmp_path, fact_extra="- Raised 150K seed\n")
    data = _build(root)
    data["steps"][3]["claims"].append({"claim": "Earned 50K", "evidence": FACT})
    assert "replay contains a bare amount" in replay.check_replay(root, data, ["Acme"])


def test_fabricated_quote_with_redact_terms_is_a_finding(tmp_path, capsys):
    fake = '"AI Acme/tooling set up for the team, used by 300+ people."'
    root = _tracker(tmp_path, f"| Built tooling | {fake} |\n")
    out = tmp_path / "o.json"
    assert _export(root, out, "a vendor", "--redact", "Acme", "--redact", "harness") == 1
    assert not out.exists() and "not traced to fact sheet" in capsys.readouterr().err


PAREN_FACTS = (
    "# Fact sheet\n- Savings: $2M+ (monthly, replacing purchased tools) from in-house tools.\n"
    "\n## Identity\nJordan Example · City, ST (on-site/hybrid or remote; note) · email@example.com\n"
)


def _paren_root(tmp_path, claims):
    root = _tracker(tmp_path, claims)
    (root / "profile" / "fact-sheet.md").write_text(PAREN_FACTS, encoding="utf-8")
    return root


def test_parenthesis_fragments_do_not_drop_savings_row(tmp_path):
    root = _paren_root(tmp_path, '| Saved $2M+ | "Savings: $2M+ (… replacing … tools …)" |\n')
    assert _claim_texts(_build(root)) == ["Saved $2M+"]


def test_city_quote_dropped_with_paren_identity(tmp_path):
    root = _paren_root(tmp_path, f'| Based in city | "City, ST" |\n| ok | "Savings: $2M+" |\n')
    assert _claim_texts(_build(root)) == ["ok"]


def test_identity_label_is_anchored(tmp_path):
    root = _tracker(tmp_path, '| Platform work | "identity and access platform" |\n', fact_extra="- Ran the identity and access platform\n")
    assert _claim_texts(_build(root)) == ["Platform work"]


def test_amount_not_excused_by_decimal_or_thousands(tmp_path):
    root = _tracker(tmp_path, fact_extra="- Raised 1.5M and 1,500K and 300K.\n")
    for amount, flagged in (("5M", True), ("500K", True), ("300k", False)):
        data = _build(root)
        data["steps"][3]["claims"].append({"claim": f"Earned {amount}", "evidence": FACT})
        assert ("replay contains a bare amount" in replay.check_replay(root, data, ["Acme"])) is flagged, amount


def test_hyphenated_location_blocks_city(tmp_path):
    root = _tracker(tmp_path, f"| Shipped in Shelbyville | {FACT} |\n", location="Shelbyville-area")
    out = tmp_path / "o.json"
    assert _export(root, out) == 1 and not out.exists()


def test_dropped_rows_are_reported_on_stderr(tmp_path, capsys):
    root = _tracker(tmp_path, f"| JD says Shelbyville | JD: Acme is Shelbyville-based |\n| scoping | no quote here |\n| ok | {FACT} |\n")
    assert _export(root, tmp_path / "o.json", "a vendor", "--redact", "Acme") == 0
    err = capsys.readouterr().err
    assert "replay: dropped (jd) JD says Shelbyville" in err and "replay: dropped (no-quote) scoping" in err


IDENTITY_LINE = "Jordan Example · Springfield, IL (Illinois on-site/hybrid or US-remote; note) · email@example.com"
IDENTITY_FACTS = (
    "# Fact sheet\n- Savings: $2M+ (monthly, replacing bought software with in-house tools).\n"
    "\n## Identity\n{identity}\n"
)


def _identity_root(tmp_path, claims, identity=IDENTITY_LINE):
    root = _tracker(tmp_path, claims)
    (root / "profile" / "fact-sheet.md").write_text(IDENTITY_FACTS.format(identity=identity), encoding="utf-8")
    return root


def test_identity_fragment_ending_in_parenthesis_is_dropped(tmp_path):
    root = _identity_root(tmp_path, '| Based nearby | "Springfield, IL (…)" |\n| ok | "Savings: $2M+" |\n')
    assert _claim_texts(_build(root)) == ["ok"]


def test_identity_fragment_with_name_and_parenthesis_is_dropped(tmp_path):
    root = _identity_root(tmp_path, '| Who and where | "Jordan Example · Springfield, IL (…" |\n| ok | "Savings: $2M+" |\n')
    assert _claim_texts(_build(root)) == ["ok"]


def test_identity_linkedin_fragment_is_dropped(tmp_path):
    identity = IDENTITY_LINE + " · linkedin.com/in/example"
    root = _identity_root(tmp_path, '| Profile | "linkedin.com/…" |\n| ok | "Savings: $2M+" |\n', identity)
    assert _claim_texts(_build(root)) == ["ok"]


def test_savings_row_kept_with_parenthesised_identity(tmp_path):
    root = _identity_root(tmp_path, '| Saved $2M+ | "Savings: $2M+ (… replacing bought software …)" |\n')
    report = replay.build_replay_report(root, JOB, "a vendor", ["Acme"])
    assert _claim_texts(report.data) == ["Saved $2M+"] and report.trace_findings == []


def test_ellipsis_fragment_not_in_fact_sheet_is_a_finding(tmp_path):
    root = _tracker(tmp_path, '| combo | "started from nothing … org peaked at 999+" |\n')
    report = replay.build_replay_report(root, JOB, "an AI platform startup", ["Acme"])
    assert report.trace_findings == ["replay claim not traced to fact sheet: combo"]


def test_on_site_location_blocks_city_not_site(tmp_path):
    out = tmp_path / "o.json"
    ok = _tracker(tmp_path / "a", f"| Ran site reliability | {FACT} |\n", location="Shelbyville, MI (On-site)")
    assert _export(ok, out) == 0
    bad = _tracker(tmp_path / "b", f"| Shipped in Shelbyville | {FACT} |\n", location="Shelbyville, MI (On-site)")
    assert _export(bad, out) == 1


def test_malformed_data_rows_are_reported_on_stderr(tmp_path, capsys):
    root = _tracker(tmp_path, f"| lonely cell |\n| a | b | c |\n| ok | {FACT} |\n")
    assert _export(root, tmp_path / "o.json", "a vendor", "--redact", "Acme") == 0
    err = capsys.readouterr().err
    assert "replay: dropped (malformed) | lonely cell |" in err and "replay: dropped (malformed) | a | b | c |" in err
    assert "Claim" not in err and "---" not in err


def _evidence(tmp_path, evidence, fact):
    root = _tracker(tmp_path, claims=f"| Cat: claim text | {evidence} |\n", fact_extra=fact)
    report = replay.build_replay_report(root, JOB, "a vendor", ["Acme"])
    return report, report.data["steps"][3]["claims"][0]["evidence"]


def test_user_note_label_and_date_are_stripped(tmp_path):
    fact = '\nUSER NOTE 2026-10-10 (field-based): "Alpha beta gamma"; "Delta epsilon"\n'
    report, ev = _evidence(tmp_path, 'USER NOTE 2026-10-10 (field-based): "Alpha beta gamma"; "Delta epsilon"', fact)
    assert report.trace_findings == []
    for leaked in ("USER NOTE", "2026-10-10", "field-based"):
        assert leaked not in ev
    assert '"Alpha beta gamma"' in ev and '"Delta epsilon"' in ev


def test_user_annotation_in_parentheses_is_stripped(tmp_path):
    fact = '\nGrowth arc: grew teams to 90+ (USER 2026-10-10: use 90+ on resume)\n'
    report, ev = _evidence(tmp_path, '"Growth arc: grew teams to 90+" (USER 2026-10-10: use 90+ on resume)', fact)
    assert report.trace_findings == []
    assert "USER" not in ev and "2026-10-10" not in ev and "use 90+" not in ev
    assert '"Growth arc: grew teams to 90+"' in ev


def test_usage_rules_label_is_stripped(tmp_path):
    report, ev = _evidence(tmp_path, 'Usage rules: "Keep claims factual"', '\nKeep claims factual\n')
    assert report.trace_findings == []
    assert "Usage rules" not in ev and ev.startswith('"Keep')


def test_no_iso_date_anywhere_in_written_replay(tmp_path):
    import re
    fact = '\nUSER NOTE 2026-10-10 (x): "Alpha beta gamma"\n'
    root = _tracker(tmp_path, claims='| Cat: claim | USER NOTE 2026-10-10 (x): "Alpha beta gamma" |\n', fact_extra=fact)
    out = tmp_path / "r.json"
    _export(root, out, "a vendor", "--redact", "Acme")
    assert not re.search(r"\d{4}-\d{2}-\d{2}", out.read_text(encoding="utf-8"))


def test_scrub_strips_space_before_closing_quote_after_inner_annotation():
    raw = '"Growth arc: grew teams to 90+ (USER 2026-10-10: use 90+ on resume)"'
    assert replay.scrub_evidence(raw) == '"Growth arc: grew teams to 90+"'


def test_scrub_strips_bare_leading_label_token_before_first_quote():
    assert replay.scrub_evidence('job-finder "built the thing"') == '"built the thing"'


def test_scrub_keeps_unquoted_text_with_no_label():
    assert replay.scrub_evidence("plain evidence text") == "plain evidence text"
