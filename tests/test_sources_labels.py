"""The job-source words have one label map (site/lib/sources.ts) shared by the manager and the hosted site; this keeps it
in step with jobfinder/model.py, the way the other drift tests compare a TS constant with its Python twin."""
import re
from pathlib import Path

from jobfinder import model
from tests import owner_data

SOURCES_TS = Path(__file__).resolve().parent.parent / "site" / "lib" / "sources.ts"


@owner_data.requires_site
def test_the_label_map_has_a_word_for_every_source_and_no_other():
    text = SOURCES_TS.read_text(encoding="utf-8")
    pairs = re.findall(r'"([a-z][a-z-]*)":\s*"([^"]+)"', text)
    assert pairs, "site/lib/sources.ts lost its SOURCE_LABELS pairs"
    keys = [key for key, _ in pairs]
    assert len(keys) == len(set(keys)), "a source is labelled twice"
    assert set(keys) == set(model.SOURCES)
    assert all(label.strip() for _, label in pairs)
