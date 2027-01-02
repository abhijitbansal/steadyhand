"""`jf extension status`: is the code current, and has Chrome loaded this folder? Only the pinned id's entry is ever read out."""
import json
import os
import subprocess
from pathlib import Path

import pytest

from jobfinder import cli, extension_cmd, extension_status

REPO = Path(__file__).resolve().parent.parent
EXT_ID = "jneidhmajmifnaibcpkpmnnkkdfknlmo"
WEBKIT_2026_11_04_0406 = "13438238760000000"  # 2026-11-04 04:06:00 UTC, in microseconds since 1601
EPOCH_OF_THAT = 1793765160
SOMEONE_ELSES = {"path": "/secret/other-extension", "location": 1, "note": "another extension's data"}


def profile(data_dir, name, settings, file="Secure Preferences"):
    folder = data_dir / name
    folder.mkdir(parents=True, exist_ok=True)
    (folder / file).write_text(json.dumps({"extensions": {"settings": settings}}))


def entry(path, **over):
    return {"path": str(path), "location": 4, "disable_reasons": [], "last_update_time": WEBKIT_2026_11_04_0406, "withholding_permissions": True, **over}


@pytest.fixture
def ext(tmp_path):
    folder = tmp_path / "repo" / "extension"
    (folder / "src").mkdir(parents=True)
    (folder / "manifest.json").write_text("{}")
    (folder / "src" / "panel.js").write_text("1")
    for name in ("manifest.json", "src/panel.js"):
        os.utime(folder / name, (EPOCH_OF_THAT - 60, EPOCH_OF_THAT - 60))
    return folder


def read(data_dir, ext):
    return extension_status.chrome_status(data_dir, ext, EXT_ID)


def test_loaded_from_this_folder_and_enabled_is_installed(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry(ext), "other": SOMEONE_ELSES})
    status = read(data, ext)
    assert status["state"] == "installed"
    assert status["profiles"][0]["profile"] == "Default"
    assert status["profiles"][0]["loaded_at"] == "2026-11-04 04:06 UTC"
    assert status["reload_advised"] is False


def test_no_entry_is_not_installed(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {"other": SOMEONE_ELSES})
    assert read(data, ext)["state"] == "not-installed"


def test_no_chrome_folder_is_not_installed(tmp_path, ext):
    assert read(tmp_path / "missing", ext)["state"] == "not-installed"


def test_another_folder_is_reported_with_its_path(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry("/somewhere/else/extension")})
    status = read(data, ext)
    assert status["state"] == "other-folder"
    assert status["profiles"][0]["path"] == "/somewhere/else/extension"


def test_disable_reasons_mean_disabled(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry(ext, disable_reasons=[1])})
    assert read(data, ext)["state"] == "disabled"


def test_the_entry_is_found_in_preferences_when_secure_preferences_lacks_it(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {})
    profile(data, "Default", {EXT_ID: entry(ext)}, file="Preferences")
    assert read(data, ext)["state"] == "installed"


def test_one_good_profile_wins_over_a_profile_without_it(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {})
    profile(data, "Profile 2", {EXT_ID: entry(ext)})
    assert read(data, ext)["state"] == "installed"


def test_unreadable_preferences_are_never_reported_as_not_installed(tmp_path, ext):
    folder = tmp_path / "Chrome" / "Default"
    folder.mkdir(parents=True)
    (folder / "Secure Preferences").write_text("{not json")
    assert read(tmp_path / "Chrome", ext)["state"] == "unreadable"


def test_an_entry_of_the_wrong_shape_is_unreadable(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: "not a mapping"})
    assert read(data, ext)["state"] == "unreadable"


def test_system_and_guest_profiles_are_ignored(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Guest Profile", {EXT_ID: entry(ext)})
    assert read(data, ext)["state"] == "not-installed"


def test_a_file_changed_after_the_recorded_load_advises_reload(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry(ext)})
    os.utime(ext / "src" / "panel.js", (EPOCH_OF_THAT + 60, EPOCH_OF_THAT + 60))
    assert read(data, ext)["reload_advised"] is True


def test_a_change_outside_what_chrome_loads_does_not_advise_reload(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry(ext)})
    (ext / "README.md").write_text("docs")
    os.utime(ext / "README.md", (EPOCH_OF_THAT + 60, EPOCH_OF_THAT + 60))
    assert read(data, ext)["reload_advised"] is False


def test_a_load_time_that_is_not_a_number_gives_no_advice(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry(ext, last_update_time="soon")})
    status = read(data, ext)
    assert status["state"] == "installed" and status["reload_advised"] is False
    assert status["profiles"][0]["loaded_at"] is None


def test_site_access_not_on_click_is_flagged(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry(ext, withholding_permissions=False)})
    assert read(data, ext)["site_access_on_click"] is False


