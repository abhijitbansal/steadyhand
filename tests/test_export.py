import json
import shutil
from datetime import date
from pathlib import Path

import pytest

from jobfinder import cli, export, frontmatter, guard
from jobfinder.frontmatter import Doc

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
GENERATED = "2026-10-13T12:00:00+00:00"
COMP_KEYS = {"comp_posted", "base_min", "base_max", "comp_flag"}


def _bundles():
    return export.build_bundles(FIXTURE, GENERATED)


def _keys(value):
    if isinstance(value, dict):
        for key, child in value.items():
            yield key
            yield from _keys(child)
    elif isinstance(value, list):
        for child in value:
            yield from _keys(child)


def test_guard_public_helpers():
    assert [e for e, _, _ in guard.money_amounts("range $250K base")] == ["$250K"]
    assert guard.redact_money("range $250K base") == "range [amount] base"
    assert guard.has_comp_term("bonus included") and not guard.has_comp_term("company scope")
    assert guard.grievance_hits("a toxic place", guard.GuardConfig()) == ["grievance term: toxic"]


def test_no_bundle_carries_a_comp_key():
    for name, bundle in _bundles().items():
        assert COMP_KEYS.isdisjoint(set(_keys(bundle))), name


def test_comp_reasons_are_stripped_even_without_dollar_sign():
    owner_job = next(j for j in _bundles()["owner"]["jobs"] if j["id"].endswith("acme-ai-vp-engineering"))
    assert owner_job["score_reasons"] == [
        "match: platform org at scale for Acme AI customers <- built team from zero to 12",
        "gap: closes enterprise deals -> advisory work",
    ]


def test_is_comp_reason_cases():
    assert export.is_comp_reason("Ideal company and title, base 400000-450000")
    assert export.is_comp_reason("Posted range $260K - $300K clears the bar")
    assert export.is_comp_reason("range 300k-400k")
    assert export.is_comp_reason("comp review needed")
    assert not export.is_comp_reason("match: built team from zero to 12")


def test_shared_has_only_shared_fields():
    jobs = _bundles()["shared"]["jobs"]
    assert jobs
    for job in jobs:
        assert set(job) == set(export.SHARED_KEYS)


def test_owner_messages_redact_money_and_seal_ats_form():
    owner_job = next(j for j in _bundles()["owner"]["jobs"] if j["id"].endswith("acme-ai-vp-engineering"))
    email, form = owner_job["messages"]
    assert "$250K" not in email["body"] and "[amount]" in email["body"]
    assert "$250K" not in email["subject"]
    assert email["body"].startswith("SENTINEL-OWNER-ONLY-7731")
    assert form["channel"] == "ats-form" and form["body"] is None
    assert form["subject"] == "Application submitted"


def test_owner_contacts_drop_notes():
    text = json.dumps(_bundles()["owner"]["contacts"])
    assert "Jane Recruiter" in text and "SENTINEL-NOTE-ONLY-9902" not in text


def test_public_counts_and_no_names():
    public = _bundles()["public"]
    assert public == {
        "as_of_week": "2026-W42",
        "jobs_found": 2,
        "scored": 2,
        "skipped": 1,
        "pursued": 1,
        "applied": 1,
        "by_status": {"applied": 1, "skip": 1},
        "by_source": {"ats": 1, "manual": 1},
    }


def _copy_fixture(tmp_path):
    root = tmp_path / "site_tracker"
    shutil.copytree(FIXTURE, root)
    return root


def _acme_dir(root):
    return root / "tracker" / "jobs" / "2026-10-01-acme-ai-vp-engineering"


def test_redact_amounts_unit():
    assert export.redact_amounts("250K base") == "[amount] base"
    assert export.redact_amounts("offer 260,000 base") == "offer [amount] base"
    assert export.redact_amounts("250 thousand") == "[amount]"
    assert export.redact_amounts("range 1.2M total") == "range [amount] total"
    assert export.redact_amounts("$250K and 300000") == "[amount] and [amount]"
    assert export.redact_amounts("on 2026-10-13, 12 engineers") == "on 2026-10-13, 12 engineers"


@pytest.mark.parametrize("text, expected", [
    ("the range is 300-350K base", "the range is [amount] base"),
    ("negotiate 250-300k", "negotiate [amount]"),
    ("400 to 450k", "[amount]"),
    ("300 - 350 thousand", "[amount]"),
    ("300\u2013350K", "[amount]"),
    ("base 1.2mm", "base [amount]"),
    ("about 45 lakh", "about [amount]"),
    ("2 crore total", "[amount] total"),
])
def test_redact_amounts_whole_ranges_and_regional_forms(text, expected):
    assert export.redact_amounts(text) == expected


