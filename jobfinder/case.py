"""Per-company dossier source: tracker/jobs/<job>/case.yaml, checked against budgets, the guard and the fact sheet."""
from __future__ import annotations

import re
from pathlib import Path

import yaml

from . import blocks, guard, replay
from .store import TrackerError
from .validate import other_runs_draft

FILE = "case.yaml"
MAX_WHY_SENTENCES = 3
MAX_WHY_CHARS = 420
MIN_FIT_ROWS, MAX_FIT_ROWS = 3, 4
MAX_WORDS = 12
ROW_KEYS = ("need", "evidence", "source")
TOP_KEYS = frozenset({"why", "fit", "show_system", "highlights"})
MIN_HIGHLIGHTS, MAX_HIGHLIGHTS = 4, 5
HIGHLIGHT_KEYS = frozenset({"text", "source"})
# The employer tag ends a highlight: `(<name>)` or `(<name>, <name>)`. Which names are real employers comes from the fact sheet's role
# headings (`_employer_sections`), never from a list here.
_TAG_NAME = r"[^\s(),](?:[^(),]*[^\s(),])?"
HIGHLIGHT_TAG = re.compile(rf"\(({_TAG_NAME})(?:, ({_TAG_NAME}))?\)\s*$")
TAG_SHAPE_ERROR = "must end with the employer in parentheses, or two distinct employers joined with a comma"
ROLE_DATES = re.compile(r"\b(?:19|20)\d\d\b|\bpresent\b", re.IGNORECASE)  # a role heading's `<Title>. <dates>, <place>` carries a year or `present`
SENTENCE_BREAK = re.compile(r"(?<=[.!?])[\"'”’)\]]*\s+")
ABBREVIATION = re.compile(r"\b(e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr)\.", re.IGNORECASE)
NUMBER = re.compile(r"\d+")
MIN_SOURCE_WORDS = 3
MIN_FRAGMENT_WORDS = 2


def case_path(job_dir: Path) -> Path:
    return job_dir / FILE


def load_case(job_dir: Path) -> dict:
    """Parsed case.yaml; a missing or malformed file raises TrackerError (case_errors turns it into a finding)."""
    path = case_path(job_dir)
    if not path.exists():
        raise TrackerError(f"{job_dir.name}: {FILE} missing")
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise TrackerError(f"{job_dir.name}/{FILE}: {exc}") from exc
    if not isinstance(data, dict):
        raise TrackerError(f"{job_dir.name}/{FILE}: top level must be a mapping")
    return data


def word_count(text: str) -> int:
    return len(text.split())


def sentence_count(text: str) -> int:
    """Chunks split after . ! ? (plus closing quotes); a trailing unterminated fragment counts; common abbreviations do not end one."""
    text = ABBREVIATION.sub(lambda m: m.group(0)[:-1] + "․", text.strip())
    return len([part for part in SENTENCE_BREAK.split(text) if part.strip()])


def _shape_errors(data: dict) -> list[str]:
    errors = []
    why = data.get("why")
    if not isinstance(why, str) or not why.strip():
        errors.append("why must be a non-empty string")
    else:
        if sentence_count(why) > MAX_WHY_SENTENCES:
            errors.append(f"why has more than {MAX_WHY_SENTENCES} sentences")
        if len(why.strip()) > MAX_WHY_CHARS:
            errors.append(f"why is longer than {MAX_WHY_CHARS} characters ({len(why.strip())})")
    if not isinstance(data.get("show_system", True), bool):
        errors.append("show_system must be true or false")
    unknown = sorted(set(data) - TOP_KEYS)
    if unknown:
        errors.append(f"unknown key(s): {', '.join(unknown)}")
    errors += _highlight_shape_errors(data)
    fit = data.get("fit")
    if not isinstance(fit, list) or not all(isinstance(row, dict) for row in fit):
        return errors + ["fit must be a list of rows"]
    if not MIN_FIT_ROWS <= len(fit) <= MAX_FIT_ROWS:
        errors.append(f"fit needs {MIN_FIT_ROWS}-{MAX_FIT_ROWS} rows (has {len(fit)})")
    for i, row in enumerate(fit):
        for key in ROW_KEYS:
            if not isinstance(row.get(key), str) or not row[key].strip():
                errors.append(f"fit[{i}].{key} must be a non-empty string")
        for key in ("need", "evidence"):
            if isinstance(row.get(key), str) and word_count(row[key]) > MAX_WORDS:
                errors.append(f"fit[{i}].{key} is longer than {MAX_WORDS} words")
    return errors