def test_preferences_without_a_settings_block_do_not_hide_not_installed(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {"other": SOMEONE_ELSES})
    (data / "Default" / "Preferences").write_text(json.dumps({"extensions": {"alerts": {}}}))
    assert read(data, ext)["state"] == "not-installed"


def test_a_profile_with_no_extensions_block_is_not_installed(tmp_path, ext):
    folder = tmp_path / "Chrome" / "Default"
    folder.mkdir(parents=True)
    (folder / "Preferences").write_text("{}")
    assert read(tmp_path / "Chrome", ext)["state"] == "not-installed"


@pytest.mark.parametrize("text", [
    '{"extensions": {"settings": []}}',
    '{"extensions": {"settings": null}}',
    '{"extensions": []}',
    "[]",
    '{"extensions": {"settings": {"%s": null}}}' % EXT_ID,
])
def test_malformed_settings_are_unreadable_not_absent(tmp_path, ext, text):
    folder = tmp_path / "Chrome" / "Default"
    folder.mkdir(parents=True)
    (folder / "Secure Preferences").write_text(text)
    assert read(tmp_path / "Chrome", ext)["state"] == "unreadable"


def test_a_denied_chrome_folder_is_unreadable_not_absent(tmp_path, ext, monkeypatch):
    data = tmp_path / "Chrome"
    data.mkdir()

    def denied(self):
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "iterdir", denied)
    assert read(data, ext)["state"] == "unreadable"


@pytest.mark.parametrize("value", [1e400, "9" * 400, 0, "0", -5])
def test_a_load_time_out_of_range_gives_no_time_and_no_advice(tmp_path, ext, value):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry(ext, last_update_time=value)})
    status = read(data, ext)
    assert status["state"] == "installed" and status["reload_advised"] is False
    assert status["profiles"][0]["loaded_at"] is None


def test_a_path_chrome_cannot_hold_is_unreadable(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry("bad\x00path")})
    assert read(data, ext)["state"] == "unreadable"


def test_a_very_deep_settings_file_is_unreadable(tmp_path, ext):
    folder = tmp_path / "Chrome" / "Default"
    folder.mkdir(parents=True)
    (folder / "Secure Preferences").write_text("[" * 200000)
    assert read(tmp_path / "Chrome", ext)["state"] == "unreadable"


def test_a_path_that_is_not_text_is_never_reported(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: {"path": {"secret": "subtree"}}})
    status = read(data, ext)
    assert status["state"] == "unreadable" and status["profiles"][0]["path"] is None


def test_the_path_is_reported_only_for_another_folder(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry(ext)})
    assert read(data, ext)["profiles"][0]["path"] is None


def test_control_characters_in_another_folders_path_are_not_printed(tmp_path, ext):
    data = tmp_path / "Chrome"
    profile(data, "Default", {EXT_ID: entry("/else/\x1b[31mred")})
    row = read(data, ext)["profiles"][0]
    assert "\x1b" not in extension_status._profile_text(row)


def test_a_missing_site_access_value_says_nothing(tmp_path, ext):
    data = tmp_path / "Chrome"
    settings = entry(ext)
    del settings["withholding_permissions"]
    profile(data, "Default", {EXT_ID: settings})
    assert read(data, ext)["site_access_on_click"] is None


def git(repo, *args):
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@example.test", *args], check=True, capture_output=True)


@pytest.fixture
def checkout(tmp_path):
    repo = tmp_path / "checkout"
    (repo / "extension" / "src").mkdir(parents=True)
    (repo / "extension" / "manifest.json").write_text("{}")
    (repo / "extension" / "src" / "panel.js").write_text("1")
    (repo / "extension" / "README.md").write_text("docs")
    git(repo, "init", "-q")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "start")
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")
    return repo


def test_a_folder_equal_to_origin_main_is_latest(checkout):
    assert extension_status.code_status(checkout, fetch=False) == {"state": "latest", "differing_files": 0, "fetched": False}


def test_a_changed_file_chrome_loads_differs_from_origin_main(checkout):
    (checkout / "extension" / "src" / "panel.js").write_text("2")
    code = extension_status.code_status(checkout, fetch=False)
    assert code["state"] == "differs" and code["differing_files"] == 1


def test_a_docs_only_change_is_still_latest(checkout):
    (checkout / "extension" / "README.md").write_text("changed")
    assert extension_status.code_status(checkout, fetch=False)["state"] == "latest"


def test_no_origin_main_is_unknown_not_latest(checkout):
    git(checkout, "update-ref", "-d", "refs/remotes/origin/main")
    assert extension_status.code_status(checkout, fetch=False)["state"] == "unknown"


def test_a_failed_fetch_is_reported_and_still_compares_with_the_last_fetch(checkout):
    code = extension_status.code_status(checkout, fetch=True)  # the checkout has no remote named origin
    assert code["state"] == "latest" and code["fetched"] is False