def test_redact_amounts_indian_digit_grouping_leaves_no_digits():
    redacted = export.redact_amounts("INR 45,00,000")
    assert redacted == "INR [amount]"
    assert not any(ch.isdigit() for ch in redacted)


@pytest.mark.parametrize("text", ["on 2026-10-13", "12 engineers", "90+", "Q3", "10-15 people"])
def test_redact_amounts_keeps_non_money_numbers(text):
    assert export.redact_amounts(text) == text


def test_owner_bundle_has_no_bare_amounts():
    text = json.dumps(_bundles()["owner"])
    assert "250K" not in text and "260,000" not in text


def test_next_action_amounts_are_redacted_everywhere(tmp_path):
    root = _copy_fixture(tmp_path)
    job = _acme_dir(root) / "job.md"
    job.write_text(job.read_text().replace("follow up if no response", "negotiate base to 300K"))
    contact = root / "tracker" / "contacts" / "jane-recruiter.md"
    contact.write_text(contact.read_text().replace("next_action: null", "next_action: ask about 300K", 1))
    bundles = export.build_bundles(root, GENERATED)
    shared = next(j for j in bundles["shared"]["jobs"] if j["id"].endswith("acme-ai-vp-engineering"))
    owner = next(j for j in bundles["owner"]["jobs"] if j["id"].endswith("acme-ai-vp-engineering"))
    assert owner["next_action"] == "negotiate base to [amount]"
    assert shared["next_action"] == export.SHARED_WITHHELD
    assert bundles["owner"]["contacts"][0]["next_action"] == "ask about [amount]"
    assert "300K" not in json.dumps(bundles)


def _next_actions(tmp_path, action):
    root = _copy_fixture(tmp_path)
    job = _acme_dir(root) / "job.md"
    job.write_text(job.read_text().replace("follow up if no response", json.dumps(action)))
    bundles = export.build_bundles(root, GENERATED)
    pick = lambda name: next(j for j in bundles[name]["jobs"] if j["id"].endswith("acme-ai-vp-engineering"))
    return pick("shared")["next_action"], pick("owner")["next_action"]


@pytest.mark.parametrize("action", ["ask about the comp band", "salary talk friday", "email jane@acme.example"])
def test_shared_next_action_with_comp_or_email_is_withheld(tmp_path, action):
    shared, owner = _next_actions(tmp_path, action)
    assert shared == "see owner view"
    assert owner == action


@pytest.mark.parametrize("action, expected", [
    ("hold: build case artifact (USER 2026-10-13)", "hold: build case artifact"),
    ("hold (USER 2026-10-13: wait for the referral) then apply", "hold then apply"),
])
def test_shared_next_action_strips_user_annotations(tmp_path, action, expected):
    shared, owner = _next_actions(tmp_path, action)
    assert shared == expected
    assert owner == action


def test_shared_next_action_still_redacts_bare_amounts(tmp_path):
    shared, _ = _next_actions(tmp_path, "ship the 1.2M plan")
    assert shared == "ship the [amount] plan"


@pytest.mark.parametrize("planted, expected", [
    ("talk bonus", "comp term"),
    ("ping jane@acme.example", "email address"),
    ("hold (USER 2026-10-13)", "USER annotation"),
])
def test_audit_free_text_checks_fire_on_shared_next_action(planted, expected):
    findings = export.audit(_plant_job("shared", 0, {"next_action": planted}), set())
    assert any(f.startswith("shared.jobs[0].next_action") and expected in f for f in findings), findings


def test_audit_free_text_checks_skip_shared_id_company_and_title():
    bundles = _plant_job("shared", 0, {
        "id": "2026-10-11-acme-director-software-engineering-cloud-comp",
        "company": "Acme Stock Exchange",
        "title": "Director, Payroll and Compensation Platform",
    })
    assert export.audit(bundles, set()) == []


def test_audit_strict_text_checks_spare_owner():
    bundles = _plant_job("owner", 0, {"next_action": "ping jane@acme.example about bonus (USER 2026-10-13)"})
    assert export.audit(bundles, set()) == []


def test_sealing_fails_closed_on_unknown_channel(tmp_path):
    root = _copy_fixture(tmp_path)
    msg = _acme_dir(root) / "messages" / "2026-10-03-out-ats-form-application-submitted.md"
    msg.write_text(msg.read_text().replace("channel: ats-form", "channel: ATS_Form"))
    rows = export.message_rows(_acme_dir(root))
    assert rows[1]["channel"] == "ATS_Form" and rows[1]["body"] is None
    assert rows[0]["body"] is not None