def _highlight_shape_errors(data: dict) -> list[str]:
    """The optional page-only `highlights:` list: 4-5 `{text, source}` items, each text a distinct claim ending in an employer tag."""
    if "highlights" not in data:
        return []
    items = data["highlights"]
    if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
        return ["highlights must be a list of items"]
    errors = []
    if not MIN_HIGHLIGHTS <= len(items) <= MAX_HIGHLIGHTS:
        errors.append(f"highlights needs {MIN_HIGHLIGHTS}-{MAX_HIGHLIGHTS} items (has {len(items)})")
    seen: dict[str, int] = {}
    evidence = {_fold(row["evidence"]): i for i, row in reversed(list(enumerate(_rows(data)))) if isinstance(row.get("evidence"), str)}
    for i, item in enumerate(items):
        unknown = sorted(set(item) - HIGHLIGHT_KEYS)
        if unknown:
            errors.append(f"highlights[{i}] has unknown key(s): {', '.join(unknown)}")
        for key in sorted(HIGHLIGHT_KEYS):
            if not isinstance(item.get(key), str) or not item[key].strip():
                errors.append(f"highlights[{i}].{key} must be a non-empty string")
        text = item.get("text")
        if isinstance(text, str) and text.strip():
            tag = HIGHLIGHT_TAG.search(text)
            if tag is None or tag.group(1) == tag.group(2):
                errors.append(f"highlights[{i}].text {TAG_SHAPE_ERROR}")
            key = " ".join(text.split()).casefold()
            if key in seen:
                errors.append(f"highlights[{i}].text repeats highlights[{seen[key]}]")
            seen.setdefault(key, i)
            claim = _fold(HIGHLIGHT_TAG.sub("", text))
            if claim in evidence:
                errors.append(f"highlights[{i}].text repeats fit[{evidence[claim]}].evidence")
    return errors


def _fold(text: str) -> str:
    """Case, whitespace and closing punctuation folded, to compare a highlight with a fit row."""
    return " ".join(text.split()).casefold().rstrip(".;:, ")


def _highlights(data: dict) -> list[dict]:
    items = data.get("highlights")
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def _rows(data: dict) -> list[dict]:
    fit = data.get("fit")
    return [row for row in fit if isinstance(row, dict)] if isinstance(fit, list) else []


def case_errors(root: Path, job_dir: Path) -> list[str]:
    """Findings for one case.yaml: shape and budgets, the outbound guard and the city check on why/need/evidence,
    verbatim tracing of every source."""
    try:
        data = load_case(job_dir)
    except TrackerError as exc:
        return [str(exc)]
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    return data_errors(data, fact_sheet, terms, guard.load_config(root))


def data_errors(data: dict, fact_sheet: str, terms, config, describe=lambda finding: finding) -> list[str]:
    """The checks of `case_errors` on parsed data. The outbound guard runs on `why`, `need`, `evidence` and each highlight `text` only, never on a
    verbatim `source` quote (a fact-sheet line may hold what the guard flags in new text). `describe` turns each guard
    finding into the text to show (the headless guard passes a function that drops the excerpt)."""
    errors = _shape_errors(data)
    outbound = [("why", data.get("why"))]
    outbound += [(f"fit[{i}].{key}", row.get(key)) for i, row in enumerate(_rows(data)) for key in ("need", "evidence")]
    outbound += [(f"highlights[{i}].text", item.get("text")) for i, item in enumerate(_highlights(data))]
    for name, text in outbound:
        if isinstance(text, str):
            errors += [f"{name}: {describe(finding)}" for finding in guard.check_outbound(text, fact_sheet, terms, config=config)]
    errors += blocks.city_findings(fact_sheet, outbound)
    return errors + _source_errors(_rows(data), fact_sheet) + _highlight_source_errors(_highlights(data), fact_sheet)