def test_a_new_untracked_file_chrome_would_load_differs(checkout):
    (checkout / "extension" / "src" / "extra.js").write_text("3")
    code = extension_status.code_status(checkout, fetch=False)
    assert code["state"] == "differs" and code["differing_files"] == 1


def test_a_local_branch_named_origin_main_does_not_replace_the_remote_ref(checkout):
    git(checkout, "branch", "origin/main")
    (checkout / "extension" / "src" / "panel.js").write_text("2")
    git(checkout, "add", ".")
    git(checkout, "commit", "-qm", "local")
    git(checkout, "update-ref", "refs/heads/origin/main", "HEAD")
    assert extension_status.code_status(checkout, fetch=False)["state"] == "differs"


def run_status(monkeypatch, capsys, tmp_path, settings, *flags):
    data = tmp_path / "Chrome"
    profile(data, "Default", settings)
    monkeypatch.setattr(extension_status, "chrome_data_dir", lambda: data)
    code = cli.main(["extension", "status", "--no-fetch", *flags])
    return code, capsys.readouterr().out


def test_status_exits_1_with_install_steps_when_not_installed(monkeypatch, capsys, tmp_path):
    code, out = run_status(monkeypatch, capsys, tmp_path, {})
    assert code == 1
    assert "Load unpacked" in out and str(REPO / "extension") in out


def test_status_never_prints_another_extensions_entry(monkeypatch, capsys, tmp_path):
    _, text = run_status(monkeypatch, capsys, tmp_path, {"other": SOMEONE_ELSES})
    _, as_json = run_status(monkeypatch, capsys, tmp_path, {"other": SOMEONE_ELSES}, "--json")
    assert "/secret/other-extension" not in text + as_json and "another extension" not in text + as_json


def test_status_json_exits_0_when_installed_from_this_folder(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(extension_status, "code_status", lambda repo, fetch: {"state": "latest", "differing_files": 0, "fetched": False})
    code, out = run_status(monkeypatch, capsys, tmp_path, {EXT_ID: entry(REPO / "extension")}, "--json")
    data = json.loads(out)
    assert code == 0 and data["verdict"] == "ready" and data["chrome"]["state"] == "installed"


def test_status_exits_1_when_the_code_differs_even_if_installed(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(extension_status, "code_status", lambda repo, fetch: {"state": "differs", "differing_files": 2, "fetched": False})
    code, out = run_status(monkeypatch, capsys, tmp_path, {EXT_ID: entry(REPO / "extension")})
    assert code == 1 and "2 files" in out


def test_status_exits_2_when_chrome_cannot_be_read(monkeypatch, capsys, tmp_path):
    folder = tmp_path / "Chrome" / "Default"
    folder.mkdir(parents=True)
    (folder / "Secure Preferences").write_text("{not json")
    monkeypatch.setattr(extension_status, "chrome_data_dir", lambda: tmp_path / "Chrome")
    assert cli.main(["extension", "status", "--no-fetch"]) == 2


def test_a_platform_without_a_known_chrome_folder_cannot_tell(monkeypatch, capsys):
    monkeypatch.setattr(extension_status, "chrome_data_dir", lambda: None)
    assert cli.main(["extension", "status", "--no-fetch"]) == 2


def test_exit_0_is_never_given_without_a_code_comparison(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(extension_status, "code_status", lambda repo, fetch: {"state": "unknown", "differing_files": 0, "fetched": False})
    code, out = run_status(monkeypatch, capsys, tmp_path, {EXT_ID: entry(REPO / "extension")}, "--json")
    assert code == 2 and json.loads(out)["verdict"] == "cannot-tell"


def test_install_steps_still_show_when_the_code_comparison_failed(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(extension_status, "code_status", lambda repo, fetch: {"state": "unknown", "differing_files": 0, "fetched": False})
    code, out = run_status(monkeypatch, capsys, tmp_path, {})
    assert code == 1 and "Load unpacked" in out


def test_next_steps_never_tell_an_agent_to_run_the_bare_manager(monkeypatch, capsys, tmp_path):
    _, out = run_status(monkeypatch, capsys, tmp_path, {})
    assert "jf local" not in out


def test_one_differing_file_reads_as_singular(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(extension_status, "code_status", lambda repo, fetch: {"state": "differs", "differing_files": 1, "fetched": False})
    _, out = run_status(monkeypatch, capsys, tmp_path, {EXT_ID: entry(REPO / "extension")})
    assert "in 1 file " in out


def test_nothing_tells_the_person_to_set_site_access(monkeypatch, capsys, tmp_path):
    """Chrome lists the sites the person allowed one by one, with no On click choice, so there is nothing to set."""
    run_status(monkeypatch, capsys, tmp_path, {EXT_ID: entry(REPO / "extension", withholding_permissions=False)})
    notes = extension_status._notes(read(tmp_path / "Chrome", REPO / "extension"), {"fetched": True})
    assert notes and not [text for text in (*notes, *extension_cmd.STEPS) if "site access" in text.lower()]
