"""Phase 2 review fixes (H1, H2, M1-M5, L12): each test failed before its fix."""
import re
import subprocess

import pytest

from jobfinder import cli, comp, criteria, filters, hidden_input, init_workspace, onboard, private_answers, repo_cmd, setup_cmd

FIGURE = "175000"  # fictional


# ---- H1: visibility of origin, never gh's default (upstream) ----

def _run_recording(origin_url: str, gh_out: str = '{"visibility":"PRIVATE"}'):
    calls = []

    def run(argv, **kwargs):
        calls.append(argv)
        if argv[:2] == ["git", "remote"]:
            return subprocess.CompletedProcess(argv, 0, origin_url + "\n", "")
        return subprocess.CompletedProcess(argv, 0, gh_out, "")

    return run, calls


@pytest.mark.parametrize("url", ["git@github.com:someone/my-search.git", "https://github.com/someone/my-search.git",
                                 "https://github.com/someone/my-search", "ssh://git@github.com/someone/my-search.git"])
def test_visibility_asks_about_origin_by_name(tmp_path, url):
    run, calls = _run_recording(url)
    assert repo_cmd.visibility(tmp_path, run=run) == "private"
    gh = next(argv for argv in calls if argv[0] == "gh")
    assert "someone/my-search" in gh


def test_a_non_github_origin_is_unknown(tmp_path):
    run, calls = _run_recording("https://git.example.org/someone/my-search.git")
    assert repo_cmd.visibility(tmp_path, run=run) == "unknown"
    assert not any(argv[0] == "gh" for argv in calls)


def test_onboard_public_offers_the_private_copy_path_not_an_unnamed_edit(tmp_path, private_answers_file):
    private_answers_file(None)
    init_workspace.scaffold_starter(tmp_path / "copy", here=False)
    step = next(s for s in onboard.status(tmp_path / "copy", setup=lambda: [], visibility=lambda root: "public") if s.id == "repo-private")
    assert step.state == "todo" and "git remote rename origin upstream" in step.command
    assert "gh repo edit --visibility" not in (step.command + step.detail)


# ---- H2: the starter never overwrites a file ----

def test_starter_here_refuses_any_existing_starter_file(tmp_path, capsys):
    (tmp_path / "research").mkdir()
    mine = tmp_path / "research" / "companies.yaml"
    mine.write_text("- {name: Mine, slug: mine, tier: 1, ats: null, token: null}\n")
    assert cli.main(["--root", str(tmp_path), "init", "--here", "--starter"]) == 2
    assert "research/companies.yaml" in capsys.readouterr().err
    assert mine.read_text().startswith("- {name: Mine")
    assert not (tmp_path / "profile").exists()


# ---- M1 and L12: never the absolute private-answers path ----

def _bad_private_file(private_answers_file):
    path = private_answers_file({"x": "1"})
    path.write_text("key: [unclosed\n", encoding="utf-8")
    return path


def test_onboard_never_shows_the_absolute_private_path(tmp_path, private_answers_file):
    init_workspace.scaffold_starter(tmp_path / "copy", here=False)
    path = _bad_private_file(private_answers_file)
    steps = onboard.status(tmp_path / "copy", setup=lambda: [], visibility=lambda root: "private")
    assert not any(str(path) in step.detail for step in steps)


def test_floors_from_an_unusable_file_name_the_symbolic_path(private_answers_file):
    path = _bad_private_file(private_answers_file)
    comp.clear_floors_cache()
    with pytest.raises(private_answers.PrivateAnswersError) as info:
        comp.floors()
    assert private_answers.SYMBOLIC_PATH in str(info.value) and str(path) not in str(info.value)


def test_floors_set_prints_the_symbolic_path(tmp_path, private_answers_file, monkeypatch, capsys):
    path = private_answers_file({"salary-expectation": "100000"})
    answers = iter(["180000", "160000"])
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": next(answers))
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)
    assert cli.main(["--root", str(tmp_path), "floors", "set"]) == 0
    out = capsys.readouterr().out
    assert private_answers.SYMBOLIC_PATH in out and str(path) not in out


