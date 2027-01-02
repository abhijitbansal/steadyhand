---
name: jf-extension
description: Install and pair the Steadyhand Apply Panel Chrome extension (unpacked, Developer mode), and fix Not paired, Token rejected or jf local is not running. Use when the user wants the extension in Chrome or the panel will not connect.
disable-model-invocation: true
---

The extension is loaded unpacked from this repo. Developer mode, Load unpacked and the Pair press are the user's clicks. Never send keystrokes or clicks to the Mac to do them for the user.

1. Run `uv run jf extension info`. Exit 1 means the id derived from the manifest key no longer matches `local/lib/extension-id.ts`: stop, report it, and fix nothing by hand (run `node extension/scripts/extension-id.mjs` only if the user asks).
2. Run `uv run jf extension status` and tell the user what it says. Exit 0 means the code matches `origin/main` and Chrome has it from this folder: skip to step 6 (pairing). Exit 1 means follow its `next:` steps; use the walk-through in steps 3 to 5 only when Chrome does not have it. Exit 2 means it could not tell: ask the user to look at `chrome://extensions`, then go to step 3 if the extension is not there and step 6 if it is. Never open Chrome's profile files yourself.
3. Read out the folder path and the id from the output. Chrome must be 123 or newer (step 1's output says the minimum).
4. Run `uv run jf extension open` to open `chrome://extensions` (macOS; elsewhere the command says to open it yourself).
5. Walk the user through, one step at a time, and wait for each: turn on Developer mode, click Load unpacked, choose the printed folder. Site access needs no change: its details page lists only the sites the user allowed when the panel asked. Then ask them to read the id shown on the card: it must equal the printed id. A different id means the wrong folder or a copied extension; the manager will refuse it. Run `uv run jf extension status` again to confirm.
6. Pair: the manager must be running. You cannot start it for them with `jf-local` (the model may not call it): ask the user to type `/jf-local`. The user opens its Pair page from the header and presses **Pair the extension**. Never ask for, read or relay the pairing token. If the one-click pairing does not work, the user shows the token on the manager's Pair page (Show) and pastes it into the panel; you are not part of that.
7. Check the panel header: **Connected** is done. **Not paired** or **Token rejected: re-pair** means press Pair again on the same server address (`127.0.0.1`, never `localhost`). **jf local is not running** means ask the user to type `/jf-local` (the model may not call it). If the user asks you to confirm by screenshot, view one they take; do not drive the browser.
8. Say what the panel can and cannot do: it fills and attaches on the user's click, never submits, and never touches LinkedIn pages. Details are in `extension/README.md`.
