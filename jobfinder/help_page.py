"""`jf help open`: open the local manager's Help page in the browser.

Exit 0 opened, 1 no manager of this launcher answers on that port (nothing is opened), 2 the browser opener failed or the port is
invalid. The address carries no token: the page rides the cookie the manager's own sign-in tab set, so this never needs the sign-in
link and an agent may run it. Everything goes through the agent-mode opener, which discards the opener's output.
"""
from __future__ import annotations

import sys
from collections.abc import Callable

from . import local

EXIT_OK, EXIT_NOT_RUNNING, EXIT_ERROR = 0, 1, 2


def open_help(port: int, *, answers: Callable[[int], bool] | None = None, opener: Callable[[str], bool] | None = None) -> int:
    answers = answers or local.answers_as_launched
    opener = opener or local.open_quietly
    if not answers(port):
        print(f"No manager started by jf local answers on port {port}. Type /jf-local, then run /jf-help again. If it is on another port: uv run jf help open --port <port>")
        return EXIT_NOT_RUNNING
    url = f"http://{local.LOOPBACK}:{port}/help"
    if not opener(url):
        print(f"could not open a browser; open {url} yourself", file=sys.stderr)
        return EXIT_ERROR
    print(f"Opened {url}")
    return EXIT_OK


def cmd_overview(root, args) -> int:
    """Bare `jf help`: where to look, so a newcomer's first guess does not end in a usage error."""
    print("Steadyhand help\n"
          "  /jf-start              the guided first session (type it in Claude Code)\n"
          "  /jf-help               ask what is left to set up, or how something works\n"
          "  uv run jf skills list  every skill and command, with what it is for\n"
          "  uv run jf --help       every jf command\n"
          "  uv run jf help open    the local manager's Help page (the manager must be running: type /jf-local)")
    return EXIT_OK


def cmd_open(root, args) -> int:
    return open_help(local._check_port(args.port))  # a bad port raises ValueError, which the CLI turns into exit 2


def add_commands(sub) -> None:
    parser = sub.add_parser("help", help="the local manager's Help page")
    parser.set_defaults(func=cmd_overview)
    actions = parser.add_subparsers(dest="help_command")
    opening = actions.add_parser("open", help="open the Help page of the running manager in the browser")
    opening.add_argument("--port", type=int, default=local.DEFAULT_PORT, help=f"the manager's port (default {local.DEFAULT_PORT})")
    opening.set_defaults(func=cmd_open)
