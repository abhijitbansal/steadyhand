import json
import shutil
from pathlib import Path

import pytest

from jobfinder import cli, leak

SECRET = "SENTINEL-OWNER-ONLY-7731 x"
OWNER = {
    "jobs": [{
        "company": "Globex",
        "title": "VP Engineering, Agents",
        "status": "applied",
        "messages": [{"body": f"line one is long enough\n{SECRET}"}],
    }],
    "contacts": [{"name": "Ode"}, {"name": "Priya Raman"}],
}
SHARED = {"jobs": [{"company": "Initech", "title": "VP Engineering, Agents"}]}
PUBLIC = {"as_of_week": "2026-W42"}


def needle_map(owner=OWNER, shared=SHARED, public=PUBLIC):
    return leak.private_needles(owner, shared, public)


def test_needles_are_long_owner_and_shared_lines_not_in_public():
    needles = needle_map()
    assert SECRET in needles
    assert "line one is long enough" in needles
    assert "VP Engineering, Agents" in needles
    assert "2026-W42" not in needles


def test_leak_check_treats_a_history_note_as_a_needle(tmp_path):
    note = "they hinted at a start in January"
    owner = {"jobs": [{"company": "Globex", "history": [{"date": "2026-10-03", "kind": "status", "via": "cli", "note": note}]}], "contacts": []}
    needles = needle_map(owner=owner)
    assert needles[note] == ("owner", "text")
    (tmp_path / "page.html").write_text(f"<p>{note}</p>", encoding="utf-8")
    findings = leak.scan(tmp_path, needles)
    assert findings and note not in "\n".join(findings)


def test_needle_metadata_tier_and_kind():
    needles = needle_map()
    assert needles[SECRET] == ("owner", "text")
    assert needles["VP Engineering, Agents"] == ("shared", "text")  # shared wins over owner
    assert needles["Globex"] == ("owner", "name")
    assert needles["Initech"] == ("shared", "name")
    assert needles["Priya Raman"] == ("owner", "name")


def test_short_contact_name_is_not_a_needle():
    assert "Ode" not in needle_map()


def test_short_non_name_string_is_excluded():
    assert "applied" not in needle_map()


def test_line_present_in_public_is_excluded():
    owner = {"jobs": [{"title": "A public headline line", "company": "Acme Corp"}]}
    public = {"headline": "A public headline line"}
    assert "A public headline line" not in needle_map(owner, {"jobs": []}, public)


def test_public_dict_key_counts_as_visible():
    owner = {"jobs": [{"title": "greenhouse-boards-x", "company": "Acme Corp"}]}
    public = {"by_source": {"greenhouse-boards-x": 3}}
    assert "greenhouse-boards-x" not in needle_map(owner, {"jobs": []}, public)


def test_identity_name_visible_in_public_is_excluded():
    owner = {"jobs": [{"company": "Globex"}]}
    public = {"top": ["Globex"]}
    assert "Globex" not in needle_map(owner, {"jobs": []}, public)


def test_forms_include_raw_json_and_html():
    forms = leak.forms("R&D \u2014 it's")
    assert {"R&D \u2014 it's", "R&D \\u2014 it's", "R&amp;D \u2014 it&#x27;s", "R&amp;D \u2014 it&#39;s"} <= forms


def _found(tmp_path, content, needle, kind="text"):
    (tmp_path / "chunk.js").write_text(content, encoding="utf-8")
    return leak.scan(tmp_path, {needle: ("owner", kind)})


def test_escaped_ampersand_found(tmp_path):
    assert _found(tmp_path, "<p>Director, R&amp;D Systems</p>", "Director, R&D Systems")


def test_unicode_escaped_dash_found(tmp_path):
    assert _found(tmp_path, 'x="VP Engineering \\u2014 Agents"', "VP Engineering — Agents")


def test_raw_unicode_dash_found(tmp_path):
    assert _found(tmp_path, 'x="VP Engineering — Agents"', "VP Engineering — Agents")


QUOTED = 'Jordan\'s "agent" platform'


@pytest.mark.parametrize("stored", [
    'x="Jordan\'s \\"agent\\" platform"',
    'x="Jordan\'s \\\\\\"agent\\\\\\" platform"',
    "Jordan&#x27;s &quot;agent&quot; platform",
    "Jordan&#39;s &quot;agent&quot; platform",
])
def test_quote_forms_found(tmp_path, stored):
    assert _found(tmp_path, stored, QUOTED)


