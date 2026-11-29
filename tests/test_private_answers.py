"""jobfinder.private_answers: where the comp figure lives (outside git) and how it is read and written."""
import stat
from pathlib import Path

import pytest

from jobfinder import bank, local, private_answers


@pytest.fixture
def clean_env(monkeypatch):
    for name in (private_answers.ENV_OVERRIDE, "JF_CONFIG_DIR", "XDG_CONFIG_HOME"):
        monkeypatch.delenv(name, raising=False)
    return monkeypatch


def test_path_prefers_the_override(clean_env, tmp_path):
    target = tmp_path / "somewhere" / "answers.yaml"
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    clean_env.setenv("JF_CONFIG_DIR", str(tmp_path / "ignored"))
    assert private_answers.path() == target.resolve()


def test_path_uses_jf_config_dir_then_xdg_then_home(clean_env, tmp_path):
    clean_env.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert private_answers.path() == (tmp_path / "xdg" / "jf-local" / "private-answers.yaml").resolve()
    clean_env.setenv("JF_CONFIG_DIR", str(tmp_path / "jf"))
    assert private_answers.path() == (tmp_path / "jf" / "jf-local" / "private-answers.yaml").resolve()
    clean_env.delenv("JF_CONFIG_DIR")
    clean_env.delenv("XDG_CONFIG_HOME")
    clean_env.setenv("HOME", str(tmp_path / "home"))
    assert private_answers.path() == (tmp_path / "home" / ".config" / "jf-local" / "private-answers.yaml").resolve()


def test_pair_token_and_private_answers_share_a_folder(clean_env, tmp_path):
    clean_env.setenv("JF_CONFIG_DIR", str(tmp_path))
    assert local.pair_token_path().parent == private_answers.path().parent


def test_load_missing_file_raises_naming_the_path(clean_env, tmp_path):
    target = tmp_path / "nope.yaml"
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    with pytest.raises(private_answers.PrivateAnswersMissing) as caught:
        private_answers.load()
    assert str(target.resolve()) in str(caught.value)
    assert private_answers.load_or_empty() == {}


def test_missing_error_is_a_bank_error():
    assert issubclass(private_answers.PrivateAnswersMissing, private_answers.PrivateAnswersError)
    assert issubclass(private_answers.PrivateAnswersError, bank.BankError)


@pytest.mark.parametrize("text", ["- a\n- b\n", "key: [1, 2]\n", "key: 12.5\n", "key: true\n", "key: null\n", "just a string\n", ""])
def test_load_refuses_a_bad_shape(clean_env, tmp_path, text):
    target = tmp_path / "answers.yaml"
    target.write_text(text, encoding="utf-8")
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    with pytest.raises(private_answers.PrivateAnswersError):
        private_answers.load()


def test_load_bad_yaml_message_carries_position_not_text(clean_env, tmp_path):
    target = tmp_path / "answers.yaml"
    target.write_text("key: 'SECRET-FIGURE-TEXT\n  : [oops\n", encoding="utf-8")
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    with pytest.raises(private_answers.PrivateAnswersError) as caught:
        private_answers.load()
    assert "SECRET-FIGURE-TEXT" not in str(caught.value)


def test_save_creates_private_folder_and_file_and_round_trips(clean_env, tmp_path):
    clean_env.setenv("JF_CONFIG_DIR", str(tmp_path))
    written = private_answers.save({"salary-number": "123456"})
    assert written == private_answers.path()
    assert stat.S_IMODE(written.stat().st_mode) == 0o600
    assert stat.S_IMODE(written.parent.stat().st_mode) == 0o700
    assert private_answers.load() == {"salary-number": "123456"}
    assert [p.name for p in written.parent.iterdir()] == ["private-answers.yaml"]


def test_save_replaces_atomically_and_keeps_mode(clean_env, tmp_path):
    clean_env.setenv("JF_CONFIG_DIR", str(tmp_path))
    private_answers.save({"a": "1"})
    private_answers.save({"a": "1", "b": "2"})
    assert private_answers.load() == {"a": "1", "b": "2"}
    assert stat.S_IMODE(private_answers.path().stat().st_mode) == 0o600
    assert [p.name for p in private_answers.path().parent.iterdir()] == ["private-answers.yaml"]


def test_save_refuses_non_strings(clean_env, tmp_path):
    clean_env.setenv("JF_CONFIG_DIR", str(tmp_path))
    with pytest.raises(private_answers.PrivateAnswersError):
        private_answers.save({"a": 5})  # type: ignore[dict-item]
    assert not private_answers.path().exists()


