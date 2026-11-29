# Claims map — case study story copy

`site/content/story.json` carries two outbound sentences about the person whose pages these are (`headline`, `now`). `now` says only what they are building today: the generic link is public, so it carries no job-search signal; the `steps` and `rules` describe the system only. Every number about the person on the page comes from D1 (`case.yaml`, checked by `jf validate`) or from the public bundle (system facts), never from this file.

This is the Steadyhand template's placeholder, written for the fictional Jordan Example of `examples/workspace`. When you set up your own site, replace `story.json` (and `chrome.json`, `replay.json` and the diagram files) with your own words and rewrite this table so each sentence cites a line of your `profile/fact-sheet.md`.

| Claim in story.json | Fact-sheet line (quote) |
|---|---|
| headline: "Engineering director" | "Title: Director of Engineering." |
| headline: "Builds small teams" | "Growth arc: started with a team of 3 → built the team to 12 → group peaked at 40." |
| headline: "and the tools they rely on" | "Platform tooling built for the team is now used by 120+ engineers." |
| now: "Director of Engineering at Example Co" | "Title: Director of Engineering." (the employer is the template's stand-in; your own story names yours only as you choose to) |
| now: "building a platform team that helps other teams across the organization ship faster" | "Platform tooling built for the team is now used by 120+ engineers." |

Per-company intros live in `tracker/links.yaml`; per-company `why` and fit rows live in `tracker/jobs/<job>/case.yaml`. Both are checked by `jf link create` and `jf validate`.