def test_double_escaped_unicode_found(tmp_path):
    assert _found(tmp_path, 'x="a\\\\u2014b is long"', "a—b is long")


def test_scan_finds_needle_in_asset(tmp_path):
    (tmp_path / "chunk.js").write_text(f'x="{SECRET}"')
    assert leak.scan(tmp_path, {SECRET: ("owner", "text")}) == [
        f"{tmp_path / 'chunk.js'}: contains private owner text (needle text, {len(SECRET)} chars)"
    ]


def test_findings_never_print_needle(tmp_path):
    (tmp_path / "chunk.js").write_text(f'x="{SECRET}"')
    out = "\n".join(leak.scan(tmp_path, {SECRET: ("shared", "text")}))
    assert SECRET not in out
    assert "SENTINEL" not in out


def test_name_found_with_boundaries(tmp_path):
    assert _found(tmp_path, "hello Globex, world", "Globex", "name")


def test_name_not_matched_inside_longer_word(tmp_path):
    assert _found(tmp_path, "Globexian", "Globex", "name") == []


@pytest.mark.parametrize("content", [
    'x="x\\nGlobex y"',
    'x="\\u2014Globex"',
    'x="\\tGlobex"',
    'x="a\\\\nGlobex"',
    'x="a\\\\u2014Globex"',
])
def test_name_found_directly_after_json_escape(tmp_path, content):
    assert _found(tmp_path, content, "Globex", "name")


@pytest.mark.parametrize("content", ["XGlobex", "x\\nXGlobex", "\\u2014Globexian"])
def test_name_still_not_matched_inside_words_near_escapes(tmp_path, content):
    assert _found(tmp_path, content, "Globex", "name") == []


@pytest.mark.parametrize("needle,stored", [
    ("Director, R&D Systems", 'x="Director, R\\u0026D Systems"'),
    ("Director, R&D Systems", 'x="Director, R\\\\u0026D Systems"'),
    ("Globex <Labs>", 'x="Globex \\u003cLabs\\u003e"'),
    ("Globex <Labs>", 'x="Globex \\\\u003cLabs\\\\u003e"'),
    ("line one line two", 'x="line one\\u2028line two"'),
    ("line one line two", 'x="line one\\\\u2029line two"'),
])
def test_next_html_safe_json_escapes_found(tmp_path, needle, stored):
    assert _found(tmp_path, stored, needle)


def test_name_match_is_case_sensitive(tmp_path):
    assert _found(tmp_path, "globex", "Globex", "name") == []


def test_text_needle_is_plain_substring(tmp_path):
    assert _found(tmp_path, "xxSENTINEL-OWNER-ONLY-7731 xyy", SECRET)


@pytest.mark.parametrize("rel", [
    "mc.html",
    "mc.cache",
    "mc.segments/__PAGE__.segment.rsc",
    "mc/jobs/x.html",
    "cache/BUILD/mc.cache",
])
def test_scan_flags_mission_control_output(tmp_path, rel):
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("<html></html>")
    assert leak.scan(tmp_path, {}) == [f"{path}: mission control output in static assets"]


@pytest.mark.parametrize("rel", [
    "mc/icon.svg",
    "mc/apple-icon.png",
    "cache/BUILD/route-cache/APP_ROUTE/h/$/mc/icon.svg.cache",
    "cache/BUILD/route-cache/APP_ROUTE/h/$/mc/apple-icon.png.cache",
])
def test_scan_allows_the_two_icon_files_under_the_mc_segment(tmp_path, rel):
    """The hosted icons sit under /mc so only Access-protected pages link them; they are static art, not dashboard output."""
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"icon")
    assert leak.scan(tmp_path, {}) == []


@pytest.mark.parametrize("rel", [
    "mc/jobs/icon.svg",
    "mc/icon.svg.html",
    "mc/icon.html",
    "mc/other.svg",
    "mc/icon.svg/data.json",
    "cache/BUILD/mc.cache",
])
def test_scan_still_flags_anything_else_under_mc_next_to_the_icons(tmp_path, rel):
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("x")
    assert leak.scan(tmp_path, {}) == [f"{path}: mission control output in static assets"]


def test_an_allowed_icon_file_is_still_scanned_for_private_text(tmp_path):
    path = tmp_path / "mc" / "icon.svg"
    path.parent.mkdir(parents=True)
    path.write_text(f"<svg>{SECRET}</svg>")
    assert any("private" in finding for finding in leak.scan(tmp_path, {SECRET: ("text", "text")}))