def test_symbolic_path_never_names_a_real_home():
    assert private_answers.SYMBOLIC_PATH == "<config>/jf-local/private-answers.yaml"
    assert str(Path.home()) not in private_answers.SYMBOLIC_PATH


def test_save_tightens_an_existing_open_private_folder_to_0700(clean_env, tmp_path):
    clean_env.setenv("JF_CONFIG_DIR", str(tmp_path))
    folder = tmp_path / private_answers.FOLDER
    folder.mkdir(mode=0o755)
    folder.chmod(0o755)
    private_answers.save({"a": "1"})
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700


def test_save_leaves_the_mode_of_a_folder_it_does_not_own_alone(clean_env, tmp_path):
    # $JF_PRIVATE_ANSWERS may point into any folder (a home directory, a shared one): only <config>/jf-local is tightened.
    shared = tmp_path / "shared"
    shared.mkdir()
    shared.chmod(0o755)
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(shared / "answers.yaml"))
    private_answers.save({"a": "1"})
    assert stat.S_IMODE(shared.stat().st_mode) == 0o755


def test_load_reads_an_unquoted_whole_number_as_its_digits(clean_env, tmp_path):
    target = tmp_path / "answers.yaml"
    target.write_text("salary-number: 250000\nfull-name: Ada\n", encoding="utf-8")
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    assert private_answers.load() == {"salary-number": "250000", "full-name": "Ada"}


def test_a_bad_shape_message_says_to_quote_the_value(clean_env, tmp_path):
    target = tmp_path / "answers.yaml"
    target.write_text("key: 12.5\n", encoding="utf-8")
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    with pytest.raises(private_answers.PrivateAnswersError, match="quote") as caught:
        private_answers.load()
    assert "12.5" not in str(caught.value)


@pytest.mark.parametrize("typed", ["0250000", "0x10", "0b101", "190:20:30", "1_000", "+250000", "00", "-5"])
def test_a_number_that_is_not_plain_decimal_keeps_its_text_exactly_as_typed(clean_env, tmp_path, typed):
    target = tmp_path / "answers.yaml"
    target.write_text(f"salary-number: {typed}\n", encoding="utf-8")
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    assert private_answers.load() == {"salary-number": typed}


@pytest.mark.parametrize("typed", ["!!int 0250000", "!!int 250_000", "!!int 0x10"])
def test_an_explicit_int_tag_that_is_not_plain_decimal_keeps_its_text(clean_env, tmp_path, typed):
    target = tmp_path / "answers.yaml"
    target.write_text(f"salary-number: {typed}\n", encoding="utf-8")
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    assert private_answers.load() == {"salary-number": typed.split(" ", 1)[1]}


@pytest.mark.parametrize("typed", ["0250000", "250_000", "'+250000'", "'250,000'", "'250k'"])
def test_a_comp_value_that_is_not_plain_digits_is_unusable_not_missing(clean_env, tmp_path, typed):
    target = tmp_path / "answers.yaml"
    target.write_text(f"salary-number: {typed}\n", encoding="utf-8")
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    the_bank = bank.Bank(entries=(bank.Entry(key="salary-number", question="Salary", labels=("salary",), value=None, policy="always-ask", comp=True),))
    with pytest.raises(private_answers.PrivateAnswersError) as caught:
        bank.with_private(the_bank)
    assert not isinstance(caught.value, private_answers.PrivateAnswersMissing)
    assert "250" not in str(caught.value)


def test_a_comp_value_with_surrounding_spaces_is_read_as_its_digits(clean_env, tmp_path):
    target = tmp_path / "answers.yaml"
    target.write_text("salary-number: ' 250000 '\n", encoding="utf-8")
    clean_env.setenv(private_answers.ENV_OVERRIDE, str(target))
    the_bank = bank.Bank(entries=(bank.Entry(key="salary-number", question="Salary", labels=("salary",), value=None, policy="always-ask", comp=True),))
    assert bank.with_private(the_bank).entries[0].value == "250000"


def test_a_leading_zero_comp_value_is_not_plain():
    the_bank = bank.Bank(entries=(bank.Entry(key="salary-number", question="Salary", labels=("salary",), value="0250000", policy="always-ask", comp=True),))
    assert bank.comp_values_not_plain(the_bank) == [0]