def test_shared_and_public_carry_no_sentinels():
    bundles = _bundles()
    for name in ("shared", "public"):
        text = json.dumps(bundles[name])
        for sentinel in ("SENTINEL-OWNER-ONLY-7731", "SENTINEL-FORM-ONLY-4410", "SENTINEL-NOTE-ONLY-9902"):
            assert sentinel not in text, (name, sentinel)


def test_no_bundle_leaks_comp_values():
    for name, bundle in _bundles().items():
        text = json.dumps(bundle)
        for needle in ("260000", "300000", "$260K"):
            assert needle not in text, (name, needle)


def test_audit_clean_on_fixture():
    assert export.audit(_bundles(), {"Acme AI", "Globex"}) == []


def test_forbidden_key_spares_company():
    assert export.FORBIDDEN_KEY.match("comp") and export.FORBIDDEN_KEY.match("comp_flag")
    assert not export.FORBIDDEN_KEY.match("company")


@pytest.mark.parametrize("key", ["compensation", "salary", "total_comp", "base", "base_min", "comp"])
def test_forbidden_key_widened(key):
    assert export.FORBIDDEN_KEY.match(key)


@pytest.mark.parametrize("bundle, planted, expected", [
    ("shared", {"comp_flag": "pass"}, "forbidden key"),
    ("owner", {"base_min": 1}, "forbidden key"),
    ("shared", {"note": "range $400K"}, "money amount"),
    ("shared", {"body": "hello"}, "owner-only field"),
    ("public", {"messages": []}, "owner-only field"),
    ("shared", {"apply_url": "https://boards.example/acme/jobs/1"}, "owner-only field"),
    ("public", {"apply_url": "https://boards.example/acme/jobs/1"}, "owner-only field"),
    ("owner", {"note": "see private-comp.md"}, "references private-comp"),
    ("owner", {"note": "it was a toxic place"}, "grievance term"),
    ("public", {"top": "Globex"}, "names company 'Globex'"),
])
def test_audit_fires_on_planted_input(bundle, planted, expected):
    bundles = _bundles()
    bundles[bundle] = {**bundles[bundle], **planted}
    findings = export.audit(bundles, {"Acme AI", "Globex"})
    assert any(expected in f for f in findings), findings


def _plant_job(bundle, job_index, extra):
    bundles = _bundles()
    jobs = list(bundles[bundle]["jobs"])
    jobs[job_index] = {**jobs[job_index], **extra}
    bundles[bundle] = {**bundles[bundle], "jobs": jobs}
    return bundles


@pytest.mark.parametrize("extra", [{"email": "a@b.co"}, {"url": "https://x.example"}, {"linkedin_url": "u"}])
def test_audit_rejects_unexpected_shared_job_key(extra):
    findings = export.audit(_plant_job("shared", 0, extra), {"Acme AI", "Globex"})
    key = next(iter(extra))
    assert any(f"unexpected key '{key}' in shared bundle" in f for f in findings), findings


def test_audit_rejects_extra_shared_top_level_key():
    bundles = _bundles()
    bundles["shared"] = {**bundles["shared"], "extra": 1}
    assert any("unexpected key 'extra' in shared bundle" in f for f in export.audit(bundles, set()))


def test_audit_rejects_extra_and_missing_public_key():
    bundles = _bundles()
    bundles["public"] = {**bundles["public"], "extra": 1}
    assert any("unexpected key 'extra' in public bundle" in f for f in export.audit(bundles, set()))
    bundles = _bundles()
    bundles["public"] = {k: v for k, v in bundles["public"].items() if k != "applied"}
    assert any("missing key 'applied' in public bundle" in f for f in export.audit(bundles, set()))


def test_public_keys_is_single_source_of_truth():
    assert set(_bundles()["public"]) == set(export.PUBLIC_KEYS)


def test_audit_nested_planted_shared_job_note():
    bundles = _plant_job("shared", 0, {"note": "range $300K"})
    assert any("shared.jobs[0].note" in f and "money amount" in f for f in export.audit(bundles, set()))