# ---- M2: validate and render catch an unknown filter word ----

def _criteria_with(root, extra_location_line: str):
    (root / "profile").mkdir(parents=True, exist_ok=True)
    (root / criteria.SOURCE).write_text(f"## Titles\nVP\n\n## Location\nUS\n{extra_location_line}\n", encoding="utf-8")


def test_validate_reports_an_unknown_filter_word(tmp_path):
    _criteria_with(tmp_path, "Location filter: US-only")
    assert any("Location filter" in e for e in criteria.validate_errors(tmp_path))


def test_render_refuses_an_unknown_filter_word(tmp_path, capsys):
    _criteria_with(tmp_path, "Location filter: US-only")
    assert cli.main(["--root", str(tmp_path), "criteria", "render"]) == 1
    assert "Location filter" in capsys.readouterr().err and not (tmp_path / criteria.PUBLIC).exists()


# ---- M3: near-miss filter lines ----

@pytest.mark.parametrize("line", ["- Location filter: us", "* Location filter: us", "**Location filter:** us", "- **Location filter:** us"])
def test_bulleted_or_bold_filter_lines_apply(line):
    assert filters.parse_rules(f"## Location\n{line}\n").location == "us"


def test_a_filter_line_inside_an_html_comment_is_ignored():
    assert filters.parse_rules("## Location\n<!--\nLocation filter: us\n-->\n").location == "off"


def test_a_duplicate_filter_line_is_refused():
    with pytest.raises(criteria.CriteriaError, match="more than once"):
        filters.parse_rules("## Location\nLocation filter: us\nLocation filter: off\n")


# ---- M4: a starter step before the owner step ----

def test_onboard_starts_with_the_starter_files_in_an_empty_copy(tmp_path, private_answers_file):
    private_answers_file(None)
    steps = onboard.status(tmp_path, setup=lambda: [setup_cmd.Check("uv", "ok", "")], visibility=lambda root: "private")
    ids = [s.id for s in steps]
    # The session branch comes between them: files are written on a branch, never on main.
    assert ids.index("session-branch") == ids.index("repo-private") + 1 and ids.index("starter") == ids.index("session-branch") + 1
    first = onboard.next_step(steps)
    assert first.id == "starter" and first.command == "uv run jf init --here --starter"


def test_onboard_starter_is_done_once_profile_exists(tmp_path, private_answers_file):
    private_answers_file(None)
    init_workspace.scaffold_starter(tmp_path / "copy", here=False)
    steps = onboard.status(tmp_path / "copy", setup=lambda: [], visibility=lambda root: "private")
    assert next(s for s in steps if s.id == "starter").state == "done"


# ---- M5: set-comp uses the bank's own figure matcher ----

def test_set_comp_refuses_a_figure_written_inside_another_answer(tmp_path, private_answers_file, monkeypatch, capsys):
    root = tmp_path / "copy"
    init_workspace.scaffold_starter(root, here=False)
    private_answers_file(None)
    path = root / "profile" / "answer-bank.yaml"
    text = path.read_text()
    old = "  - key: phone\n    question: Phone\n    labels: ['(?:your )?(?:mobile |cell )?phone(?: number)?']\n    value: null\n    policy: always-ask"
    assert old in text
    path.write_text(text.replace(old, old.replace("value: null\n    policy: always-ask", "value: 'about 175,000 base'\n    policy: fill")))
    answers = iter([FIGURE, FIGURE])
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": next(answers))
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)
    assert cli.main(["--root", str(root), "bank", "set-comp"]) == 2
    out = capsys.readouterr()
    assert "phone" in out.err and not re.search(r"175", out.out + out.err)
    assert "salary-expectation" not in private_answers.load_or_empty()
