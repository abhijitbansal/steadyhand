"""profile/owner.yaml: who this workspace belongs to (display name, file-name stem, contact, site address, flags).

One file per person, tracked in that person's private copy and never in the public template. Every place that used to
hardcode the owner reads it through `load`. Node (the local manager) and the site get the values from `jf owner show --json`,
`jf local-data` and `jf export`, so nothing outside Python parses YAML.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

import yaml

from .store import TrackerError

OWNER_FILE = Path("profile") / "owner.yaml"
DEFAULT_MASTER_DIR = Path("profile") / "resumes" / "master"
RESUMES_DIR = PurePosixPath("profile/resumes")
FILE_STEM = re.compile(r"[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+){0,5}")
MAX_STEM = 50  # the site cuts each download-name part at 50 characters (site/lib/download-name.ts)
RESERVED_STEM_PARTS = frozenset({"resume", "cover", "letter"})  # they would make the resume and cover file names ambiguous
SITE_URL = re.compile(r"https://[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?")
PROFILE_URL = re.compile(r"https://[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?(?:[/?#][^\s\"'<>`\\]*)?", re.I)
MAX_PROFILE_URL = 200  # the pages show it as a link; nothing is normalised, so the limit is on what was typed
# The same rule as MASTER_DIR in local/lib/runner-config.ts (the tailor run's allowlist and prompt are built from it; a folder that fails
# there only shows "Claude could not be started"). `archetypes` is the folder of the archetype resumes, never a master.
MASTER_FOLDER = re.compile(r"[a-z0-9][a-z0-9-]{0,40}")
RESERVED_MASTER_FOLDERS = frozenset({"archetypes"})
# One plain address: the pages put it in `mailto:`, where `?`, `&`, `#`, a space or `:` would add a header, a body or a second recipient.
CONTACT_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
MAX_CONTACT_EMAIL = 254
REQUIRED = ("display_name", "file_stem")
OPTIONAL = ("contact_email", "website", "linkedin", "site_url", "github_handle", "pronouns", "current_employer",
            "master_resume_dir", "show_credit")


@dataclass(frozen=True)
class Owner:
    display_name: str
    file_stem: str
    contact_email: str | None = None
    website: str | None = None
    linkedin: str | None = None
    site_url: str | None = None
    github_handle: str | None = None
    pronouns: str | None = None
    current_employer: bool = False
    master_resume_dir: Path = DEFAULT_MASTER_DIR
    show_credit: bool = True


def _problem(message: str) -> TrackerError:
    return TrackerError(f"{OWNER_FILE}: {message}")


def _text(data: dict, key: str, required: bool = False) -> str | None:
    value = data.get(key)
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value.strip():
        raise _problem(f"{key} must be non-empty text")
    return value.strip()


def _flag(data: dict, key: str, default: bool) -> bool:
    value = data.get(key, default)
    if not isinstance(value, bool):
        raise _problem(f"{key} must be true or false")
    return value


def _stem(data: dict) -> str:
    stem = data.get("file_stem")
    if not isinstance(stem, str) or len(stem) > MAX_STEM or not FILE_STEM.fullmatch(stem):
        raise _problem("file_stem must be letters and digits in up to six hyphenated parts, starting with a capital "
                       f"letter, at most {MAX_STEM} characters (for example Jordan-Example)")
    if RESERVED_STEM_PARTS & {part.lower() for part in stem.split("-")}:
        raise _problem("file_stem must not have a part named Resume, Cover or Letter (the file names would be ambiguous)")
    return stem


def _site_url(data: dict) -> str | None:
    url = data.get("site_url")
    if url is None:
        return None
    if not isinstance(url, str) or not SITE_URL.fullmatch(url):
        raise _problem("site_url must be https://<host> with no path, or null when the case-study site is off")
    return url


def _profile_url(data: dict, key: str) -> str | None:
    url = data.get(key)
    if url is None:
        return None
    if not isinstance(url, str) or len(url) > MAX_PROFILE_URL or not PROFILE_URL.fullmatch(url):
        raise _problem(f"{key} must be an https:// address of at most {MAX_PROFILE_URL} characters (no spaces or quotes), or null")
    return url


def _contact_email(data: dict) -> str | None:
    address = _text(data, "contact_email")
    if address is not None and (len(address) > MAX_CONTACT_EMAIL or not CONTACT_EMAIL.fullmatch(address)):
        raise _problem("contact_email must be one plain address such as name@example.com (no spaces, ?, &, # or :), or null")
    return address


def _master_dir(data: dict) -> Path:
    value = data.get("master_resume_dir")
    if value is None:
        return DEFAULT_MASTER_DIR
    path = PurePosixPath(value) if isinstance(value, str) else None
    if path is None or path.is_absolute() or ".." in path.parts or path.parent != RESUMES_DIR:
        raise _problem("master_resume_dir must be one folder directly under profile/resumes/")
    if not MASTER_FOLDER.fullmatch(path.name) or path.name in RESERVED_MASTER_FOLDERS:
        raise _problem("master_resume_dir must be profile/resumes/<name>: lower-case letters, digits and hyphens (at most 41 characters, "
                       "starting with a letter or digit), and not archetypes")
    return Path(*path.parts)


def parse(data: object) -> Owner:
    if not isinstance(data, dict):
        raise _problem("must be a YAML mapping")
    if any(not isinstance(key, str) for key in data):
        raise _problem("every key must be text (a key such as 1: is not allowed)")
    unknown = sorted(set(data) - set(REQUIRED) - set(OPTIONAL))
    if unknown:
        raise _problem(f"unknown key(s): {', '.join(map(str, unknown))}")
    return Owner(
        display_name=_text(data, "display_name", required=True),
        file_stem=_stem(data),
        contact_email=_contact_email(data),
        website=_profile_url(data, "website"),
        linkedin=_profile_url(data, "linkedin"),
        site_url=_site_url(data),
        github_handle=_text(data, "github_handle"),
        pronouns=_text(data, "pronouns"),
        current_employer=_flag(data, "current_employer", False),
        master_resume_dir=_master_dir(data),
        show_credit=_flag(data, "show_credit", True),
    )


def load_or_none(root: Path) -> Owner | None:
    """The owner, or None when profile/owner.yaml is absent. A file that exists but is unusable raises TrackerError."""
    path = Path(root) / OWNER_FILE
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError:
        raise _problem("invalid YAML") from None
    return parse(data)


def load(root: Path) -> Owner:
    found = load_or_none(root)
    if found is None:
        raise _problem("missing (run /jf-start, or copy examples/workspace/profile/owner.yaml and edit it)")
    return found


def resume_glob(o: Owner) -> str:
    return f"{o.file_stem}-Resume-*.pdf"


def cover_glob(o: Owner) -> str:
    return f"{o.file_stem}-Cover-Letter-*.pdf"


def output_name_re(o: Owner) -> re.Pattern:
    """The files `jf tailor-finalize` renders for this owner."""
    return re.compile(rf"^{re.escape(o.file_stem)}-(Resume|Cover-Letter)-[A-Za-z0-9]+\.(pdf|txt)$")


def show(o: Owner) -> dict:
    """What `jf owner show --json` prints: what Node and the site need, nothing more."""
    return {"display_name": o.display_name, "file_stem": o.file_stem, "site_url": o.site_url, "show_credit": o.show_credit,
            "current_employer": o.current_employer, "master_resume_dir": o.master_resume_dir.as_posix()}


def validate_errors(root: Path) -> list[str]:
    try:
        load_or_none(root)
    except TrackerError as exc:
        return [str(exc)]
    return []


def cmd_owner_show(root: Path, args) -> int:
    print(json.dumps(show(load(root)), sort_keys=True))
    return 0


def add_commands(sub) -> None:
    p = sub.add_parser("owner", help="the workspace owner's profile/owner.yaml")
    osub = p.add_subparsers(dest="owner_command", required=True)
    show_p = osub.add_parser("show", help="print the owner fields Node and the site need, as JSON")
    show_p.add_argument("--json", action="store_true", required=True)
    show_p.set_defaults(func=cmd_owner_show)