def test_audit_nested_owner_message_body():
    bundles = _bundles()
    jobs = list(bundles["owner"]["jobs"])
    messages = list(jobs[0]["messages"])
    messages[0] = {**messages[0], "body": "a toxic place, see private-comp"}
    jobs[0] = {**jobs[0], "messages": messages}
    bundles["owner"] = {**bundles["owner"], "jobs": jobs}
    findings = export.audit(bundles, set())
    path = "owner.jobs[0].messages[0].body"
    assert any(path in f and "grievance term" in f for f in findings)
    assert any(path in f and "references private-comp" in f for f in findings)


@pytest.mark.parametrize("planted", ["Soci\u00e9t\u00e9", "Acme Inc."])
def test_audit_company_check_unicode_and_punctuation(planted):
    bundles = _bundles()
    bundles["public"] = {**bundles["public"], "by_status": {"x": f"see {planted}."}}
    findings = export.audit(bundles, {planted})
    assert any("names company" in f for f in findings), findings


def test_audit_company_check_ignores_public_keys():
    bundles = _bundles()
    bundles["public"] = {**bundles["public"], "by_source": {"linkedin-alert": 1}}
    assert export.audit(bundles, {"LinkedIn"}) == []


def test_audit_company_check_fires_on_public_value():
    bundles = _bundles()
    bundles["public"] = {**bundles["public"], "as_of_week": "LinkedIn"}
    assert "public: names company 'LinkedIn'" in export.audit(bundles, {"LinkedIn"})


def test_findings_never_echo_matched_value(tmp_path, monkeypatch):
    real = export.build_bundles

    def dirty(root, generated_at):
        bundles = real(root, generated_at)
        bundles["shared"]["leak"] = "range $400K, a toxic place"
        return bundles

    monkeypatch.setattr(export, "build_bundles", dirty)
    with pytest.raises(export.ExportError) as err:
        export.write_bundles(FIXTURE, tmp_path / "out", GENERATED)
    assert "money amount" in str(err.value)
    assert "400K" not in str(err.value) and "toxic place" not in str(err.value)


def test_write_bundles_writes_nothing_when_audit_fails(tmp_path, monkeypatch):
    real = export.build_bundles

    def dirty(root, generated_at):
        bundles = real(root, generated_at)
        bundles["shared"]["leak"] = "$999K"
        return bundles

    monkeypatch.setattr(export, "build_bundles", dirty)
    with pytest.raises(export.ExportError, match="money amount"):
        export.write_bundles(FIXTURE, tmp_path / "out", GENERATED)
    assert not (tmp_path / "out").exists()


def test_cli_export_writes_three_bundles(tmp_path, capsys):
    code = cli.main(["--root", str(FIXTURE), "export", "--out", str(tmp_path)])
    assert code == 0
    assert sorted(p.name for p in tmp_path.iterdir()) == ["identity.json", "owner.json", "public.json", "shared.json"]
    assert "SENTINEL-OWNER-ONLY-7731" in (tmp_path / "owner.json").read_text()
    assert "SENTINEL-OWNER-ONLY-7731" not in (tmp_path / "shared.json").read_text()