def _numbers_in(text: str) -> set[str]:
    """Digit runs only ('90+' -> 175, '$2M' -> 3, '0 → 12' -> 0 and 27); every one in evidence must also be in its source."""
    return set(NUMBER.findall(text))


def source_problems(source: str, fact_sheet: str) -> list[str]:
    """What is wrong with one quoted `source`, as the tail of a message (`needs at least 3 words`, `fragments need at least 2 words each`,
    `not found verbatim in profile/fact-sheet.md`); empty when it is a long enough verbatim quote. A blank source is not judged here.
    Shared by the case.yaml check and `jf answer-guard`."""
    if not source.strip():
        return []
    problems = []
    if word_count(replay.ELLIPSIS.sub(" ", source)) < MIN_SOURCE_WORDS:
        problems.append(f"needs at least {MIN_SOURCE_WORDS} words")
    fragments = [f for f in replay.ELLIPSIS.split(source.strip().strip('"')) if f.strip()]
    if any(word_count(f) < MIN_FRAGMENT_WORDS for f in fragments):
        problems.append(f"fragments need at least {MIN_FRAGMENT_WORDS} words each")
    if not replay.traced(source, fact_sheet):
        problems.append("not found verbatim in profile/fact-sheet.md")
    return problems


def _source_errors(rows: list[dict], fact_sheet: str) -> list[str]:
    errors = []
    for i, row in enumerate(rows):
        source, evidence = row.get("source"), row.get("evidence")
        if isinstance(source, str):
            errors += [f"fit[{i}].source {problem}" for problem in source_problems(source, fact_sheet)]
        if isinstance(evidence, str) and isinstance(source, str) and not _numbers_in(evidence) <= _numbers_in(source):
            errors.append(f"fit[{i}].evidence: number not in source")
    return errors


def _role_company(heading: str) -> str | None:
    """The company of a role heading `<Company> — <Title>. <dates>, <place>` (the text before the em dash), else None: a heading with no
    em dash, or none with a year or `present` after it, is not a role (`Education`, `Identity`, `Personal work (site — name)`)."""
    company, dash, rest = heading.partition("—")
    company = company.strip()
    return company if dash and company and ROLE_DATES.search(rest) else None


def _employer_sections(fact_sheet: str) -> list[tuple[str | None, str]]:
    """(employer, whitespace-normalised text) per `## ` section of the fact sheet. A `###` heading stays inside its `##` section; text
    before the first `## ` is a section of its own. The employer is the company of a role heading (`_role_company`), else None; two
    headings for one company (any letter case) are one employer."""
    sections: list[tuple[str | None, list[str]]] = [(None, [])]
    seen: dict[str, str] = {}
    for line in fact_sheet.splitlines():
        if line.startswith("## "):
            company = _role_company(line[3:])
            sections.append((seen.setdefault(company.casefold(), company) if company else None, []))
        else:
            sections[-1][1].append(line)
    return [(employer, replay._norm(" ".join(lines))) for employer, lines in sections]


def _employer_names(employers: list[str]) -> tuple[dict[str, str], set[str]]:
    """(name -> employer, ambiguous first words). A tag names an employer by its full company name, or by its first word when no other
    employer starts with the same word (a full name always wins, and an ambiguous first word must be written in full)."""
    names = {employer: employer for employer in employers}
    owners: dict[str, set[str]] = {}
    for employer in employers:
        owners.setdefault(employer.split()[0].strip(",.:;"), set()).add(employer)
    for word, shared in owners.items():
        if len(shared) == 1:
            names.setdefault(word, next(iter(shared)))
    return names, {word for word, shared in owners.items() if len(shared) > 1 and word not in names}


