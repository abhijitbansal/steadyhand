"""The local manager's Doctor must look for every Chrome that `jf render` accepts: a Mac with only Chromium rendered fine and showed "failing"."""
from pathlib import Path

from jobfinder import render

DOCTOR = Path(__file__).resolve().parent.parent / "local" / "lib" / "doctor.ts"


def test_the_doctor_tries_every_chrome_path_and_command_render_accepts():
    text = DOCTOR.read_text(encoding="utf-8")
    for candidate in (*render.CHROME_PATHS, *render.CHROME_COMMANDS):
        assert f'"{candidate}"' in text, candidate
