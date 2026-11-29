"""`jf extension info|open`: where the unpacked extension is, which id Chrome will give it, and one launch of Chrome's extensions page."""
import base64
import json
from pathlib import Path

import pytest

from jobfinder import cli, extension_cmd

REPO = Path(__file__).resolve().parent.parent


def write_ext(tmp_path, manifest=None, pinned='export const EXTENSION_ID = "{id}";\n'):
    (tmp_path / "extension").mkdir()
    (tmp_path / "local" / "lib").mkdir(parents=True)
    key = base64.b64encode(bytes(range(162))).decode()
    data = {"name": "Panel", "version": "1.2.3", "minimum_chrome_version": "123", "key": key} if manifest is None else manifest
    (tmp_path / "extension" / "manifest.json").write_text(json.dumps(data))
    ext_id = extension_cmd.extension_id_from_key(key)
    (tmp_path / "local" / "lib" / "extension-id.ts").write_text(pinned.format(id=ext_id))
    return ext_id


def test_id_matches_the_one_pinned_in_the_real_tree():
    info = extension_cmd.info(REPO)
    assert info["id"] == "jneidhmajmifnaibcpkpmnnkkdfknlmo"
    assert info["pinned_id_matches"] is True
    assert info["path"] == str(REPO / "extension") and info["minimum_chrome_version"]


def test_id_uses_chromes_rule_sha256_first_16_bytes_mapped_to_a_to_p():
    key = base64.b64encode(bytes(range(162))).decode()
    got = extension_cmd.extension_id_from_key(key)
    assert len(got) == 32 and set(got) <= set("abcdefghijklmnop")


def test_a_short_key_is_rejected():
    with pytest.raises(ValueError):
        extension_cmd.extension_id_from_key(base64.b64encode(b"short").decode())


def test_info_reports_a_pin_that_does_not_match(tmp_path):
    write_ext(tmp_path, pinned='export const EXTENSION_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n')
    assert extension_cmd.info(tmp_path)["pinned_id_matches"] is False


def test_info_without_a_key_is_an_error(tmp_path):
    write_ext(tmp_path, manifest={"name": "x", "version": "1"})
    with pytest.raises(ValueError):
        extension_cmd.info(tmp_path)


def test_info_command_prints_text_and_json(capsys):
    assert cli.main(["extension", "info"]) == 0
    text = capsys.readouterr().out
    assert "jneidhmajmifnaibcpkpmnnkkdfknlmo" in text and "Load unpacked" in text
    assert cli.main(["extension", "info", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["id"] == "jneidhmajmifnaibcpkpmnnkkdfknlmo"


def test_info_command_exits_1_when_the_pin_drifted(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(extension_cmd, "PACKAGE_ROOT", tmp_path)
    write_ext(tmp_path, pinned='export const EXTENSION_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n')
    assert cli.main(["extension", "info"]) == 1
    assert "does not match" in capsys.readouterr().out


def test_open_launches_chrome_once_on_macos():
    calls = []
    assert extension_cmd.open_extensions_page(run=lambda argv: calls.append(argv) or 0, platform="darwin") == 0
    assert calls == [["open", "-a", "Google Chrome", "chrome://extensions"]]


def test_open_elsewhere_is_an_error_that_names_the_address(capsys):
    calls = []
    assert extension_cmd.open_extensions_page(run=lambda argv: calls.append(argv) or 0, platform="linux") == 2
    assert calls == [] and "chrome://extensions" in capsys.readouterr().err


def test_open_reports_a_failed_launch(capsys):
    assert extension_cmd.open_extensions_page(run=lambda argv: 1, platform="darwin") == 2
    assert "chrome://extensions" in capsys.readouterr().err
