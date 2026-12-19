"""The template leak gate (phase 3 Task 2, spec 6.5): owner terms in any exported file, binaries' strings included, fail the
export. Findings name the file, the kind of term and a count, never the term."""
import json
from pathlib import Path

import pytest

from jobfinder import template_gate
from tests import owner_data

OWNER ="display_name: Quentin Marlowe\nfile_stem: Quentin-Marlowe\ncontact_email: qm@marlowe.example\ngithub_handle: qmarlowe\nsite_url: https://build.marlowe.example\n"
EMPLOYER = {"name": "Vandelay", "domains": ["vandelay.com"], "name_label": "vandelay", "brand_words": ["vandelaylatex"],
            "company_words": ["vandelay"], "outreach_cleared": False}


@pytest.fixture
def owner_root(tmp_path):
    root = tmp_path / "owner"
    (root / "profile").mkdir(parents=True)
    (root / "profile" / "owner.yaml").write_text(OWNER)
    (root / "profile" / "employer.json").write_text(json.dumps(EMPLOYER))
    (root / "profile" / "confidential-terms.txt").write_text("# comment\nProject Zircon\n")
    job = root / "tracker" / "jobs" / "2026-01-01-initrode-vp" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: Initrode\ntitle: VP\n---\n")
    return root


@pytest.fixture
def tree(tmp_path):
    out = tmp_path / "export"
    (out / "docs").mkdir(parents=True)
    (out / "tests").mkdir()
    (out / "docs" / "guide.md").write_text("Nothing personal here.\n")
    return out


def test_terms_come_from_the_owner_files(owner_root):
    terms = template_gate.terms(owner_root)
    assert {"quentin marlowe", "quentin", "marlowe", "quentin-marlowe", "qmarlowe", "build.marlowe.example"} <= terms["owner"]
    assert "qm@marlowe.example" in terms["email"]
    assert {"vandelay", "vandelay.com", "vandelaylatex"} <= terms["employer"]
    assert terms["confidential"] == {"project zircon"} and terms["company"] == {"Initrode"}


def test_a_clean_tree_has_no_findings(owner_root, tree):
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []


def test_a_text_finding_names_the_kind_never_the_term(owner_root, tree):
    (tree / "docs" / "guide.md").write_text("Built by Quentin.\n")
    findings = template_gate.scan(tree, template_gate.terms(owner_root), allow=[])
    assert findings == ["docs/guide.md: owner 1"]
    assert not any("uentin" in f for f in findings)


def test_binary_strings_are_scanned(owner_root, tree):
    (tree / "docs" / "shot.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00tEXtAuthor\x00Quentin Marlowe\x00\xff")
    (tree / "docs" / "wide.bin").write_bytes("vandelay".encode("utf-16-le"))
    findings = template_gate.scan(tree, template_gate.terms(owner_root), allow=[])
    assert "docs/shot.png: owner 1" in findings and "docs/wide.bin: employer 1" in findings


