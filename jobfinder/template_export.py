"""`jf template export --out DIR`: the Steadyhand template, built from template/manifest.yaml and template/overlay/ (spec 6.5).

Fail-closed: refuses when DIR exists and is not empty or when a shipped path has uncommitted changes; builds in a hidden
folder beside DIR, runs the leak gate (`template_gate`, exact owner terms) and the owner-overlap gate (`template_overlap`, text shared
with the fact sheet and resumes) on it, and renames it to DIR only when both find nothing. On findings the build
is removed and nothing is written. Only tracked files ship, so a stray note under an included folder never publishes.
Exit 0 exported, 1 gate findings (each `<path>: <kind> <count>`, never the term), 2 refused.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from . import template_gate, template_manifest, template_overlap

EXIT_OK, EXIT_FINDINGS = 0, 1


@dataclass(frozen=True)
class ExportResult:
    files: int
    findings: list[str] = field(default_factory=list)
    binaries: list[str] = field(default_factory=list)


def _dirty_shipped(root: Path, manifest: template_manifest.Manifest) -> list[str]:
    out = subprocess.run(["git", "status", "--porcelain", "-z", "--untracked-files=no"], cwd=root, capture_output=True,
                         check=True).stdout.decode("utf-8")
    paths = [entry[3:] for entry in out.split("\0") if len(entry) > 3]
    return [path for path in paths if manifest.ships(path) or path.startswith(template_manifest.OVERLAY + "/")]


def _copy(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    if source.is_symlink():
        target.symlink_to(source.readlink())
    else:
        shutil.copy2(source, target)


# Keys of the project settings that belong to one person's own setup: the plugin trim names plugins and marketplaces only the
# owner has installed. The owner keeps them; the template's copy of the file drops them.
SETTINGS_FILE = ".claude/settings.json"
PERSONAL_SETTINGS_KEYS = ("enabledPlugins", "extraKnownMarketplaces")


def _strip_personal_settings(build: Path) -> None:
    path = build / SETTINGS_FILE
    if not path.is_file() or path.is_symlink():
        return
    if not path.resolve().is_relative_to(build.resolve()):
        raise ValueError(f"{SETTINGS_FILE} resolves outside the build folder (a linked folder?); refusing to write there")
    settings = json.loads(path.read_text(encoding="utf-8"))
    if not any(key in settings for key in PERSONAL_SETTINGS_KEYS):
        return
    kept = {key: value for key, value in settings.items() if key not in PERSONAL_SETTINGS_KEYS}
    path.write_text(json.dumps(kept, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def _is_text(path: Path) -> bool:
    try:
        path.read_bytes().decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def export(root: Path, out: Path) -> ExportResult:
    root, out = Path(root), Path(out)
    if out.exists() and (not out.is_dir() or any(out.iterdir())):
        raise ValueError(f"{out} exists and is not empty; choose a new or empty folder")
    manifest = template_manifest.load(root)
    dirty = _dirty_shipped(root, manifest)
    if dirty:
        raise ValueError(f"uncommitted changes in shipped paths ({', '.join(dirty[:5])}); commit them first")
    out.parent.mkdir(parents=True, exist_ok=True)
    build = Path(tempfile.mkdtemp(prefix=f".{out.name}-build-", dir=out.parent))
    try:
        shipped = template_manifest.exported_files(root)
        for rel in shipped:
            _copy(root / rel, build / rel)
        overlay = template_manifest.overlay_files(root)
        for rel in overlay:
            target = build / rel
            if target.exists() or target.is_symlink():
                target.unlink()
            _copy(root / template_manifest.OVERLAY / rel, target)
        _strip_personal_settings(build)
        found = template_gate.terms(root)
        allow = template_gate.read_allow(root / template_gate.ALLOW_FILE)
        findings = template_gate.scan(build, found, allow, require_terms=(root / "profile" / "owner.yaml").is_file())
        findings += template_overlap.scan(build, root, mask=template_gate.path_masker(found))
        files = sorted(p for p in build.rglob("*") if p.is_file() or p.is_symlink())
        binaries = sorted(p.relative_to(build).as_posix() for p in files if p.is_file() and not p.is_symlink() and not _is_text(p))
        if findings:
            return ExportResult(len(files), findings, binaries)
        if out.exists():
            out.rmdir()  # empty, checked above
        build.rename(out)
        return ExportResult(len(files), [], binaries)
    finally:
        if build.exists():
            shutil.rmtree(build)  # only the build folder this call created


def cmd_export(root, args) -> int:
    result = export(Path(root), Path(args.out))
    if result.findings:
        print("\n".join(result.findings))
        print(f"{len(result.findings)} finding(s); nothing written")
        return EXIT_FINDINGS
    print("\n".join(f"non-text: {path}" for path in result.binaries))
    print(f"exported {result.files} files to {args.out} ({len(result.binaries)} non-text: check their pixels before publishing)")
    return EXIT_OK


def add_commands(sub) -> None:
    parser = sub.add_parser("template", help="for the template's maintainer; not used in a copy")
    actions = parser.add_subparsers(dest="template_command", required=True)
    go = actions.add_parser("export", help="build the template into a new folder; fails closed on any owner term")
    go.add_argument("--out", required=True)
    go.set_defaults(func=cmd_export)