@pytest.mark.parametrize("rel", [
    "_next/static/chunks/app/mc/page-abc.js",
    "media/mcqueen.jpg",
])
def test_scan_ignores_non_output_mc_paths(tmp_path, rel):
    path = tmp_path / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("x")
    assert leak.scan(tmp_path, {}) == []


def test_scan_clean(tmp_path):
    (tmp_path / "a.js").write_text("console.log(1)")
    assert leak.scan(tmp_path, {SECRET: ("owner", "text")}) == []


def _bundles(data, owner=OWNER, shared=SHARED, public=PUBLIC):
    data.mkdir(exist_ok=True)
    for name, bundle in (("owner", owner), ("shared", shared), ("public", public)):
        (data / f"{name}.json").write_text(json.dumps(bundle))


def _run(data, *dirs):
    argv = ["--root", str(data.parent), "leak-check", "--data", str(data)]
    for d in dirs:
        argv += ["--dir", str(d)]
    return cli.main(argv)


def test_cli_exit_codes_and_count_line(tmp_path, capsys):
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data)
    (assets / "ok.js").write_text("ok")
    assert _run(data, assets) == 0
    assert capsys.readouterr().out.rstrip().endswith("leak-check: 0 finding(s), 6 needle(s), dossier needles: 0")
    (assets / "bad.js").write_text(SECRET)
    assert _run(data, assets) == 1
    out = capsys.readouterr().out
    assert out.rstrip().endswith("leak-check: 1 finding(s), 6 needle(s), dossier needles: 0")
    assert SECRET not in out
    assert _run(data, tmp_path / "missing") == 2


def test_cli_scans_every_dir(tmp_path, capsys):
    data, first, second = tmp_path / "data", tmp_path / "a", tmp_path / "b"
    first.mkdir(); second.mkdir()
    _bundles(data)
    (second / "bad.js").write_text(SECRET)
    assert _run(data, first, second) == 1
    assert str(second / "bad.js") in capsys.readouterr().out


def test_cli_missing_bundle_exits_2(tmp_path):
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data)
    (data / "shared.json").unlink()
    assert _run(data, assets) == 2


def test_cli_malformed_json_exits_2(tmp_path):
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data)
    (data / "owner.json").write_text("{not json")
    assert _run(data, assets) == 2


def test_cli_no_needles_with_owner_jobs_exits_2(tmp_path, capsys):
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data, owner={"jobs": [{"status": "applied"}]}, shared={"jobs": []})
    assert _run(data, assets) == 2
    assert "no needles" in capsys.readouterr().err


def test_allow_names_removes_only_that_exact_name_needle():
    needles = leak.allow_names(needle_map(), ["Globex"])
    assert "Globex" not in needles
    assert needles["Initech"] == ("shared", "name")
    assert SECRET in needles


def test_allow_names_is_case_sensitive_and_rejects_unknown():
    with pytest.raises(ValueError, match="matches no name needle"):
        leak.allow_names(needle_map(), ["globex"])


def test_cli_allow_name_suppresses_its_finding_and_prints_it(tmp_path, capsys):
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data)
    (assets / "chunk.js").write_text("var x = Globex;")
    assert _run(data, assets) == 1
    capsys.readouterr()
    assert cli.main(["--root", str(tmp_path), "leak-check", "--data", str(data), "--dir", str(assets), "--allow-name", "Globex"]) == 0
    assert capsys.readouterr().out.rstrip().endswith("leak-check: 0 finding(s), 5 needle(s), dossier needles: 0, allowed: Globex")


def test_cli_allow_name_leaves_other_names_firing(tmp_path, capsys):
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data)
    (assets / "chunk.js").write_text("Globex and Initech")
    argv = ["--root", str(tmp_path), "leak-check", "--data", str(data), "--dir", str(assets), "--allow-name", "Globex"]
    assert cli.main(argv) == 1
    assert "1 finding(s)" in capsys.readouterr().out


def test_cli_unknown_allow_name_exits_2(tmp_path, capsys):
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data)
    assert cli.main(["--root", str(tmp_path), "leak-check", "--data", str(data), "--dir", str(assets), "--allow-name", "Nobody"]) == 2
    assert "matches no name needle" in capsys.readouterr().err


FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
WHY = "Acme builds agents for enterprises. This page shows how one is run with guardrails."
DOSSIER_NEEDLES = 5  # Acme AI, the why, and the three evidence strings (each longer than 20 characters)


def _tracker(tmp_path):
    shutil.copytree(FIXTURE, tmp_path / "t")
    return tmp_path / "t"


