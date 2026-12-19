"""`jf init <dir>`: copy the example workspace (a fictional job search) to a new directory.

`jf init --starter <dir>` and `jf init --here --starter`: an empty, valid workspace for a new person (examples/starter: owner,
fact sheet, criteria, answer bank, master resume, companies and an empty tracker; no fictional jobs). `--here` writes into
`--root` and refuses when `profile/` or `tracker/jobs/` is already there, writing nothing.
"""
from __future__ import annotations

import shutil
from pathlib import Path

from . import store

REPO_ROOT = Path(__file__).resolve().parent.parent
EXAMPLE_DIR = REPO_ROOT / "examples" / "workspace"
STARTER_DIR = REPO_ROOT / "examples" / "starter"
OCCUPIED = (Path("profile"), Path("tracker") / "jobs")


def scaffold(dest: Path) -> list[Path]:
    """Copy the example workspace into dest (created if missing); return the files created.

    Refuses a destination that already holds anything, so an existing workspace is never overwritten.
    """
    dest = Path(dest)
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        raise store.TrackerError(f"{dest} exists and is not empty; choose a new or empty directory")
    if not EXAMPLE_DIR.is_dir():
        raise store.TrackerError(f"example workspace not found at {EXAMPLE_DIR}")
    shutil.copytree(EXAMPLE_DIR, dest, dirs_exist_ok=True)
    return sorted(path for path in dest.rglob("*") if path.is_file())


def scaffold_starter(dest: Path, *, here: bool) -> list[Path]:
    """Copy examples/starter into dest, then render the answers and the public criteria. Returns the files created.

    A new directory must be empty; `here` (an existing checkout) must not hold `profile/` or `tracker/jobs/` yet."""
    from . import bank, criteria  # bank reaches store; keep the demo path free of it

    dest = Path(dest)
    if here:
        writes = [path.relative_to(STARTER_DIR) for path in STARTER_DIR.rglob("*") if path.is_file()]
        taken = [str(name) for name in OCCUPIED if (dest / name).exists()]
        taken += [str(name) for name in writes if (dest / name).exists() and not any(str(name).startswith(f"{o}/") for o in OCCUPIED)]
        if taken:  # never overwrite: a user who wrote one of these first keeps it, and nothing is written
            raise store.TrackerError(f"{', '.join(taken)} already exists in {dest}; the starter only fills an empty copy")
    elif dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        raise store.TrackerError(f"{dest} exists and is not empty; choose a new or empty directory")
    if not STARTER_DIR.is_dir():
        raise store.TrackerError(f"starter files not found at {STARTER_DIR}")
    before = {path for path in dest.rglob("*")} if dest.exists() else set()
    shutil.copytree(STARTER_DIR, dest, dirs_exist_ok=True)
    bank.cmd_render(dest, None)
    if criteria.cmd_render(dest, None) != 0:
        raise store.TrackerError("the starter criteria did not render")
    return sorted(path for path in dest.rglob("*") if path.is_file() and path not in before)


def cmd_init(root, args) -> int:
    """The demo ignores --root (the destination is the positional argument); `--here --starter` writes into --root."""
    if args.here and not args.starter:
        raise ValueError("--here is only for --starter (the demo always goes to a new directory)")
    if args.here == bool(args.dir):
        raise ValueError("name a destination directory, or pass --here --starter to fill this checkout")
    if args.starter:
        dest = Path(root if args.here else args.dir).resolve()
        created = scaffold_starter(dest, here=args.here)
        print(f"created {len(created)} starter files in {dest}")
        print("next: type /jf-start in Claude Code (it reads uv run jf onboard status)")
        return 0
    dest = Path(args.dir).resolve()
    created = scaffold(dest)
    print(f"created {len(created)} files in {dest}")
    print("next steps:")
    # A per-command prefix, never a shell-wide variable: an exported one would point a real-repo `jf` at the example's file.
    prefix = f"JF_PRIVATE_ANSWERS={dest}/private-answers.example.yaml"
    # There is no global `jf`, and `uv run` from the demo folder would not find this project: name it.
    run = f"uv run --project {REPO_ROOT} jf"
    print("  (the prefix names the example's fictional comp figure; it is not your real file, so keep it per command)")
    print(f"  {prefix} {run} --root {dest} validate")
    print(f"  {prefix} JF_ROOT={dest} {run} local")
    return 0


def add_commands(sub) -> None:
    """Register `jf init <dir>` on the top-level subparsers."""
    parser = sub.add_parser("init", help="scaffold the example workspace, or with --starter an empty one for you")
    parser.add_argument("dir", nargs="?", help="destination directory (new or empty)")
    parser.add_argument("--starter", action="store_true", help="empty, valid skeletons for your own search (no fictional jobs)")
    parser.add_argument("--here", action="store_true", help="with --starter: fill --root (a fresh copy of the repo) instead of a new directory")
    parser.set_defaults(func=cmd_init)
