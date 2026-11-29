"""Weighted fit score. Subjective subscores (0..1) come from the /jf-score command."""
from __future__ import annotations

from dataclasses import dataclass

from .model import COMP_FLAGS

WEIGHTS = {"function": 25, "company": 20, "title": 20, "comp": 15, "location": 10, "team": 10}
COMP_SUBSCORE = {"pass": 1.0, "review": 0.5, "unknown": 0.5, "below-floor": 0.0}
PURSUE_MIN = 70
REVIEW_MIN = 50
GATE_LOCATION = "location does not fit the search criteria"
LEGACY_GATE_PREFIX = "location does not fit"  # stored tracker reasons keep older wordings
GATE_COMP = "posted base below the screening floor"


@dataclass(frozen=True)
class ScoreResult:
    score: int
    band: str
    gates: tuple[str, ...]


def is_location_gate(reason: str) -> bool:
    return reason.startswith(LEGACY_GATE_PREFIX)


def combine(*, function: float, company: float, title: float, location: float, team: float, comp_flag: str) -> ScoreResult:
    subscores = {"function": function, "company": company, "title": title, "location": location, "team": team}
    for name, value in subscores.items():
        if not 0.0 <= value <= 1.0:
            raise ValueError(f"{name} subscore must be between 0 and 1 (got {value})")
    if comp_flag not in COMP_FLAGS:
        raise ValueError(f"comp_flag must be one of {', '.join(COMP_FLAGS)} (got {comp_flag!r})")
    parts = {**subscores, "comp": COMP_SUBSCORE[comp_flag]}
    total = round(sum(WEIGHTS[name] * value for name, value in parts.items()))
    gates = tuple(
        gate for gate, hit in ((GATE_LOCATION, location == 0), (GATE_COMP, comp_flag == "below-floor")) if hit
    )
    if gates:
        band = "skip"
    elif total >= PURSUE_MIN:
        band = "pursue"
    elif total >= REVIEW_MIN:
        band = "review"
    else:
        band = "skip"
    return ScoreResult(score=total, band=band, gates=gates)
