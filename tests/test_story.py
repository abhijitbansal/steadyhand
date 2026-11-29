import pytest
from tests import owner_data

if not owner_data.HAS_SITE:
    pytest.skip("site/ is not in this copy", allow_module_level=True)
import json
import re
from pathlib import Path

from jobfinder import guard

ROOT = Path(__file__).parent.parent
RULE_COUNT = 3
PRONOUNS = re.compile(r"\b(he|him|his|she|her|hers)\b", re.IGNORECASE)
# The copy under site/content, and in this repository also the template's fictional twin (template/overlay/site/content):
# the same checks hold for both, the second against the example workspace's fact sheet.
CONTENT_SETS = {"site": (ROOT / "site" / "content", ROOT / "profile")}
if owner_data.HAS_OVERLAY:
    CONTENT_SETS["overlay"] = (ROOT / "template" / "overlay" / "site" / "content", ROOT / "examples" / "workspace" / "profile")


@pytest.fixture(params=sorted(CONTENT_SETS))
def story_set(request):
    content, profile = CONTENT_SETS[request.param]
    return json.loads((content / "story.json").read_text(encoding="utf-8")), profile


def test_story_shape_matches_the_copy_budget(story_set):
    story, _ = story_set
    assert set(story) == {"headline", "now", "rules"}
    assert len(story["rules"]) == RULE_COUNT and all(isinstance(r, str) and r.strip() for r in story["rules"])
    assert story["headline"].strip() and story["now"].strip()


def test_story_passes_the_guard_against_its_fact_sheet(story_set):
    story, profile = story_set
    if not (profile / "fact-sheet.md").is_file():
        pytest.skip("no profile/fact-sheet.md in this copy")
    fact_sheet = (profile / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(profile / "confidential-terms.txt")
    assert guard.check_outbound(json.dumps(story, ensure_ascii=False), fact_sheet, terms) == []


def test_story_has_no_gendered_pronoun(story_set):
    story, _ = story_set
    assert not PRONOUNS.search(json.dumps(story))