def test_an_allowed_whole_string_passes_but_the_bare_term_does_not(owner_root, tree):
    allowed = "https://qmarlowe.github.io/steadyhand/"
    (tree / "docs" / "guide.md").write_text(f"See {allowed} for the showcase.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[allowed]) == []
    (tree / "docs" / "guide.md").write_text(f"See {allowed} and ask qmarlowe.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[allowed]) == ["docs/guide.md: owner 1"]


def test_company_names_count_in_every_shipped_file_code_and_tests_included(owner_root, tree):
    (tree / "tests" / "fixture.py").write_text('COMPANY = "Initrode"\n')
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["tests/fixture.py: company 1"]
    (tree / "tests" / "fixture.py").write_text("COMPANY = 'Acme'\n")
    (tree / "docs" / "guide.md").write_text("We applied to Initrode.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: company 1"]


@pytest.mark.parametrize("text", ["Initrode Labs", "initrode-labs", "initrode_labs", "InitrodeLabs", "initrodelabs", "Initrode  Labs",
                                  "Initrode\nLabs"])
def test_a_two_word_company_matches_as_slug_and_squashed(owner_root, tree, text):
    job = owner_root / "tracker" / "jobs" / "2026-01-07-initrode-labs-x" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: Initrode Labs\ntitle: X\n---\n")
    (tree / "tests" / "fixture.py").write_text(f"# {text}\n")
    found = [f for f in template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) if "company" in f]
    assert found == ["tests/fixture.py: company 1"]


def test_a_case_study_link_token_is_a_term(owner_root, tree):
    (owner_root / "tracker" / "links.yaml").write_text(
        "links:\n- token: Qz7_testToken-abc123XY\n  kind: company\n  revoked: null\n- token: Rv9_revokedTok-zz11\n  kind: general\n  revoked: 2026-01-02\n")
    assert template_gate.terms(owner_root)["token"] == {"Qz7_testToken-abc123XY", "Rv9_revokedTok-zz11"}  # revoked ones too
    (tree / "docs" / "smoke.md").write_text("for t in Qz7_testToken-abc123XY; do curl /c/$t; done\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/smoke.md: token 1"]


def test_a_tracker_job_id_is_a_term(owner_root, tree):
    assert "2026-01-01-initrode-vp" in template_gate.terms(owner_root)["jobid"]
    (tree / "tests" / "fixture.py").write_text('ID = "2026-01-01-initrode-vp"\n')
    assert "tests/fixture.py: jobid 1" in template_gate.scan(tree, template_gate.terms(owner_root), allow=[])


SIX_WORDS = ("fetch", "meta", "modal", "north", "ramp", "writer")


def test_common_words_come_from_a_never_shipped_profile_file(owner_root):
    (owner_root / "profile" / "gate-common-words.txt").write_text("# ordinary words a tracked company is called\nFetch\n\n  meta  \n")
    assert template_gate.terms(owner_root)["common_words"] == {"fetch", "meta"}


def test_an_absent_common_words_file_is_the_empty_set(owner_root):
    assert template_gate.terms(owner_root)["common_words"] == set()
    assert template_gate.terms(owner_root / "nobody")["common_words"] == set()


def test_the_gate_module_names_no_company_word_list():
    source = Path(template_gate.__file__).read_text(encoding="utf-8")
    assert not [word for word in SIX_WORDS if f'"{word}"' in source or f"'{word}'" in source]
    assert not hasattr(template_gate, "COMMON_WORDS")


def test_the_common_words_file_never_ships():
    from jobfinder import template_manifest
    manifest = template_manifest.load(Path(__file__).resolve().parents[1])
    assert manifest.never_ships("profile/gate-common-words.txt")


def test_a_company_that_is_an_ordinary_word_is_checked_everywhere_without_the_file(owner_root, tree):
    job = owner_root / "tracker" / "jobs" / "2026-01-08-fetch-y" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: Fetch\ntitle: Y\n---\n")
    (tree / "tests" / "fixture.py").write_text("# Fetch the page.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["tests/fixture.py: company 1"]


def test_a_company_that_is_an_ordinary_word_is_checked_only_where_a_person_reads_it(owner_root, tree):
    (owner_root / "profile" / "gate-common-words.txt").write_text("fetch\n")
    job = owner_root / "tracker" / "jobs" / "2026-01-08-fetch-y" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: Fetch\ntitle: Y\n---\n")
    (tree / "tests" / "fixture.py").write_text("# Fetch the page, then fetch it again; the fetch-agent.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []
    (tree / "docs" / "guide.md").write_text("We looked at Fetch.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: company 1"]


def test_an_ordinary_word_company_inside_an_identifier_is_not_a_hit(owner_root, tree):
    """A common-word company is checked as a capitalised word in prose; a camel-case identifier (WebFetch, showModal) is not
    a mention of the company, so the camel-case edge the other terms get does not apply to it."""
    (owner_root / "profile" / "gate-common-words.txt").write_text("fetch\nmodal\nramp\n")
    for company in ("Fetch", "Modal", "Ramp"):
        job = owner_root / "tracker" / "jobs" / f"2026-01-08-{company.lower()}-y" / "job.md"
        job.parent.mkdir(parents=True)
        job.write_text(f"---\ncompany: {company}\ntitle: Y\n---\n")
    (tree / "docs" / "guide.md").write_text('Use WebFetch; call dialog.showModal(); "tonalRamp": [] and FetchTool.\n')
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []
    (tree / "docs" / "guide.md").write_text("We looked at Fetch, Modal and Ramp.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: company 3"]


def test_files_that_list_tool_and_host_vendors_are_exempt_from_company_terms_only(owner_root, tree):
    assert "jobfinder/platforms.py" in template_gate.VENDOR_LISTS
    assert "site/cloudflare-env.d.ts" in template_gate.VENDOR_LISTS  # generated by `wrangler types`: names Workers AI vendors
    (tree / "jobfinder").mkdir()
    (tree / "jobfinder" / "platforms.py").write_text('HOSTS = ["initrode", "Initrode"]  # and Quentin\n')
    (tree / "jobfinder" / "other.py").write_text('HOSTS = ["Initrode"]\n')
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == [
        "jobfinder/other.py: company 1", "jobfinder/platforms.py: owner 1"]


FACT_SHEET = ("# Facts\n\n## Identity\nQuentin Marlowe · Brookhaven, OR (Oregon on-site/hybrid or US-remote; USER 2026-10-10) · "
              "qm@marlowe.example\n\n## Work\nBrookhaven shipped it.\n")


def test_location_terms_come_from_the_identity_line_of_the_fact_sheet(owner_root, tree):
    (owner_root / "profile" / "fact-sheet.md").write_text(FACT_SHEET)
    terms = template_gate.terms(owner_root)
    assert terms["location"] == {"brookhaven"}  # the state code is too short; a state named only in the note is not a term
    (tree / "tests" / "fixture.py").write_text("CITY = 'brookhaven'\n")
    (tree / "docs" / "guide.md").write_text("Based in BROOKHAVEN. Oregon is a state.\n")
    findings = template_gate.scan(tree, terms, allow=[])
    assert findings == ["docs/guide.md: location 1", "tests/fixture.py: location 1"]


def test_a_state_written_in_full_after_the_city_counts(owner_root):
    (owner_root / "profile" / "fact-sheet.md").write_text("## Identity\nQ M · Brookhaven, Oregon · x\n")
    assert template_gate.terms(owner_root)["location"] == {"brookhaven", "oregon"}


def test_short_city_and_state_words_are_not_location_terms(owner_root):
    (owner_root / "profile" / "fact-sheet.md").write_text("## Identity\nQ M · Ely, NV · x\n")
    assert template_gate.terms(owner_root)["location"] == set()


def test_a_short_company_name_matches_as_written_only(owner_root, tree):
    job = owner_root / "tracker" / "jobs" / "2026-01-09-ab-z" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: AB\ntitle: Z\n---\n")
    (tree / "tests" / "fixture.py").write_text("# ab and ab-c are ordinary here\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []
    (tree / "tests" / "fixture.py").write_text("# AB here\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["tests/fixture.py: company 1"]


def test_a_fact_sheet_without_an_identity_city_gives_no_location_terms(owner_root):
    (owner_root / "profile" / "fact-sheet.md").write_text("## Identity\nQuentin Marlowe · remote\n")
    assert template_gate.terms(owner_root)["location"] == set()


def _never_open(monkeypatch, name):
    import builtins
    import io
    real_open, real_io_open = builtins.open, io.open

    def guard(real):
        def wrapped(file, *args, **kwargs):
            assert Path(str(file)).name != name, f"{name} was opened"
            return real(file, *args, **kwargs)
        return wrapped
    monkeypatch.setattr(builtins, "open", guard(real_open))
    monkeypatch.setattr(io, "open", guard(real_io_open))
    real_path_open = Path.open

    def path_open(self, *args, **kwargs):
        assert self.name != name, f"{name} was opened"
        return real_path_open(self, *args, **kwargs)
    monkeypatch.setattr(Path, "open", path_open)


def test_private_comp_is_never_opened_by_the_gate(owner_root, monkeypatch):
    (owner_root / "profile" / "private-comp.md").write_text("notes: someone@leaky.example\n")
    (owner_root / "profile" / "fact-sheet.md").write_text(FACT_SHEET)
    _never_open(monkeypatch, "private-comp.md")
    found = template_gate.terms(owner_root)
    assert "someone@leaky.example" not in found["email"]


def test_emails_come_only_from_the_named_files(owner_root):
    profile = owner_root / "profile"
    (profile / "fact-sheet.md").write_text(FACT_SHEET)
    (profile / "answer-bank.yaml").write_text("- key: contact\n  value: bank@marlowe.example\n")
    (profile / "search-criteria.md").write_text("mail crit@marlowe.example\n")
    (profile / "resumes" / "master").mkdir(parents=True)
    (profile / "resumes" / "master" / "resume.md").write_text("resume@marlowe.example\n")
    (owner_root / "tracker" / "contacts").mkdir()
    (owner_root / "tracker" / "contacts" / "pat.md").write_text("pat@vendor.example\n")
    emails = template_gate.terms(owner_root)["email"]
    assert {"qm@marlowe.example", "bank@marlowe.example", "pat@vendor.example"} <= emails
    assert not emails & {"crit@marlowe.example", "resume@marlowe.example"}


def test_a_file_name_is_scanned_and_the_finding_hides_the_term(owner_root, tree):
    (tree / "docs" / "Quentin-notes.md").write_text("clean\n")
    (tree / "docs" / "vandelay_plan.md").write_text("clean\n")
    findings = template_gate.scan(tree, template_gate.terms(owner_root), allow=[])
    assert findings == ["docs/***-notes.md: filename-owner 1", "docs/***_plan.md: filename-employer 1"]


def test_a_path_with_a_term_is_masked_in_every_finding_line(owner_root, tree):
    (tree / "docs" / "Quentin-notes.md").write_text("Built by Quentin.\n")
    (tree / "docs" / "vandelay.gz").write_bytes(b"\x1f\x8b\x08\x00garbage-not-deflate")
    findings = template_gate.scan(tree, template_gate.terms(owner_root), allow=[])
    assert findings == ["docs/***-notes.md: filename-owner 1", "docs/***-notes.md: owner 1",
                        "docs/***.gz: filename-employer 1", "docs/***.gz: unreadable 1"]
    assert not any("uentin" in f or "andelay" in f for f in findings)


def test_a_symlink_target_is_scanned(owner_root, tree):
    (tree / "docs" / "link").symlink_to("/Users/quentin/secret")
    (tree / "docs" / "fine").symlink_to("guide.md")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/link: symlink-owner 1"]


def _scan_one(tree, name, data, terms=None):
    (tree / "docs" / name).write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))
    found = template_gate.scan(tree, terms or {"employer": {"vandelay"}, "confidential": {"project zircon"}, "owner": {"zoë"}}, allow=[])
    return [finding for finding in found if finding.startswith(f"docs/{name}:")]


@pytest.mark.parametrize("text", ["Vand&#101;lay", "&#x56;andelay", "Van​delay", "Van­delay",
                                  r"Vandelay", r"Vandelay😀", "VANDELAY", "Ｖａｎｄｅｌａｙ"])
def test_text_is_normalised_before_matching(tree, text):
    assert _scan_one(tree, "n.md", f"x {text} x\n") == ["docs/n.md: employer 1"]


def test_a_multi_word_term_split_by_a_line_or_a_join_is_found(tree):
    for text in ("Project\nZircon", "Project   Zircon", "project_zircon", "ProjectZircon", "project-zircon"):
        assert _scan_one(tree, "n.md", f"x {text} x\n") == ["docs/n.md: confidential 1"]


@pytest.mark.parametrize("kind,term,text", [
    ("employer", "vandelay", "VandelayResume"), ("employer", "vandelay", "resumeVandelay"), ("employer", "vandelay", "fileVandelayTwo"),
    ("owner", "quentin", "QuentinStyle"), ("owner", "quentin marlowe", "QuentinMarloweResume"), ("owner", "quentin", "styleQuentin"),
    ("confidential", "project zircon", "ProjectZirconPlan"),
    ("email", "qm@marlowe.example", "mailtoQm@marlowe.exampleX"),
    ("company", "Initrode", "InitrodeTechnologies"), ("company", "Initrode", "theInitrodeTeam"), ("company", "Initrode", "initrodeTechnologies"),
])
def test_a_camel_case_join_is_a_word_edge_for_terms_of_four_or_more_characters(tree, kind, term, text):
    found = _scan_one(tree, "n.md", f"x {text} x\n", terms={kind: {term}})
    assert found == [f"docs/n.md: {kind} 1"], text


@pytest.mark.parametrize("kind,term,text", [
    ("employer", "vandelay", "Vandelays"), ("employer", "vandelay", "Vandelayed"), ("employer", "vandelay", "vandelayresume"),
    ("employer", "vandelay", "VANDELAYRESUME"), ("owner", "quentin", "Quentinesque"), ("owner", "quentin", "xquentin"),
    ("owner", "amy", "AmyStyle"), ("owner", "amy", "TeamAmy"),  # three characters: strict edges
    ("company", "Initrode", "Initrodes"), ("company", "Initrode", "XInitrode"),
])
def test_ordinary_continuations_are_not_a_camel_case_edge(tree, kind, term, text):
    assert _scan_one(tree, "n.md", f"x {text} x\n", terms={kind: {term}}) == [], text


def test_an_nfd_accented_term_is_found(tree):
    assert _scan_one(tree, "n.md", "caf zoë x\n") == ["docs/n.md: owner 1"]


def test_utf16_big_endian_text_ending_on_the_term_is_found(tree):
    assert _scan_one(tree, "n.bin", b"\x00\xff" + "vandelay".encode("utf-16-be")) == ["docs/n.bin: employer 1"]
    assert _scan_one(tree, "m.bin", b"\x00\xff" + "vandelay".encode("utf-16-le")) == ["docs/m.bin: employer 1"]


def _png(*chunks):
    import struct
    import zlib
    out = b"\x89PNG\r\n\x1a\n"
    for kind, body in chunks:
        out += struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    return out


def test_a_gzip_file_is_decompressed_and_scanned(tree):
    import gzip
    assert _scan_one(tree, "n.gz", gzip.compress(b"hello vandelay there")) == ["docs/n.gz: employer 1"]
    assert _scan_one(tree, "ok.gz", gzip.compress(b"hello there")) == []


def test_a_zip_member_is_decompressed_and_scanned(tree):
    import io
    import zipfile
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("notes.txt", "see vandelay in this long sentence " * 3)
    assert _scan_one(tree, "n.zip", buffer.getvalue()) == ["docs/n.zip: employer 3"]


def test_a_zip_holding_a_gzip_holding_a_term_is_followed(tree):
    import gzip
    import io
    import zipfile
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as archive:
        archive.writestr("inner.gz", gzip.compress(b"vandelay"))
    assert _scan_one(tree, "n.zip", buffer.getvalue()) == ["docs/n.zip: employer 1"]


def test_a_png_compressed_text_chunk_is_scanned(tree):
    import zlib
    ztxt = b"Comment\x00\x00" + zlib.compress(b"made at vandelay")
    itxt = b"Description\x00\x01\x00\x00\x00" + zlib.compress(b"project zircon")
    data = _png((b"IHDR", b"\x00" * 13), (b"zTXt", ztxt), (b"iTXt", itxt), (b"IEND", b""))
    assert _scan_one(tree, "n.png", data) == ["docs/n.png: employer 1", "docs/n.png: confidential 1"]


def test_a_pdf_flate_stream_is_scanned(tree):
    import zlib
    body = zlib.compress(b"BT (vandelay) Tj ET")
    pdf = b"%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length " + str(len(body)).encode() + b" >>\nstream\n" + body + b"\nendstream\nendobj\n%%EOF\n"
    assert _scan_one(tree, "n.pdf", pdf) == ["docs/n.pdf: employer 1"]


def test_a_base64_data_uri_is_decoded_and_scanned(tree):
    import base64
    payload = base64.b64encode(b"<svg><text>made at vandelay</text></svg>").decode("ascii")
    assert _scan_one(tree, "n.html", f'<img src="data:image/svg+xml;base64,{payload}">\n') == ["docs/n.html: employer 1"]


def _b64(raw: bytes, *, urlsafe=False) -> str:
    import base64
    return (base64.urlsafe_b64encode if urlsafe else base64.b64encode)(raw).decode("ascii")


def test_a_line_wrapped_base64_data_uri_is_decoded_whole(tree):
    payload = _b64(b"<svg><text>some padding text to wrap, then made at vandelay</text></svg>")
    wrapped = "\n".join(payload[i:i + 24] for i in range(0, len(payload), 24))
    assert _scan_one(tree, "n.html", f'<img src="data:image/svg+xml;base64,{wrapped}">\n') == ["docs/n.html: employer 1"]
    spaced = " ".join(payload[i:i + 17] for i in range(0, len(payload), 17))
    assert _scan_one(tree, "s.html", f'<img src="data:image/svg+xml;base64,{spaced}">\n') == ["docs/s.html: employer 1"]


def test_prose_after_a_wrapped_data_uri_is_still_scanned(tree):
    payload = _b64(b"nothing to see in this picture at all")
    wrapped = "\n".join(payload[i:i + 16] for i in range(0, len(payload), 16))
    assert _scan_one(tree, "n.md", f"data:image/png;base64,{wrapped}\n\nVandelay wrote this.\n") == ["docs/n.md: employer 1"]


def test_the_base64_marker_is_matched_in_any_case(tree):
    payload = _b64(b"<svg><text>made at vandelay</text></svg>")
    assert _scan_one(tree, "n.html", f'<img src="data:image/svg+xml;BASE64,{payload}">\n') == ["docs/n.html: employer 1"]
    assert _scan_one(tree, "m.html", f'<img src="DATA:image/svg+xml;Base64,{payload}">\n') == ["docs/m.html: employer 1"]


def test_a_base64url_data_uri_payload_is_decoded(tree):
    raw = b"\xfb\xff\xfe<svg><text>made at vandelay</text></svg>"
    payload = _b64(raw, urlsafe=True)
    assert "-" in payload or "_" in payload
    assert _scan_one(tree, "n.html", f'<img src="data:image/svg+xml;base64,{payload}">\n') == ["docs/n.html: employer 1"]
    assert _scan_one(tree, "m.html", f'<img src="data:image/svg+xml;base64,{payload.rstrip("=")}">\n') == ["docs/m.html: employer 1"]


def test_base64_characters_never_spell_a_short_company_by_chance(tree):
    page = '<img src="data:image/png;base64,mlkoX8Tgkozf/Zq+po8bJHhP">\n<p>Zq wrote this</p>\n'
    assert _scan_one(tree, "n.html", page, terms={"company": {"Zq"}}) == ["docs/n.html: company 1"]  # the prose, not the payload
    broken = '<img src="data:image/png;base64,mlkoX8Tgkozf/Zq+po8bJHhP+vuq4wce9c1w7==">\n'  # does not decode: read as text
    assert _scan_one(tree, "m.html", broken, terms={"company": {"Zq"}}) == ["docs/m.html: company 1"]


@pytest.mark.parametrize("name,data", [
    ("bad.gz", b"\x1f\x8b\x08\x00garbage-not-deflate"),
    ("bad.zip", b"PK\x03\x04not a real archive"),
    ("bad.png", _png((b"IHDR", b"\x00" * 13), (b"zTXt", b"Comment\x00\x00not-zlib"), (b"IEND", b""))),
    ("bad.pdf", b"%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\nnot-zlib\nendstream\n"),
    ("odd.pdf", b"%PDF-1.4\n1 0 obj\n<< /Filter /LZWDecode >>\nstream\nxx\nendstream\n"),
    ("a.7z", b"7z\xbc\xaf\x27\x1c\x00\x04rest"),
])
def test_a_container_that_cannot_be_read_is_a_finding_not_a_pass(tree, name, data):
    assert _scan_one(tree, name, data) == [f"docs/{name}: unreadable 1"]


def test_a_well_formed_png_without_text_passes(tree):
    assert _scan_one(tree, "ok.png", _png((b"IHDR", b"\x00" * 13), (b"IDAT", b"\x78\x9c\x03\x00\x00\x00\x00\x01"), (b"IEND", b""))) == []


def test_tool_names_are_never_company_terms(owner_root):
    job = owner_root / "tracker" / "jobs" / "2026-01-02-anthropic-x" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: Anthropic\ntitle: X\n---\n")
    assert "Anthropic" not in template_gate.terms(owner_root)["company"]


def test_no_owner_files_mean_no_terms_and_a_required_gate_refuses(tmp_path, tree):
    empty = template_gate.terms(tmp_path / "nobody")
    assert all(not values for values in empty.values())
    assert template_gate.scan(tree, empty, allow=[]) == []
    with pytest.raises(ValueError, match="no owner terms"):
        template_gate.scan(tree, empty, allow=[], require_terms=True)


def test_allow_file_reads_whole_lines_and_skips_comments(tmp_path):
    path = tmp_path / "leak-allow.txt"
    path.write_text("# ruling 2026-11-05\nhttps://a.example/x\n\n")
    assert template_gate.read_allow(path) == ["https://a.example/x"]


def test_company_names_match_as_written_so_ordinary_words_pass(owner_root, tree):
    (owner_root / "profile" / "gate-common-words.txt").write_text("fetch\n")
    job =owner_root / "tracker" / "jobs" / "2026-01-03-fetch-x" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: Fetch\ntitle: X\n---\n")
    (tree / "docs" / "guide.md").write_text("Run git fetch origin first.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []
    (tree / "docs" / "guide.md").write_text("We looked at Fetch.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: company 1"]


@pytest.mark.parametrize("vendor", ["Oracle", "Rippling", "Workday", "iCIMS", "SmartRecruiters", "Taleo", "Avature"])
def test_ats_vendors_are_tools_not_companies(owner_root, vendor):
    job = owner_root / "tracker" / "jobs" / f"2026-01-04-{vendor.lower()}-x" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text(f"---\ncompany: {vendor}\ntitle: X\n---\n")
    assert vendor not in template_gate.terms(owner_root)["company"]


def test_profile_checks_scripts_are_not_an_email_source(owner_root):
    (owner_root / "profile" / "checks").mkdir()
    (owner_root / "profile" / "checks" / "golden.py").write_text("SAMPLE = 'x@acme.ai'\n")
    assert "x@acme.ai" not in template_gate.terms(owner_root)["email"]


def test_short_terms_by_chance_inside_binary_noise_do_not_count(owner_root, tree):
    """Compressed image and video bytes spell short words by chance (a two-letter company name); binaries are read as
    printable runs of 6+ characters, as strings(1) reads them, so a real embedded name still counts."""
    job = owner_root / "tracker" / "jobs" / "2026-01-05-zq-x" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: ZQ\ntitle: X\n---\n")
    (tree / "docs" / "noise.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00\x91ZQ\x07\xfe\xff")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []


def test_short_terms_are_not_matched_inside_binaries(owner_root, tree):
    job = owner_root / "tracker" / "jobs" / "2026-01-06-zq-y" / "job.md"
    job.parent.mkdir(parents=True)
    job.write_text("---\ncompany: ZQ\ntitle: Y\n---\n")
    (tree / "docs" / "clip.mp4").write_bytes(b"\x00\x00ftypisom\x00\x91--ZQ--longrun\x00")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []
    (tree / "docs" / "guide.md").write_text("We looked at ZQ.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: company 1"]


# --- fix pass: past employers, phone, profile hosts, contacts, other letter cases, whole-address allow entries ---

HISTORY_SHEET = (
    "# Facts\n\n## Identity\nQuentin Marlowe · Brookhaven, OR · qm@marlowe.example · +1 (555) 010-4477\n\n"
    "## Vandelay Industries — Director of Imports. Mar 2022–present, Brookhaven OR.\nLatex.\n\n"
    "## Globex Corporation — VP Engineering. Jun 2017–Mar 2022, Springfield.\nBolts.\n\n"
    "## Global Widgets — Engineer. Oct 2015–Jun 2017, Ogdenville.\nWidgets.\n\n"
    "## Ace Labs — Intern. Sep 2010–Jul 2013, Shelbyville.\nPranks.\n\n"
    "## Education\nA school.\n\n## Personal work (site — name)\nNot a role.\n")


def test_past_employers_come_from_the_role_headings_of_the_fact_sheet(owner_root):
    (owner_root / "profile" / "gate-common-words.txt").write_text("global\n")
    (owner_root / "profile" / "fact-sheet.md").write_text(HISTORY_SHEET)
    history = template_gate.terms(owner_root)["history"]
    assert {"Globex Corporation", "Globex", "Global Widgets", "Ace Labs", "Vandelay Industries"} <= history
    assert "Global" not in history  # the first word is an ordinary word (profile/gate-common-words.txt)
    assert "Ace" not in history  # a first word needs four letters
    assert not history & {"Education", "Personal work (site", "Identity"}


def test_a_past_employer_is_found_in_every_letter_case_and_the_finding_hides_it(owner_root, tree):
    (owner_root / "profile" / "fact-sheet.md").write_text(HISTORY_SHEET)
    (tree / "docs" / "guide.md").write_text("Worked at GLOBEX CORPORATION, then globex, then Globex.\n")
    findings = template_gate.scan(tree, template_gate.terms(owner_root), allow=[])
    assert findings == ["docs/guide.md: history 3"]
    assert not any("lobex" in f for f in findings)


def test_the_first_word_of_a_past_employer_alone_is_a_hit(owner_root, tree):
    (owner_root / "profile" / "fact-sheet.md").write_text(HISTORY_SHEET)
    (tree / "tests" / "fixture.py").write_text("HIGHLIGHT = '(Globex, shipped bolts)'\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["tests/fixture.py: history 1"]


def test_a_past_employer_that_is_a_tool_name_is_not_a_term(owner_root):
    (owner_root / "profile" / "fact-sheet.md").write_text("## Google — Engineer. Sep 2010–Jul 2013, Bay Area.\nx\n")
    assert not template_gate.terms(owner_root)["history"]


def test_no_fact_sheet_means_no_history_phone_or_contact_terms(owner_root):
    found = template_gate.terms(owner_root)
    assert found["history"] == set() and found["phone"] == set() and found["contact"] == set()


def test_the_phone_comes_from_the_identity_line_and_the_bank_as_digits(owner_root):
    (owner_root / "profile" / "fact-sheet.md").write_text(HISTORY_SHEET)
    (owner_root / "profile" / "answer-bank.yaml").write_text(
        "version: 1\nentries:\n  - key: phone\n    question: Phone\n    value: '555.010.8899'\n    policy: fill\n"
        "  - key: salary\n    question: Salary\n    value: '2025550100'\n    policy: always-ask\n")
    assert template_gate.terms(owner_root)["phone"] == {"5550104477", "5550108899"}


@pytest.mark.parametrize("text", ["555-010-4477", "(555) 010 4477", "5550104477", "+1 555 010 4477", "1-555-010-4477", "555.010.4477",
                                  "555 010\n4477"])
def test_the_phone_is_found_whatever_the_separators(owner_root, tree, text):
    (owner_root / "profile" / "fact-sheet.md").write_text(HISTORY_SHEET)
    (tree / "docs" / "guide.md").write_text(f"Call {text} now.\n")
    findings = template_gate.scan(tree, template_gate.terms(owner_root), allow=[])
    assert findings == ["docs/guide.md: phone 1"]
    assert not any("555" in f or "4477" in f for f in findings)


@pytest.mark.parametrize("text", ["5550104478", "85550104477", "55501044770", "id 1555010447712"])
def test_a_longer_or_different_digit_run_is_not_the_phone(owner_root, tree, text):
    (owner_root / "profile" / "fact-sheet.md").write_text(HISTORY_SHEET)
    (tree / "docs" / "guide.md").write_text(f"Number {text} here.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []


def test_profile_hosts_come_from_the_website_and_linkedin_addresses(owner_root, tree):
    (owner_root / "profile" / "owner.yaml").write_text(
        OWNER + "website: https://www.qm-works.example/about\nlinkedin: https://www.linkedin.com/in/qm-9x41/\n")
    assert template_gate.terms(owner_root)["profile"] == {"qm-works.example", "linkedin.com/in/qm-9x41", "qm-9x41"}
    (tree / "docs" / "guide.md").write_text("See https://qm-works.example/x and linkedin.com/in/QM-9X41/.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: profile 2"]
    (tree / "docs" / "guide.md").write_text("See linkedin.com for tips and https://www.linkedin.com/in/someone-else.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []


def test_contact_names_come_from_tracker_contacts(owner_root, tree):
    (owner_root / "tracker" / "contacts").mkdir()
    (owner_root / "tracker" / "contacts" / "pat.md").write_text("---\nname: Pat Vendor\nkind: recruiter\ncompany: Acme\n---\n")
    (owner_root / "tracker" / "contacts" / "bare.md").write_text("---\nname: Prince\nkind: recruiter\n---\n")
    assert template_gate.terms(owner_root)["contact"] == {"pat vendor"}  # one word is too common to be a term
    (tree / "docs" / "guide.md").write_text("Thanks, PAT VENDOR.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: contact 1"]


def _tracked(owner_root, company):
    job = owner_root / "tracker" / "jobs" / f"2026-01-20-{company.lower().replace(' ', '-')}-x" / "job.md"
    job.parent.mkdir(parents=True, exist_ok=True)
    job.write_text(f"---\ncompany: {company}\ntitle: X\n---\n")


@pytest.mark.parametrize("text", ["NORTHWIND TRADERS ships", "Northwind Traders ships", "northwind traders ships",
                                  "NORTHWIND-TRADERS", "NorthwindTraders", "northwind_traders"])
def test_company_names_match_in_upper_and_title_case_too(owner_root, tree, text):
    _tracked(owner_root, "northwind traders")  # written in lower case on the tracker
    (tree / "tests" / "fixture.py").write_text(f"# {text}\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["tests/fixture.py: company 1"]


def test_an_all_caps_company_name_is_a_hit(owner_root, tree):
    _tracked(owner_root, "Acme")
    (tree / "docs" / "guide.md").write_text("ACME corp\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: company 1"]


def test_an_ordinary_word_company_stays_as_written_only(owner_root, tree):
    (owner_root / "profile" / "gate-common-words.txt").write_text("fetch\n")
    _tracked(owner_root, "Fetch")
    (tree / "docs" / "guide.md").write_text("FETCH the page. fetch it. Use FetchTool.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == []
    (tree / "docs" / "guide.md").write_text("We looked at Fetch.\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=[]) == ["docs/guide.md: company 1"]


ALLOW = ["https://qmarlowe.github.io/steadyhand/", "https://qmarlowe.github.io/steadyhand/guide/",
         "https://github.com/qmarlowe/steadyhand", "https://github.com/qmarlowe/steadyhand.git", "Copyright (c) 2026 Quentin Marlowe"]


@pytest.mark.parametrize("text", ["https://github.com/qmarlowe/steadyhand-private-notes",
                                  "https://qmarlowe.github.io/steadyhand/anything.html",
                                  "https://github.com/qmarlowe/steadyhand/../job-finder",
                                  "https://qmarlowe.github.io/steadyhand/?who=x",
                                  "https://github.com/qmarlowe/steadyhand.gitx",
                                  "Copyright (c) 2026 Quentin Marlowes"])
def test_an_allow_entry_is_only_a_whole_address(owner_root, tree, text):
    (tree / "docs" / "guide.md").write_text(f"See {text} now.\n")
    findings = template_gate.scan(tree, template_gate.terms(owner_root), allow=ALLOW)
    assert findings and findings[0].startswith("docs/guide.md: owner ")


@pytest.mark.parametrize("text", ['<a href="https://qmarlowe.github.io/steadyhand/">x</a>',
                                  "(https://qmarlowe.github.io/steadyhand/guide/)", "<https://github.com/qmarlowe/steadyhand>",
                                  "git clone https://github.com/qmarlowe/steadyhand.git my-search",
                                  "Clone https://github.com/qmarlowe/steadyhand.", "see https://github.com/qmarlowe/steadyhand, then",
                                  "https://github.com/qmarlowe/steadyhand", "Copyright (c) 2026 Quentin Marlowe",
                                  "https://qmarlowe.github.io/steadyhand/\nnext line"])
def test_a_whole_address_followed_by_a_boundary_is_allowed(owner_root, tree, text):
    (tree / "docs" / "guide.md").write_text(text + "\n")
    assert template_gate.scan(tree, template_gate.terms(owner_root), allow=ALLOW) == []


@owner_data.private_repo_only
def test_the_shipped_allow_file_lists_every_address_the_pages_test_allows():
    """The showcase test (template/overlay/tests/test_pages_public.py) lets exactly these addresses carry the account name in a tag;
    the export gate's allow file must list the same whole addresses, so the two cannot drift apart."""
    import re
    repo = Path(__file__).resolve().parents[1]
    pages = (repo / "template" / "overlay" / "tests" / "test_pages_public.py").read_text(encoding="utf-8")
    site = re.search(r'^SITE_URL = "([^"]+)"', pages, re.M).group(1)
    motion = re.search(r'^MAKE_MOTION_URL = "([^"]+)"', pages, re.M).group(1)
    allow = template_gate.read_allow(repo / template_gate.ALLOW_FILE)
    assert {site, f"{site}guide/", f"{site}og-image.jpg", motion} <= set(allow)


# Speed without narrowing (2026-12-19): with 214 companies and 174 job ids the gate took eight minutes over the export and CI's test job
# timed out. Each kind's pattern now drops, per text, the terms whose first word cannot occur there; its full alternation (`regex`) stays
# the definition, and these tests hold the faster count to it exactly.
PRUNE_CASES = [
    # Each special spelling stands alone in its text, so a fold that misses it drops the term and the counts differ.
    ({"kelvin labs"}, False, "the Kelvin Labs report"),  # the Kelvin sign matches k under re.IGNORECASE
    ({"stark"}, False, "a ſtark claim"),  # the long s matches s
    ({"initrode"}, False, "İnitrode"),  # the dotted capital I matches i
    ({"initrode"}, False, "ınitrode"),  # the dotless i matches i
    ({"zürich", "zug"}, False, "ZÜRICH, Zürich, ZUG"),  # a non-ASCII term
    ({"οδός"}, False, "ΟΔΌΣ and οδόσ"),  # final and medial sigma
    ({"acme corp", "acme", "corp tools", "zeta"}, False, "acme corp tools, AcmeCorp, acme_corp, zeta-acme"),
    ({"vandelay"}, False, "resumeVandelay VandelayResume vandelays"),
    ({"2026-01-01-initrode-vp", "2026-01-02-acme-vp"}, False, "see 2026-01-01-initrode-vp and 2026-01-01-INITRODE-VP"),
    ({"Initrode", "initrode", "INITRODE", "Acme"}, True, "INITRODE and initrode, Initrode; acme"),
    ({"Initrode Labs", "initrode labs"}, True, "Initrode  Labs, initrode_labs, InitrodeLabs, INITRODE LABS"),
    ({"quentin marlowe", "quentin", "marlowe"}, False, "Quentin Marlowe, quentin-marlowe, Marlowe"),
    ({" ", "acme"}, False, "acme -- here."),  # a blank term matches at every boundary and is never dropped
    ({"Zürich", "Zug"}, True, "Zürich and ZÜRICH and Zug"),  # a case-sensitive non-ASCII term
    ({"ſtraße"}, False, "ſtraße and STRAßE"),  # a non-ASCII case-insensitive term
    ({"of acme", "of zeta"}, False, "made of ACME"),  # the needle is the longest word, not the first
]


@pytest.mark.parametrize("words,case_sensitive,text", PRUNE_CASES)
def test_a_pruned_count_matches_exactly_what_the_full_alternation_matches(words, case_sensitive, text):
    pattern = template_gate._pattern(words, case_sensitive=case_sensitive)
    assert pattern.findall(text) == pattern.regex.findall(text)
    assert pattern.regex.findall(text), "each case must match something, or it proves nothing"


def test_pruning_agrees_with_the_full_alternation_on_random_text():
    import random
    rng = random.Random(20261219)
    alphabet = list("abcdefgikls KLS_-.\n") + ["K", "ſ", "İ", "ı", "Ü", "ü"]
    words = {"kelvin", "stark", "initrode", "acme corp", "lis", "zürich", "ab-12"}
    for case_sensitive in (False, True):
        pattern = template_gate._pattern(words, case_sensitive=case_sensitive)
        for _ in range(400):
            parts = [rng.choice(alphabet) for _ in range(rng.randint(0, 40))]
            for _ in range(rng.randint(0, 3)):
                term = rng.choice(sorted(words))
                parts.insert(rng.randint(0, len(parts)), rng.choice([term, term.upper(), term.title()]))
            text = "".join(parts)
            assert pattern.findall(text) == pattern.regex.findall(text), text


def test_a_large_clean_file_with_many_terms_scans_in_seconds(tmp_path):
    import time
    found = {"company": {f"Qz{n:04d}corp" for n in range(500)}, "jobid": {f"2026-01-{n:03d}-vendor-vp" for n in range(200)},
             "owner": {"quentin marlowe"}}
    out = tmp_path / "export"
    (out / "docs").mkdir(parents=True)
    (out / "docs" / "big.md").write_text("the quick brown fox jumps over the lazy dog 2026 ok\n" * 20000)
    start = time.perf_counter()
    assert template_gate.scan(out, found, allow=[]) == []
    assert time.perf_counter() - start < 10  # the full alternation took over a minute here; the pruned count takes well under a second
