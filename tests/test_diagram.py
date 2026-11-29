import json
import re
from pathlib import Path

import yaml

from jobfinder import guard
import pytest
from tests import owner_data

if not owner_data.HAS_SITE:
    pytest.skip("site/ is not in this copy", allow_module_level=True)

ROOT = Path(__file__).parent.parent
ID = re.compile(r"^[a-z][a-z0-9_]*$")
PRONOUNS = re.compile(r"\b(he|him|his|she|her|hers)\b", re.IGNORECASE)
GUARD_LINE = (
    "uv run jf guard site/content/story.json site/content/replay.json site/content/diagram/diagram.json"
    " site/content/diagram/how-it-works.diagram.json site/content/chrome.json site/content/explainers.json"
)
NODE_KEYS = {"id", "label", "detail", "group", "tone"}
EDGE_KEYS = {"from", "to", "label", "style"}
BEAT_KEYS = {"title", "caption", "from", "to", "whole"}
# The copy under site/content, and in this repository also the template's fictional twin (template/overlay/site/content): the same
# checks hold for both, the second against the example workspace's fact sheet and with its own first name.
CONTENT_SETS = {"site": (ROOT / "site" / "content", ROOT / "profile")}
if owner_data.HAS_OVERLAY:
    CONTENT_SETS["overlay"] = (ROOT / "template" / "overlay" / "site" / "content", ROOT / "examples" / "workspace" / "profile")


class Content:
    def __init__(self, name: str):
        self.name = name
        folder, self.profile = CONTENT_SETS[name]
        self.diagram = json.loads((folder / "diagram" / "diagram.json").read_text(encoding="utf-8"))
        self.spec = json.loads((folder / "diagram" / "how-it-works.diagram.json").read_text(encoding="utf-8"))
        self.replay = json.loads((folder / "replay.json").read_text(encoding="utf-8"))

    def node_ids(self):
        return [n["id"] for n in self.diagram["nodes"]]

    def edge(self, src, dst):
        return next(e for e in self.diagram["edges"] if e["from"] == src and e["to"] == dst)


@pytest.fixture(params=sorted(CONTENT_SETS))
def c(request):
    return Content(request.param)


def test_diagram_carries_only_rendered_fields(c):
    assert set(c.diagram) == {"title", "groups", "nodes", "edges", "beats"}
    assert all(set(n) <= NODE_KEYS and {"id", "label", "detail"} <= set(n) for n in c.diagram["nodes"])
    assert all(set(e) <= EDGE_KEYS and e.get("style", "dashed") == "dashed" for e in c.diagram["edges"])
    assert all(set(b) <= BEAT_KEYS for b in c.diagram["beats"])


def test_ids_are_valid_and_unique(c):
    ids = c.node_ids() + [g["id"] for g in c.diagram["groups"]]
    assert all(ID.match(i) for i in ids)
    assert len(ids) == len(set(ids))


def test_every_reference_points_at_a_real_node_or_group(c):
    nodes = set(c.node_ids())
    groups = {g["id"] for g in c.diagram["groups"]}
    assert all(n["group"] in groups for n in c.diagram["nodes"] if "group" in n)
    assert all(e["from"] in nodes and e["to"] in nodes for e in c.diagram["edges"])
    edges = {(e["from"], e["to"]) for e in c.diagram["edges"]}
    assert all((b["from"], b["to"]) in edges for b in c.diagram["beats"] if "from" in b)


def test_every_edge_has_one_beat_in_edge_order(c):
    pairs = [(b["from"], b["to"]) for b in c.diagram["beats"] if "from" in b]
    assert pairs == [(e["from"], e["to"]) for e in c.diagram["edges"]]


def test_copy_matches_owner_rulings(c):
    assert [g["label"] for g in c.diagram["groups"]] == ["Agent pipeline", "Checks before anything leaves", "This page"]
    label = c.edge("score", "tailor")["label"]
    owner_file = ROOT / "profile" / "owner.yaml"
    if c.name == "overlay":
        assert label == "Jordan picks to pursue"  # the template's fictional person
    elif owner_data.HAS_OVERLAY and owner_file.is_file():
        # This repository's own site content: the label names the owner's first name.
        assert label == f"{yaml.safe_load(owner_file.read_text())['display_name'].split()[0]} picks to pursue"
    else:
        assert label.endswith(" picks to pursue")  # a template copy: the name is the copy's own to change
    assert c.edge("export", "page")["label"] == "counts and this link's documents"
    reviewer = next(n for n in c.diagram["nodes"] if n["id"] == "review")
    assert "fresh-context AI reviewer" in reviewer["detail"]
    assert "rubric decides" not in json.dumps(c.diagram).lower()
    assert "aggregates only" not in json.dumps(c.diagram).lower()


def test_diagram_has_no_gendered_pronoun(c):
    assert not PRONOUNS.search(json.dumps(c.diagram))


def test_diagram_passes_the_guard_against_its_fact_sheet(c):
    if not (c.profile / "fact-sheet.md").is_file():
        pytest.skip("no profile/fact-sheet.md in this copy")
    fact_sheet = (c.profile / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(c.profile / "confidential-terms.txt")
    assert guard.check_outbound(json.dumps(c.diagram, ensure_ascii=False), fact_sheet, terms) == []


def test_diagram_is_guarded_in_ci_and_deploy():
    deploy = (ROOT / ".github" / "workflows" / "deploy-site.yml").read_text(encoding="utf-8")
    assert GUARD_LINE in deploy
    assert GUARD_LINE in (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")


def test_generated_spec_has_the_same_nodes_edges_and_groups_as_the_source(c):
    assert [n["id"] for n in c.spec["nodes"]] == c.node_ids()
    assert [(e["from"], e["to"]) for e in c.spec["edges"]] == [(e["from"], e["to"]) for e in c.diagram["edges"]]
    assert [g["id"] for g in c.spec["groups"]] == [g["id"] for g in c.diagram["groups"]]
    assert [n["detail"] for n in c.spec["nodes"]] == [n["detail"] for n in c.diagram["nodes"]]


def test_generated_spec_stories_are_the_overview_and_the_example_run(c):
    assert [s["id"] for s in c.spec["stories"]] == ["system", "run"]
    overview = c.spec["stories"][0]["beats"]
    assert [b["title"] for b in overview] == [b["title"] for b in c.diagram["beats"]]
    run_text = json.dumps(c.spec["stories"][1], ensure_ascii=False)
    assert c.replay["alias"] not in run_text or c.replay["alias"] == "an enterprise AI startup"
    assert not re.search(r"\b\d{2,3}\b(?! traced)", " ".join(b["caption"] for b in c.spec["stories"][1]["beats"]))


def test_generated_spec_passes_the_guard_and_has_no_gendered_pronoun(c):
    text = json.dumps(c.spec, ensure_ascii=False)
    assert not PRONOUNS.search(text)
    if not (c.profile / "fact-sheet.md").is_file():
        pytest.skip("no profile/fact-sheet.md in this copy")
    fact_sheet = (c.profile / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(c.profile / "confidential-terms.txt")
    assert guard.check_outbound(text, fact_sheet, terms) == []
