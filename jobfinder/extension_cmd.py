"""`jf extension info|status|open`: where the unpacked Chrome extension is, which id Chrome will give it, and whether Chrome has it.

`info` is read-only. `status` is in `extension_status.py`. `open` makes one launch of `open -a "Google Chrome" chrome://extensions` on macOS; it sends no keystrokes
or clicks (Developer mode and Load unpacked stay the owner's). The id is derived from the manifest `key` by Chrome's rule and
compared with the constant the local server trusts (`local/lib/extension-id.ts`).
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

from . import extension_status

EXIT_OK, EXIT_FINDINGS, EXIT_ERROR = 0, 1, 2
PACKAGE_ROOT = Path(__file__).resolve().parent.parent
MIN_KEY_BYTES = 100
EXTENSIONS_URL = "chrome://extensions"
PINNED_ID = re.compile(r'^export const EXTENSION_ID = "([^"]*)";$', re.M)
STEPS = (
    "Open chrome://extensions and turn on Developer mode (top right).",
    "Click Load unpacked and choose the extension folder printed above.",
    "On the extension's details page set Site access to On click.",
    "With the manager running, open its Pair page and press Pair the extension.",
)


def extension_id_from_key(key_base64: str) -> str:
    try:
        der = base64.b64decode(key_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("manifest key is not base64") from exc
    if len(der) < MIN_KEY_BYTES:
        raise ValueError("manifest key is not a base64 DER public key")
    digest = hashlib.sha256(der).hexdigest()[:32]
    return "".join(chr(ord("a") + int(digit, 16)) for digit in digest)


def info(repo: Path) -> dict:
    manifest_path = Path(repo) / "extension" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    key = manifest.get("key")
    if not isinstance(key, str) or not key:
        raise ValueError(f"{manifest_path} has no key")
    ext_id = extension_id_from_key(key)
    pinned_source = (Path(repo) / "local" / "lib" / "extension-id.ts").read_text(encoding="utf-8")
    match = PINNED_ID.search(pinned_source)
    return {
        "path": str(Path(repo) / "extension"), "id": ext_id, "name": manifest.get("name", ""), "version": manifest.get("version", ""),
        "minimum_chrome_version": manifest.get("minimum_chrome_version", ""), "pinned_id_matches": bool(match and match.group(1) == ext_id),
    }


def _render(data: dict) -> str:
    lines = [f"extension folder: {data['path']}", f"extension id: {data['id']}",
             f"name and version: {data['name']} {data['version']}", f"minimum Chrome: {data['minimum_chrome_version']}"]
    if not data["pinned_id_matches"]:
        lines.append("error: the id derived from the manifest key does not match local/lib/extension-id.ts; the manager would refuse this extension")
    lines.append("steps:")
    lines += [f"  {n}. {step}" for n, step in enumerate(STEPS, 1)]
    return "\n".join(lines)


def cmd_info(root, args) -> int:
    data = info(PACKAGE_ROOT)
    print(json.dumps(data) if args.json else _render(data))
    return EXIT_OK if data["pinned_id_matches"] else EXIT_FINDINGS


def cmd_status(root, args) -> int:
    data = extension_status.report(info(PACKAGE_ROOT), PACKAGE_ROOT, fetch=not args.no_fetch, install_steps=STEPS)
    print(json.dumps(data) if args.json else extension_status.render(data))
    if data["verdict"] == "cannot-tell":
        print("error: could not tell whether the extension is current and installed; see the report above and look at chrome://extensions", file=sys.stderr)
        return EXIT_ERROR
    return EXIT_OK if data["verdict"] == "ready" else EXIT_FINDINGS


def _run(argv: list[str]) -> int:
    try:
        return subprocess.run(argv, check=False, timeout=15).returncode
    except (OSError, subprocess.SubprocessError):
        return 1


def open_extensions_page(run: Callable[[list[str]], int] = _run, platform: str = sys.platform) -> int:
    manual = f"open {EXTENSIONS_URL} in Chrome yourself"
    if platform != "darwin":
        print(f"error: opening Chrome is only automated on macOS; {manual}", file=sys.stderr)
        return EXIT_ERROR
    if run(["open", "-a", "Google Chrome", EXTENSIONS_URL]) != 0:
        print(f"error: could not launch Chrome; {manual}", file=sys.stderr)
        return EXIT_ERROR
    print(f"opened {EXTENSIONS_URL}")
    return EXIT_OK


def cmd_open(root, args) -> int:
    return open_extensions_page()


def add_commands(sub) -> None:
    parser = sub.add_parser("extension", help="where the unpacked Chrome extension is, its id, whether Chrome has it, and open Chrome's extensions page")
    actions = parser.add_subparsers(dest="extension_command", required=True)
    show = actions.add_parser("info", help="folder, pinned id, minimum Chrome version and the install steps")
    show.add_argument("--json", action="store_true", help="one JSON object instead of text")
    show.set_defaults(func=cmd_info)
    status = actions.add_parser("status", help="is extension/ current, and has Chrome loaded it from this folder (exit 1 with the next steps when not)")
    status.add_argument("--json", action="store_true", help="one JSON object instead of text")
    status.add_argument("--no-fetch", action="store_true", help="skip git fetch origin (offline)")
    status.set_defaults(func=cmd_status)
    launch = actions.add_parser("open", help="open chrome://extensions in Chrome (macOS)")
    launch.set_defaults(func=cmd_open)
