"""The slash-command clip on the showcase must stay true: what it shows is what the commands in this repository do and print.

The clip is drawn in code (pages/index.html, pages/src/clip.js), so nobody re-records it when a command changes. These tests read its
text and compare it with the skills, the onboarding checklist, the score bands and a real `jf status`.
"""
from __future__ import annotations

import html
import re
from datetime import date
from pathlib import Path

import pytest

from jobfinder import index, init_workspace, onboard, score, store

REPO = Path(__file__).resolve().parent.parent
PAGE = REPO / "pages" / "index.html"
SKILLS = REPO / ".agents" / "skills"
COMMAND = re.compile(r"/(jf-[a-z-]+)")

pytestmark = pytest.mark.skipif(not PAGE.is_file(), reason="no showcase here: a copy may delete pages/")


def _section() -> str:
    source = PAGE.read_text(encoding="utf-8")
    return source.split('<section class="type" id="commands"')[1].split("</section>")[0]


def _text(fragment: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", fragment))).strip()


def _beats() -> list[list[str]]:
    """The terminal's lines, one list per beat."""
    beats = re.split(r'<div class="beat"[^>]*>', _section())[1:]
    return [[_text(line) for line in re.findall(r"<p\b[^>]*>(.*?)</p>", beat.split("</div>")[0], re.S)] for beat in beats]


def _drawing() -> str:
    return _section().split('<div class="clip__screen" aria-hidden="true">')[1].split('<div class="clip__controls"')[0]


def test_the_clip_plays_the_four_commands_in_order():
    assert [COMMAND.search(beat[0])[1] for beat in _beats()] == ["jf-start", "jf-find-jobs", "jf-apply", "jf-status"]


def test_every_command_the_section_names_is_a_skill_here():
    names = set(COMMAND.findall(_text(_section())))
    assert len(names) >= 4
    assert [name for name in sorted(names) if not (SKILLS / name / "SKILL.md").is_file()] == []


def test_the_setup_checklist_uses_the_real_step_titles_and_ends_on_the_search():
    setup = _beats()[0]
    steps = [m for line in setup if (m := re.match(r"\[(x| )\] ([^:]+): (.+)", line))]
    titles = re.findall(r'^\s+\("[a-z-]+", "([^"]+)", lambda', Path(onboard.__file__).read_text(encoding="utf-8"), re.M)
    assert len(steps) >= 4 and [s[2] for s in steps if s[2] not in titles] == []
    assert [titles.index(s[2]) for s in steps] == sorted(titles.index(s[2]) for s in steps)
    assert [s[2] for s in steps if s[1] == " "] == ["First search"]
    details = re.findall(r'"done", "([^"]+)"|\("done", f?"([^"]+)"', Path(onboard.__file__).read_text(encoding="utf-8"))
    known = {re.sub(r"\{[^}]*\}", "14", a or b) for a, b in details} | {"no search yet"}
    assert len(known) > 8 and [s[3] for s in steps if s[3] not in known] == []
    assert setup[-1] == "next: /jf-find-jobs"


def test_each_candidate_carries_the_band_its_score_gets():
    rows = [m for line in _beats()[1] if (m := re.match(r"(\d+) (pursue|review|skip) ", line))]
    assert len(rows) == 3
    for row in rows:
        total = int(row[1])
        assert row[2] == ("pursue" if total >= score.PURSUE_MIN else "review" if total >= score.REVIEW_MIN else "skip"), row[0]


def test_the_status_lines_are_what_jf_status_prints(tmp_path):
    root = tmp_path / "demo"
    init_workspace.scaffold(root)
    applied_on = date(2026, 10, 22)
    store.set_status(root, "2026-10-12-acme-ai-vp-engineering", "applied", applied_on, {"apply_method": "ats"})
    store.set_status(root, "2026-10-08-brightline-director-platform", "screen", applied_on, {})
    real = index.summarize(index.load_entries(root)[0], applied_on).splitlines()
    assert _beats()[3][1:] == [line if line.startswith("Pipeline") else line.split(" · ")[0] for line in real if line]


def test_the_apply_beat_names_the_demo_job_and_hands_over_before_submit():
    beat = _beats()[2]
    assert beat[0].endswith("/jf-apply 2026-10-12-acme-ai-vp-engineering")
    ready = next(i for i, line in enumerate(beat) if "click Submit yourself" in line)
    assert beat.index("> submitted") > ready  # the record starts only after the person says so
    assert "stops at Submit; the person presses Submit" in _text(_section())
    for line in (_text(_section().split("<div class=\"clip__screen\"")[0]), _text(_section().split("</figure>")[1]), *beat[:ready], *beat[ready + 1:]):
        assert not re.search(r"\bauto|\b(submits?|sends?|applies|presses|clicks?)\b", line.replace("stops at Submit; the person presses Submit", ""), re.I), line
    skill = (SKILLS / "jf-apply" / "SKILL.md").read_text(encoding="utf-8")
    assert "please review and click Submit yourself" in skill and "Reply 'submitted' when done" in skill


def test_the_drawing_is_hidden_from_screen_readers_and_holds_nothing_to_focus():
    assert not re.search(r"<(a|button|input|select|textarea|video|iframe)\b|tabindex", _drawing())
    assert '<figcaption class="sr-only">' in _section()


def test_the_still_version_holds_every_line_without_script():
    """The markup is the still version: nothing in it waits for the script, and only script with motion allowed hides a line."""
    assert not re.search(r"\bhidden\b|style=", _drawing())
    css = (REPO / "pages" / "src" / "clip.css").read_text(encoding="utf-8")
    still, live = css.split("@media (prefers-reduced-motion: no-preference)")
    assert "opacity: 0" not in still and "visibility: hidden" not in still
    selectors = [s.strip() for s in re.findall(r"([^{}]+)\{", live.split("{", 1)[1])]
    assert len(selectors) > 10 and [s for s in selectors if not all(part.strip().startswith(".js ") for part in s.split(","))] == []
    assert not re.search(r"\.(beat|you|say|step|find|ready|field)[^{]*\{[^}]*display: none", still)


def test_each_command_has_a_copy_button_with_its_own_name():
    copies = re.findall(r'<button[^>]*data-copy="([^"]*)"[^>]*>(.*?)</button>', _section(), re.S)
    assert [c[0].strip() for c in copies] == ["/jf-start", "/jf-find-jobs", "/jf-apply", "/jf-status"]
    assert [value for value, label in copies if value.strip() not in _text(label)] == []
    assert "Claude Code" in _text(_section().split("<figure")[0])
