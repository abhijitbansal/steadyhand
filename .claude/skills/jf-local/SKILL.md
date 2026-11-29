---
name: jf-local
description: Start the job-finder local manager (the browser UI on 127.0.0.1) for the real tracker or the fictional example workspace, without ever printing its sign-in link or pairing token. Use when the user wants to open the manager, review jobs or candidates, or pair the extension.
argument-hint: "[example]"
disable-model-invocation: true
---

Argument: $ARGUMENTS (`example` means the demo workspace; empty means the real tracker; if it shows up unexpanded, ask which).

Never run `uv run jf local` without `--agent`. Without it the command prints the sign-in link and the extension pairing token, and an agent that reads them can use both. Never read `<config>/jf-local/pair-token`.

1. Run `uv run jf setup check`. Stop and follow `jf-setup` if anything required failed. If port 4827 says the manager is already running, ask the user whether to use it or stop it and start a new one, and wait for the answer. Say that a new sign-in link opens only at a new start, so a browser with no signed-in tab needs a new start, and that stopping ends the running manager's sign-in and should wait if Approve documents or Commit and push is in progress, because a stop does not detect those.
   - **Use it:** tell the user the address (`http://127.0.0.1:4827`), skip steps 3 to 6, do steps 2, 7 and 8, then end. Do not stop it.
   - **Stop it:** if it is a background task you started, use step 9, then continue with step 2. Otherwise run `uv run jf local --agent --stop`, only after this answer. Exit 0 or 1 means it is not running any more: continue with step 2. Exit 2 means it refused or failed, for example because a headless run is active or the manager has no record from this launcher: tell the user the message, and do not kill the process another way.
2. Run `uv run jf extension status`. Always tell the user what it says: whether the code matches `origin/main`, whether Chrome has it installed from this folder and turned on, and its notes. The extension has no build step, so "latest" means the folder matches. Exit 0 is ready, exit 1 has `next:` steps for step 7, exit 2 means it could not tell: ask the user to look at `chrome://extensions`. Only this command reads Chrome's settings: never open Chrome's profile files yourself.
3. Example workspace: if `~/jf-demo` does not exist, run `uv run jf init ~/jf-demo`. The example needs `JF_ROOT=~/jf-demo` and its own fictional answers file, `JF_PRIVATE_ANSWERS=~/jf-demo/private-answers.example.yaml`, on the start command below: without it `jf local-data` stops on the entry it cannot find. Its fictional answer values are not the user's.
4. Real tracker: warn first that on `main` (or a detached HEAD) the manager creates and switches to a `jobs/<date>-local` branch, and that it never commits, pushes or opens a PR. Continue only if the user agrees; `--no-branch` skips the switch.
5. Start it in the background so you can keep working, with `--agent`: `uv run jf local --agent` (example: `JF_PRIVATE_ANSWERS=~/jf-demo/private-answers.example.yaml JF_ROOT=~/jf-demo uv run jf local --agent`). A start builds the app (it takes a while) when there is no build or a source file in `local/` or the shared `site/` folders is newer than it, as after a pull; otherwise it reuses the build.
6. Wait for the line `Local manager is running at http://127.0.0.1:<port>`. The browser opens by itself with the sign-in link. Tell the user the address and that the link was not printed.
7. If step 2 exited 1, guide the user through its `next:` steps one at a time, and wait for each. `uv run jf extension open` opens `chrome://extensions`. Every click there is the user's: never send keystrokes or clicks to the Mac. Merge or switch branches only if the user asks. That needs a manager restart (it rebuilds by itself when `local/` changed), so ask first if the user chose to keep the running one. Then run `uv run jf extension status` again and report the new result.
8. To pair the extension, the user presses **Pair the extension** on the manager's Pair page; see `jf-extension`. You never press it, and you never ask for or open the token. `jf extension status` cannot see pairing: ask the user whether the panel header says **Connected**.
9. Stop it with the background-task stop of your harness (it sends SIGTERM and the server tree exits), or Ctrl-C in a terminal. Report if you started it and left it running.