def test_cli_export_audit_failure_exits_2(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(export, "audit", lambda bundles, names, config=None, secret_tokens=frozenset(): ["shared.x: money amount $1M"])
    code = cli.main(["--root", str(FIXTURE), "export", "--out", str(tmp_path / "o")])
    assert code == 2
    assert "money amount" in capsys.readouterr().err
    assert not (tmp_path / "o").exists()


# --- the export reads the explicit root's guard config, not the repo's ---


def test_export_uses_the_roots_guard_config(tmp_path):
    root = _copy_fixture(tmp_path)
    (root / "profile" / "guard-config.yaml").write_text("comp_terms_extra: [golden handcuffs]\n", encoding="utf-8")
    job = _acme_dir(root) / "job.md"
    job.write_text(job.read_text().replace("follow up if no response", "discuss golden handcuffs"))
    bundles = export.build_bundles(root, GENERATED)
    shared = next(j for j in bundles["shared"]["jobs"] if j["id"].endswith("acme-ai-vp-engineering"))
    assert shared["next_action"] == export.SHARED_WITHHELD
    # A root without the file gets the generic defaults, so the same action is shared as written.
    (root / "profile" / "guard-config.yaml").unlink()
    again = export.build_bundles(root, GENERATED)
    shared = next(j for j in again["shared"]["jobs"] if j["id"].endswith("acme-ai-vp-engineering"))
    assert shared["next_action"] == "discuss golden handcuffs"


def test_write_bundles_audits_with_the_roots_guard_config(tmp_path):
    root = _copy_fixture(tmp_path)
    (root / "profile" / "guard-config.yaml").write_text("grievance_terms_extra: ['make acme pay']\n", encoding="utf-8")
    job = _acme_dir(root) / "job.md"
    job.write_text(job.read_text().replace("## Notes", "## Notes\n"))
    contact = root / "tracker" / "contacts" / "jane-recruiter.md"
    contact.write_text(contact.read_text().replace("next_action: null", "next_action: they should make acme pay", 1))
    with pytest.raises(export.ExportError, match="grievance term"):
        export.write_bundles(root, tmp_path / "out", GENERATED)


def test_apply_url_is_owner_only_and_allowed_in_the_owner_bundle():
    assert "apply_url" in export.OWNER_ONLY_KEYS
    bundles = _bundles()
    bundles["owner"] = {**bundles["owner"], "apply_url": "https://boards.example/acme/jobs/1"}
    assert not any("owner-only" in f for f in export.audit(bundles, {"Acme AI"})), "the owner bundle may carry it, like the other owner-only keys"
    planted = _plant_job("shared", 0, {"apply_url": "https://boards.example/acme/jobs/1"})
    assert any("apply_url" in f and "owner-only" in f for f in export.audit(planted, {"Acme AI"}))


@pytest.mark.parametrize("key", ["apply_url_source", "apply_url_suggested"])
def test_link_origin_and_suggestion_are_owner_only(key):
    assert key in export.OWNER_ONLY_KEYS
    bundles = _bundles()
    bundles["owner"] = {**bundles["owner"], key: "https://boards.example/acme/jobs/1"}
    assert not any("owner-only" in f for f in export.audit(bundles, {"Acme AI"}))
    planted = _plant_job("shared", 0, {key: "https://boards.example/acme/jobs/1"})
    assert any(key in f and "owner-only" in f for f in export.audit(planted, {"Acme AI"}))


def test_real_export_keeps_the_link_fields_out_of_the_public_and_shared_bundles(tmp_path):
    root = _copy_fixture(tmp_path)
    job = _acme_dir(root) / "job.md"
    doc = frontmatter.read(job)
    planted = {"apply_url": "https://boards.example/acme/jobs/1", "apply_url_source": "owner",
               "apply_url_suggested": "https://boards.example/acme/jobs/2"}
    frontmatter.write(job, Doc({**doc.meta, **planted}, doc.body))
    bundles = export.build_bundles(root, GENERATED)
    for name in ("public", "shared"):
        dumped = json.dumps(bundles[name])
        assert "apply_url" not in dumped and "boards.example" not in dumped, name
    export.write_bundles(root, tmp_path / "out", GENERATED)  # the audit passes with the fields in place


# ---- link_token: a secret capability, owner tier only ----------------------------------------------------
LINK_TOKEN = "Tk3-_abcdefghijklmnopqr"
ACME_ID = "2026-10-01-acme-ai-vp-engineering"


def _linked_root(tmp_path, entries=None):
    import yaml

    root = _copy_fixture(tmp_path)
    entries = entries if entries is not None else [{
        "token": LINK_TOKEN, "kind": "company", "job": ACME_ID, "alias": "Acme AI", "intro": "x",
        "created": date(2026, 10, 3), "revoked": None,
    }]
    (root / "tracker" / "links.yaml").write_text(yaml.safe_dump({"links": entries}, sort_keys=False), encoding="utf-8")
    return root


def _owner_row(bundles, job_id):
    return next(j for j in bundles["owner"]["jobs"] if j["id"] == job_id)


def test_owner_job_carries_the_active_company_link_token_and_others_carry_none(tmp_path):
    bundles = export.build_bundles(_linked_root(tmp_path), GENERATED)
    assert _owner_row(bundles, ACME_ID)["link_token"] == LINK_TOKEN
    assert all(j["link_token"] is None for j in bundles["owner"]["jobs"] if j["id"] != ACME_ID)


def test_owner_job_without_links_yaml_has_a_null_link_token():
    assert all(j["link_token"] is None for j in _bundles()["owner"]["jobs"])


def test_shared_and_public_bundles_never_carry_a_link_token(tmp_path):
    out = tmp_path / "out"
    export.write_bundles(_linked_root(tmp_path), out, GENERATED)
    for name in ("shared", "public"):
        assert LINK_TOKEN not in (out / f"{name}.json").read_text(encoding="utf-8"), name
        assert "link_token" not in (out / f"{name}.json").read_text(encoding="utf-8"), name
    assert LINK_TOKEN in (out / "owner.json").read_text(encoding="utf-8")


def test_a_malformed_token_never_exports(tmp_path):
    root = _linked_root(tmp_path, [{
        "token": "short", "kind": "company", "job": ACME_ID, "alias": "A", "intro": "x", "created": date(2026, 10, 3), "revoked": None,
    }])
    assert _owner_row(export.build_bundles(root, GENERATED), ACME_ID)["link_token"] is None


def test_audit_flags_a_link_token_key_outside_the_owner_bundle():
    assert "link_token" in export.OWNER_ONLY_KEYS
    planted = _bundles()
    planted["public"] = {**planted["public"], "link_token": LINK_TOKEN}
    assert any("link_token" in f and "owner-only" in f for f in export.audit(planted, {"Acme AI"}))
    shared = _plant_job("shared", 0, {"link_token": LINK_TOKEN})
    assert any("link_token" in f for f in export.audit(shared, {"Acme AI"}))


def test_audit_flags_a_secret_token_hiding_in_a_non_owner_string():
    bundles = _plant_job("shared", 0, {"next_action": f"see https://x.example/c/{LINK_TOKEN}"})
    findings = export.audit(bundles, {"Acme AI"}, secret_tokens=frozenset({LINK_TOKEN}))
    assert any("shared.jobs[0].next_action" in f and "link token" in f for f in findings)
    assert not any(LINK_TOKEN in f for f in findings), "findings name the path, never the token"


def test_audit_requires_an_owner_link_token_to_be_well_formed():
    bundles = _bundles()
    jobs = list(bundles["owner"]["jobs"])
    jobs[0] = {**jobs[0], "link_token": "not a token!"}
    bundles["owner"] = {**bundles["owner"], "jobs": jobs}
    assert any("owner.jobs[0].link_token" in f and "malformed" in f for f in export.audit(bundles, {"Acme AI"}))


def test_audit_accepts_a_well_formed_or_null_owner_link_token(tmp_path):
    bundles = export.build_bundles(_linked_root(tmp_path), GENERATED)
    assert export.audit(bundles, {"Acme AI", "Globex"}, secret_tokens=frozenset({LINK_TOKEN})) == []


def test_write_bundles_refuses_when_a_token_reaches_the_shared_tier(tmp_path, monkeypatch):
    root = _linked_root(tmp_path)
    real = export.build_bundles

    def leaky(root_, generated_at):
        bundles = real(root_, generated_at)
        jobs = list(bundles["shared"]["jobs"])
        jobs[0] = {**jobs[0], "next_action": f"c/{LINK_TOKEN}"}
        return {**bundles, "shared": {**bundles["shared"], "jobs": jobs}}

    monkeypatch.setattr(export, "build_bundles", leaky)
    with pytest.raises(export.ExportError, match="link token"):
        export.write_bundles(root, tmp_path / "out2", GENERATED)
    assert not (tmp_path / "out2").exists()


SECRET_LOOKING = "Q" * 22


def _bad_yaml_root(tmp_path):
    root = _copy_fixture(tmp_path)
    (root / "tracker" / "links.yaml").write_text(f"links:\n- token: {SECRET_LOOKING}\n  alias: [unclosed {SECRET_LOOKING}\n", encoding="utf-8")
    return root


def test_export_with_invalid_links_yaml_exits_2_without_printing_its_text(tmp_path, capsys):
    root = _bad_yaml_root(tmp_path)
    assert cli.main(["--root", str(root), "export", "--out", str(tmp_path / "o")]) == 2
    err = capsys.readouterr().err
    assert SECRET_LOOKING not in err and "not valid YAML" in err and "unclosed" not in err
    assert not (tmp_path / "o").exists()


def test_local_data_with_invalid_links_yaml_exits_2_without_printing_its_text(tmp_path, capsys):
    root = _bad_yaml_root(tmp_path)
    assert cli.main(["--root", str(root), "local-data"]) == 2
    captured = capsys.readouterr()
    assert SECRET_LOOKING not in captured.err + captured.out and captured.out == ""


def test_a_short_hand_edited_token_does_not_fail_the_export(tmp_path):
    """Only well-formed tokens are needles: 'applied' is a real shared status, so an unfiltered needle would abort the export."""
    root = _linked_root(tmp_path, [{
        "token": "applied", "kind": "company", "job": ACME_ID, "alias": "A", "intro": "x", "created": date(2026, 10, 3), "revoked": None,
    }])
    export.write_bundles(root, tmp_path / "out", GENERATED)
    owner = json.loads((tmp_path / "out" / "owner.json").read_text(encoding="utf-8"))
    assert next(j for j in owner["jobs"] if j["id"] == ACME_ID)["link_token"] is None


def _with_history(tmp_path, history):
    from jobfinder import frontmatter

    root = _copy_fixture(tmp_path)
    path = _acme_dir(root) / "job.md"
    doc = frontmatter.read(path)
    frontmatter.write(path, frontmatter.Doc({**doc.meta, "history": history}, doc.body))
    return root


def test_owner_bundle_carries_history_with_redacted_notes(tmp_path):
    history = [
        {"date": date(2026, 10, 3), "kind": "status", "via": "manager", "note": "offered 180k and 1,000,000", "from": "tailored", "to": "applied"},
        {"date": date(2026, 10, 5), "kind": "dismissed", "via": "panel", "note": "too junior", "action": "ask about the 180k base", "due": date(2026, 10, 10)},
        {"date": date(2026, 10, 6), "kind": "undone", "via": "panel", "ref": 1},
    ]
    root = _with_history(tmp_path, history)
    owner = _owner_row(export.build_bundles(root, GENERATED), ACME_ID)
    rows = owner["history"]
    assert [r["kind"] for r in rows] == ["status", "dismissed", "undone"]
    assert rows[0]["date"] == "2026-10-03" and rows[1]["due"] == "2026-10-10"
    assert rows[0]["note"] == "offered [amount] and [amount]"
    assert rows[1]["action"] == "ask about the [amount] base" and rows[1]["note"] == "too junior"
    assert rows[2]["ref"] == 1
    assert "180k" not in json.dumps(owner) and "1,000,000" not in json.dumps(owner)
    paths = export.write_bundles(root, tmp_path / "out", GENERATED)
    assert {p.name for p in paths} == {"identity.json", "owner.json", "shared.json", "public.json"}
    written = json.loads((tmp_path / "out" / "owner.json").read_text())
    assert next(j for j in written["jobs"] if j["id"] == ACME_ID)["history"][0]["note"] == "offered [amount] and [amount]"


MONEY_SPELLINGS = [
    "$180,000", "USD 200000", "200k USD", "€150k", "£1.2m", "$1.5 million", "180K-200K", "250000 dollars",
    "$200K+", "CAD 210,000", "1.2 crore", "offered 180k", "asked for 1,000,000", "45 lakh", "300-350K", "$250K",
]


@pytest.mark.parametrize("spelling", MONEY_SPELLINGS)
def test_redact_amounts_leaves_nothing_the_audit_flags(spelling):
    # What the history note and action are redacted with must satisfy the scan that aborts an export or local-data.
    text = f"they said {spelling} for the role"
    assert guard.money_amounts(export.redact_amounts(text)) == []
    assert export.audit({"owner": {"jobs": [{"history": [{"note": export.redact_amounts(text)}]}]}}, set()) == []


@pytest.mark.parametrize("url", [
    "https://acme.example/jobs/120000",  # a bare round figure in a path
    "https://acme.example/apply?id=250000",  # as the value of a query key
    "https://acme.example/apply?min=250000", "https://acme.example/apply?x=1250000", "https://acme.example/apply?pay=%24250%2C000", "https://acme.example/apply/250k",
    "https://acme.example/a?b=1&c=120000", "https://acme.example/jobs/#250000", "https://acme.example/jobs/(250000)",
])
def test_a_link_with_a_bare_round_figure_still_holds_an_amount(url):
    assert export.holds_link_amount(url)


@pytest.mark.parametrize("url", [
    "https://acme.example/careers/JR-150000",  # a requisition id with a prefix and a hyphen
    "https://acme.example/jobs/R2026000",  # a prefix letter, then seven digits
    "https://acme.example/jobs/req-2026000", "https://acme.example/jobs/JR150000", "https://acme.example/jobs/ab1250000",
    "https://acme.example/jobs/1.250000", "https://acme.example/jobs/1,150000",  # a dot or comma before it: part of a longer number
    "https://boards.greenhouse.io/acme/jobs/4012345678", "https://jobs.acme.example/vp-eng?gh_jid=123456", "https://acme.example/careers/12345",
    "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Remote/VP-Eng_R-100234",
])
def test_a_link_with_a_prefixed_or_non_round_job_id_holds_no_amount(url):
    assert not export.holds_link_amount(url)


def test_link_round_figure_pattern_is_bounded_by_letters_digits_dots_commas_and_hyphens_before_it():
    assert export.LINK_ROUND_FIGURE.pattern == r"(?<![A-Za-z\d.,-])\d{2,4}000(?!\d)"


def test_owner_job_without_history_has_an_empty_list():
    owner = _bundles()["owner"]["jobs"]
    assert all(job["history"] == [] for job in owner)


def test_owner_history_keeps_known_keys_only_and_never_raises(tmp_path):
    history = ["junk", {"date": date(2026, 10, 3), "kind": "status", "via": "cli", "to": "applied", "salary": "300000", "note": 180000}]
    root = _with_history(tmp_path, history)
    rows = _owner_row(export.build_bundles(root, GENERATED), ACME_ID)["history"]
    assert rows == [{"date": "2026-10-03", "kind": "status", "via": "cli", "note": "[amount]", "to": "applied"}]
    export.write_bundles(root, tmp_path / "out", GENERATED)
    assert export.clean_history("not a list") == []


def test_owner_bundle_aborts_on_a_history_note_that_names_private_comp(tmp_path):
    history = [{"date": date(2026, 10, 3), "kind": "status", "via": "cli", "to": "applied", "note": "check private-comp.md first"}]
    root = _with_history(tmp_path, history)
    with pytest.raises(export.ExportError) as err:
        export.write_bundles(root, tmp_path / "out", GENERATED)
    message = str(err.value)
    assert "history[0].note: references private-comp" in message
    assert "check private-comp.md first" not in message
    assert not (tmp_path / "out").exists()


def test_owner_bundle_aborts_on_a_history_note_with_a_grievance_term(tmp_path):
    root = _with_history(tmp_path, [{"date": date(2026, 10, 3), "kind": "status", "via": "cli", "to": "applied", "note": "they should make acme pay"}])
    (root / "profile" / "guard-config.yaml").write_text("grievance_terms_extra: ['make acme pay']\n", encoding="utf-8")
    with pytest.raises(export.ExportError, match=r"history\[0\]\.note: grievance term"):
        export.write_bundles(root, tmp_path / "out", GENERATED)


@pytest.mark.parametrize("extra", [{"history": []}, {"note": "x"}])
def test_shared_bundle_never_carries_history_or_notes(extra):
    findings = export.audit(_plant_job("shared", 0, extra), {"Acme AI", "Globex"})
    key = next(iter(extra))
    assert any(f".{key}: owner-only field in shared bundle" in f for f in findings), findings


def test_shared_bundle_from_a_job_with_history_has_no_history(tmp_path):
    root = _with_history(tmp_path, [{"date": date(2026, 10, 3), "kind": "status", "via": "cli", "to": "applied", "note": "a note"}])
    bundles = export.build_bundles(root, GENERATED)
    assert "history" not in json.dumps(bundles["shared"]) and "history" not in json.dumps(bundles["public"])
    assert export.audit(bundles, set()) == []


def test_sources_are_owner_only_and_reach_only_the_owner_bundle(tmp_path):
    assert "sources" in export.OWNER_ONLY_KEYS
    root = _copy_fixture(tmp_path)
    job = _acme_dir(root) / "job.md"
    doc = frontmatter.read(job)
    frontmatter.write(job, Doc({**doc.meta, "sources": ["ats", "linkedin-alert"]}, doc.body))
    bundles = export.build_bundles(root, GENERATED)
    assert _owner_row(bundles, ACME_ID)["sources"] == ["ats", "linkedin-alert"]
    assert all(isinstance(j["sources"], list) for j in bundles["owner"]["jobs"])
    shared = json.dumps(bundles["shared"])
    assert "sources" not in shared and "linkedin-alert" not in shared
    export.write_bundles(root, tmp_path / "out", GENERATED)  # the audit passes with the field in place
    findings = export.audit(_plant_job("shared", 0, {"sources": ["ats"]}), {"Acme AI"})
    assert any("sources" in f and "owner-only" in f for f in findings), findings


def test_deleted_comment_note_left_out(tmp_path):
    history = [
        {"date": date(2026, 11, 17), "kind": "comment", "via": "manager", "note": "they hinted at $250,000"},
        {"date": date(2026, 11, 17), "kind": "undone", "via": "manager", "ref": 0},
        {"date": date(2026, 11, 17), "kind": "comment", "via": "manager", "note": "keep\nthis one at $250,000"},
    ]
    root = _with_history(tmp_path, history)
    rows = _owner_row(export.build_bundles(root, GENERATED), ACME_ID)["history"]
    assert [r["kind"] for r in rows] == ["comment", "undone", "comment"]
    assert "note" not in rows[0]
    assert rows[2]["note"] == "keep\nthis one at [amount]"
    assert "hinted" not in json.dumps(rows)