def _tagged_employers(raw: list[str], names: dict[str, str], ambiguous: set[str]) -> tuple[list[str], list[str]]:
    """(employers a tag's names stand for, findings for names that stand for none or for two)."""
    tagged, errors = [], []
    for name in raw:
        if name in names:
            tagged.append(names[name])
        elif name in ambiguous:
            errors.append(f"tag names {name}, which is the first word of more than one employer: write the full company name")
        else:
            errors.append(f"tag names {name}, which is not an employer in the fact sheet's role headings")
    return tagged, errors


def _tag_errors(text: str, source: str, sections: list[tuple[str | None, str]]) -> list[str]:
    """The employer tag against the fact sheet. Each name must stand for an employer (a role heading's company, see `_employer_names`).
    A fragment found only in one employer's section needs that employer in the tag; a tag naming an employer needs a source from that
    employer's section or one that names it (its full name or first word), except the employer of the first role heading (the current
    one, listed first), which a tag may always carry. A source outside every employer section (the usage rules) leaves a tag naming
    only that first employer alone. Not judged when the fact sheet has no role headings."""
    tag = HIGHLIGHT_TAG.search(text)
    employers = list(dict.fromkeys(employer for employer, _ in sections if employer))
    if tag is None or not employers:
        return []
    names, ambiguous = _employer_names(employers)
    tagged, errors = _tagged_employers([name for name in tag.groups() if name], names, ambiguous)
    if errors:
        return errors
    if len(set(tagged)) < len(tagged):
        return [f"tag names {tagged[0]} twice"]
    fragments = [f for f in (replay._norm(p) for p in replay.ELLIPSIS.split(source.strip().strip('"'))) if f]
    supported = {
        employer for employer in employers
        if any(re.search(rf"(?<!\w){re.escape(name)}(?!\w)", source, re.IGNORECASE) for name, owner in names.items() if owner == employer)
    }
    for fragment in fragments:
        hits = {employer for employer, body in sections if employer and replay._bounded(fragment, body)}
        supported |= hits
        if hits and not hits & set(tagged):
            errors.append(f"tag must include {' or '.join(sorted(hits))}: its source is in the {' or '.join(sorted(hits))} section of the fact sheet")
    errors += [
        f"tag names {employer}, but its source is not from the {employer} section or about {employer}"
        for employer in tagged if employer != employers[0] and employer not in supported
    ]
    return list(dict.fromkeys(errors))


def _highlight_source_errors(items: list[dict], fact_sheet: str) -> list[str]:
    """Each highlight `source` is traced like a fit source; every digit run in its `text` must also be in that source, and the employer tag
    must fit the fact-sheet section the source comes from."""
    errors = []
    sections = _employer_sections(fact_sheet)
    for i, item in enumerate(items):
        source, text = item.get("source"), item.get("text")
        if isinstance(source, str):
            errors += [f"highlights[{i}].source {problem}" for problem in source_problems(source, fact_sheet)]
        if isinstance(text, str) and isinstance(source, str) and not _numbers_in(text) <= _numbers_in(source):
            errors.append(f"highlights[{i}].text: number not in source")
        if isinstance(text, str) and isinstance(source, str) and source.strip():
            errors += [f"highlights[{i}].text {problem}" for problem in _tag_errors(text, source, sections)]
    return errors


def validate_cases(root: Path) -> list[str]:
    """Every job folder holding a case.yaml is checked; a folder without one is simply not a dossier yet. Inside a tailor run, another job's
    folder is left to the run that is writing it (validate.other_runs_draft)."""
    errors = []
    for path in sorted((root / "tracker" / "jobs").glob(f"*/{FILE}")):
        if other_runs_draft(root, path.parent):
            continue
        rel = path.relative_to(root).as_posix()
        errors += [f"{rel}: {e}" for e in case_errors(root, path.parent)]
    return errors