def test_dossier_needles_from_case_yaml(tmp_path):
    needles = leak.dossier_needles(_tracker(tmp_path))
    assert needles["Acme AI"] == ("dossier", "name")
    assert needles[WHY] == ("dossier", "text")
    assert needles["Replaced bought software with in-house tools"] == ("dossier", "text")
    assert needles["Built a team from zero to 12"] == ("dossier", "text")
    assert needles["Harness used by 300+ people"] == ("dossier", "text")
    assert len(needles) == DOSSIER_NEEDLES
    assert not any(len(n) <= 20 and kind == "text" for n, (_, kind) in needles.items())


def test_case_yaml_highlight_text_is_a_needle_when_long_enough(tmp_path):
    root = _tracker(tmp_path)
    path = root / "tracker" / "jobs" / "2026-10-01-acme-ai-vp-engineering" / "case.yaml"
    path.write_text(path.read_text(encoding="utf-8") + "highlights:\n  - {text: 'Grew a team from zero to 12 (Vandelay)', source: x}\n  - {text: 'Short (Vandelay)', source: x}\n  - {source: x}\n  - nope\n", encoding="utf-8")
    needles = leak.dossier_needles(root)
    assert needles["Grew a team from zero to 12 (Vandelay)"] == ("dossier", "text")
    assert "Short (Vandelay)" not in needles


def test_short_evidence_is_not_a_needle(tmp_path):
    root = _tracker(tmp_path)
    (root / "tracker" / "jobs" / "2026-10-01-acme-ai-vp-engineering" / "case.yaml").write_text(
        "why: ok\nfit:\n  - {need: a, evidence: Short one, source: 'now used by 300+ people'}\n"
        "  - {need: a, evidence: b, source: x}\n  - {need: a, evidence: b, source: x}\n", encoding="utf-8")
    needles = leak.dossier_needles(root)
    assert "Short one" not in needles and "Acme AI" in needles
    assert needles["ok"] == ("dossier", "text")  # the whole why is always a needle


def test_dossier_needles_without_a_tracker_is_empty(tmp_path):
    assert leak.dossier_needles(tmp_path) == {}


def test_planted_dossier_needle_in_a_build_fires(tmp_path):
    root = _tracker(tmp_path)
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "chunk.js").write_text(f'x="{WHY}"')
    findings = leak.scan(assets, leak.dossier_needles(root))
    assert findings == [f"{assets / 'chunk.js'}: contains private dossier text (needle text, {len(WHY)} chars)"]
    (assets / "chunk.js").write_text('var y = "Acme AI";')
    assert leak.scan(assets, leak.dossier_needles(root)) == [f"{assets / 'chunk.js'}: contains private dossier text (needle name, 7 chars)"]


def test_cli_leak_check_includes_dossier_needles(tmp_path, capsys):
    root = _tracker(tmp_path)
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data)
    (assets / "ok.js").write_text("ok")
    assert cli.main(["--root", str(root), "leak-check", "--data", str(data), "--dir", str(assets)]) == 0
    assert capsys.readouterr().out.rstrip().endswith(f"leak-check: 0 finding(s), {6 + DOSSIER_NEEDLES} needle(s), dossier needles: {DOSSIER_NEEDLES}")
    (assets / "bad.js").write_text(WHY)
    assert cli.main(["--root", str(root), "leak-check", "--data", str(data), "--dir", str(assets)]) == 1
    assert WHY not in capsys.readouterr().out


def test_short_why_lines_are_not_needles_but_the_whole_why_is(tmp_path):
    root = _tracker(tmp_path)
    why = "Acme builds agents for enterprises at scale.\nok\nat scale."
    (root / "tracker" / "jobs" / "2026-10-01-acme-ai-vp-engineering" / "case.yaml").write_text(
        "why: |\n  " + why.replace("\n", "\n  ") + "\nfit: []\n", encoding="utf-8")
    needles = leak.dossier_needles(root)
    assert why in needles
    assert "Acme builds agents for enterprises at scale." in needles
    assert "ok" not in needles and "at scale." not in needles


def test_cli_dossier_needles_do_not_mask_a_vacuous_bundle(tmp_path, capsys):
    root = _tracker(tmp_path)
    data, assets = tmp_path / "data", tmp_path / "assets"
    assets.mkdir()
    _bundles(data, owner={"jobs": [{"status": "applied"}]}, shared={"jobs": []})
    assert cli.main(["--root", str(root), "leak-check", "--data", str(data), "--dir", str(assets)]) == 2
    assert "no needles" in capsys.readouterr().err
