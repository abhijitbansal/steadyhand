---
name: Steadyhand public showcase
description: A keynote stage for a careful tool. One lit paper window on an ink stage, stage-white type, and one amber that marks the places only the person decides.
colors:
  ink: "#05070a"
  ink-raised: "#0b0e13"
  graphite: "#14171d"
  stage-white: "#f5f4ef"
  stage-dim: "#a2a5ad"
  ghost-ink: "#262b35"
  amber: "#ffb547"
  amber-ink: "#1d1406"
  amber-wash: "#fff4e0"
  amber-wash-ink: "#5c3b00"
  paper: "#f7f5ef"
  paper-ink: "#1d1c1a"
  paper-muted: "#6e695f"
  paper-line: "#e3ddd0"
  paper-chip: "#ece7dc"
  manager-blue: "#2d56b3"
  manager-red: "#a3341f"
  checked-green: "#2e8a4e"
typography:
  display:
    fontFamily: "'Mona Sans Variable', system-ui, sans-serif"
    fontSize: "clamp(46px, 7.4vw, 116px)"
    fontWeight: 720
    lineHeight: 0.94
    letterSpacing: "-0.045em"
  headline:
    fontFamily: "'Mona Sans Variable', system-ui, sans-serif"
    fontSize: "clamp(38px, 5.4vw, 80px)"
    fontWeight: 720
    lineHeight: 1
    letterSpacing: "-0.04em"
  caption-title:
    fontFamily: "'Mona Sans Variable', system-ui, sans-serif"
    fontSize: "clamp(30px, 4.2vw, 58px)"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.035em"
  never-line:
    fontFamily: "'Mona Sans Variable', system-ui, sans-serif"
    fontSize: "clamp(40px, 6.4vw, 96px)"
    fontWeight: 740
    lineHeight: 0.98
    letterSpacing: "-0.045em"
  lede:
    fontFamily: "'Mona Sans Variable', system-ui, sans-serif"
    fontSize: "clamp(18px, 1.5vw, 21px)"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "-0.01em"
  body:
    fontFamily: "'Mona Sans Variable', system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "-0.01em"
  label:
    fontFamily: "'Mona Sans Variable', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  mono:
    fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.75
    letterSpacing: "0em"
  manager-title:
    fontFamily: "'Source Serif 4 Variable', Georgia, serif"
    fontSize: "54px"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "-0.02em"
  manager-body:
    fontFamily: "'Source Serif 4 Variable', Georgia, serif"
    fontSize: "23px"
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: "0em"
  manager-score:
    fontFamily: "'Source Serif 4 Variable', Georgia, serif"
    fontSize: "150px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.04em"
rounded:
  sm: "6px"
  md: "8px"
  lg: "14px"
  window: "16px"
  xl: "20px"
  panel: "28px"
  pill: "999px"
spacing:
  hairline: "1px"
  xs: "8px"
  sm: "14px"
  md: "26px"
  lg: "56px"
  gutter: "clamp(20px, 5vw, 72px)"
  section: "clamp(96px, 14vw, 200px)"
  nav-height: "52px"
components:
  pill:
    backgroundColor: "{colors.stage-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 26px"
    height: "48px"
  pill-small:
    backgroundColor: "{colors.stage-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "34px"
  topnav:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.stage-dim}"
    height: "{spacing.nav-height}"
  rail-chip:
    textColor: "{colors.stage-dim}"
    rounded: "{rounded.pill}"
    padding: "5px 12px"
  rail-chip-on:
    backgroundColor: "{colors.stage-white}"
    textColor: "{colors.ink}"
  device-window:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.window}"
  manager-card:
    backgroundColor: "#ffffff"
    textColor: "{colors.paper-ink}"
    rounded: "{rounded.lg}"
    padding: "16px 26px"
  manager-button:
    backgroundColor: "#ffffff"
    textColor: "{colors.paper-ink}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "38px"
  manager-button-gate-lit:
    backgroundColor: "{colors.amber-wash}"
    textColor: "{colors.amber-wash-ink}"
  amber-tag:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.amber-ink}"
    rounded: "{rounded.pill}"
    padding: "8px 14px"
  manager-chip:
    backgroundColor: "{colors.paper-chip}"
    textColor: "{colors.paper-muted}"
    rounded: "{rounded.pill}"
    padding: "4px 12px"
  never-field:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.amber-ink}"
  graphite-card:
    backgroundColor: "{colors.graphite}"
    textColor: "{colors.stage-white}"
    rounded: "{rounded.panel}"
    padding: "24px 28px"
  terminal:
    backgroundColor: "{colors.ink-raised}"
    textColor: "{colors.stage-white}"
    rounded: "{rounded.xl}"
    padding: "0 24px 22px"
    typography: "{typography.mono}"
---

# Design System: Steadyhand public showcase

## Overview

**Creative North Star: "The Keynote Stage"**

One lit object on a black stage, one idea per scroll. The page is an ink-dark room (#05070a) with stage-white type set at presentation scale, and the only thing that is lit is the manager window: a warm paper screen that rises out of the dark, flattens, and plays one fictional job (Jordan Example applying to Acme AI) through find, score, tailor, apply and follow-up. Everything around it is quiet so the window can carry the proof.

Colour is a rule, not a mood. White and paper are what the tool did; amber is where a person decides. The never-list that follows the stage is not a card on the page but the page itself: one flat amber field held across the whole section, so the refusals read as the handover from tool to person. The guide, the one long read, leaves the stage for the manager's own paper while its head and nav stay ink.

The build has no glow, no gradient headline, no blur and no illustration. The single soft light behind the window is a 7 percent white radial. Depth comes from stacking: panels slide up over one another inside the window, and a perspective tilt flattens as the window rises. It rejects the purple-glow AI-copilot launch page and any auto-apply pitch.

**Key Characteristics:**
- Ink ground, stage-white type, graphite panels; paper only inside the manager window and on the guide.
- One amber, reserved for the person's side of the line: gates, the never-field, focus and selection.
- Mona Sans at keynote scale with tight negative tracking; Source Serif 4 only inside the manager window.
- The page is driven by one scroll loop: the stage is 1100svh tall and writes styles straight onto elements, with no CSS transitions on anything scroll-driven.
- Depth by stacked layers and one tilt, never backdrop blur.
- Sentence case on the stage and in headings; small uppercase appears only on the manager's reason tags and the guide's table heads.

## Colors

A near-black stage, a bone-white voice, one amber, and a second palette of warm paper that lives only inside the manager window and the guide.

### Primary
- **Stage White** (#f5f4ef): page type, the primary pill and the active rail chip. White means the agent did it or the page is speaking.
- **Gate Amber** (#ffb547): the lit gate button ring, the "you press it" tag, the Submit ring, the never-field, the closing apron, the focus ring and text selection. It means a decision only the person makes.

### Secondary
- **Manager Blue** (#2d56b3): the manager's own accent. It marks the current nav tab, trace lines from resume to fact sheet, pursue chips and the current timeline step. Never used on the stage chrome.
- **Manager Red** (#a3341f): gaps and warnings inside the manager (a stat count, the "gap" reason tag).
- **Checked Green** (#2e8a4e): done dots in checklists and the apply side panel, and the manager's done states; the terminal's ok mark uses a lighter green (#7fd18f) of its own.

### Neutral
- **Ink** (#05070a): the stage ground, the nav, the page background.
- **Ink Raised** (#0b0e13): the beta bar and the terminal body.
- **Graphite** (#14171d): trees, step cards and code chips on the dark pages.
- **Stage Dim** (#a2a5ad): secondary type on ink: subheads, nav links, captions, body under headlines.
- **Ghost Ink** (#262b35): the giant footer wordmark, barely above the ground.
- **Paper** (#f7f5ef), **Paper Ink** (#1d1c1a), **Paper Muted** (#6e695f), **Paper Line** (#e3ddd0), **Paper Chip** (#ece7dc): the manager window and the guide's reading surface. Paper carries a dot grid (22px pitch, 13 percent ink) inside the window panels.
- **Amber Ink** (#1d1406): type and rules on amber. **Amber Wash** (#fff4e0) with **Amber Wash Ink** (#5c3b00): a lit gate button and the apply panel's stop box, inside paper.

### Named Rules
**The Person's Side Rule.** Amber appears where a person acts or is protected: a gate, a refusal, a focus ring. A control that the tool operates stays white or paper. If a new element wants amber for emphasis alone, it does not get it.
**The One Lit Object Rule.** Only the manager window is light on the stage pages. Nothing else on an ink page may be a white or paper field larger than a pill.
**The Two Palettes Rule.** The stage pages speak in ink, white and amber. The manager window speaks in paper, serif, blue and red. Do not cross them: no blue on the stage, no amber-on-ink decoration inside the window apart from the gate.

## Typography

**Display and Body Font:** Mona Sans Variable (system-ui, sans-serif). A grotesque set heavy and tight for keynote scale, light and open in body copy.
**Manager Font:** Source Serif 4 Variable (Georgia, serif). Used only for the window's titles, company names, scores and ledes, so the screen reads as a document, not a dashboard.
**Mono:** the system monospace stack, for commands, file names, the file tree and the trace tags inside the manager.

**Character:** Large, tight, white-on-black headlines that land one claim at a time; a calm serif inside the lit window. Display weights sit between 700 and 740, never at the extremes.

### Hierarchy
- **Display** (720, clamp 46px to 116px, 0.94, -0.045em): the hero headline, two lines, centred.
- **Headline** (720, clamp 38px to 80px, 1.0, -0.04em): section titles below the stage.
- **Caption Title** (700, clamp 30px to 58px, 1.0, -0.035em): the one-line claim for each chapter of the stage.
- **Never Line** (740, clamp 40px to 96px, 0.98, -0.045em): each refusal on the amber field. The closing line on the apron uses the same face at 7vw.
- **Lede and Body** (400, 18px to 21px, 1.55, -0.01em): body capped near 40em; captions use 16px to 19px in Stage Dim.
- **Label** (600, 12px to 14px): the chapter rail, the beta bar, chips and the footer row.
- **Manager Title** (serif 700, 54px, 1.05) and **Manager Score** (serif 700, 150px, tabular figures): drawn on a 1280 by 800 canvas, then scaled with the window.
- **Mono** (15px, 1.75 to 1.9): the file tree, terminal and code chips; 11.5px to 14px in the manager and on phones.

### Named Rules
**The Keynote Scale Rule.** Headlines are fluid with the viewport (vw clamps) and negatively tracked between -0.035em and -0.045em; body is never tracked tighter than -0.01em.
**The Serif Stays Inside Rule.** Source Serif 4 belongs to the manager window. The page around it never sets serif.

## Layout

A single centred column of 1180px with a fluid gutter (clamp 20px to 72px) and one section rhythm (clamp 96px to 200px) above each major section. The first section is not a hero plus content but a pinned stage: a 1100svh scroll track with a 100svh sticky pin that holds the hero copy, the chapter captions, the device window, the chapter rail and the closing apron. Below it, sections run as single idea blocks: a two-column files grid (tree and terminal), two two-column definition maps ("Open it up" and "Your page", the second with a facts list under it), two film frames at 16:9, and numbered start steps in a three-part grid.

The manager window is drawn at a logical 1280 by 800 (640 by 960 on screens under 760px, with its own stacked narrow layout) and scaled by measurement to fit the room left under the tallest caption and above the rail. The guide is a 220px sticky table of contents beside a reading column, a light surface under an ink head.

Breakpoints actually used: 1100px (guide flow lanes to two columns, the four commands to two), 980px (nav links tighten), 900px (nav links hide, two-column grids collapse, never rows stack), 899px (guide stacks), 860px (the clip's form moves under its text), 560px (the four commands stack), 760px (stage goes narrow, rail and captions tighten, window URL and note hide). Spacing inside the manager is plain pixel steps: 8, 12, 14, 18, 22, 26, 30, 34, 56.

## Elevation & Depth

Depth is by stacked layers and a single tilt. There is no backdrop blur and no text shadow. Inside the manager, each chapter's panel is a full-bleed layer that slides up over the previous one (translate only, z-index by chapter), so a screen change reads as a page laid on top. The window itself rises from the lower edge with a 26 degree tilt (18 on phones) that flattens to zero under 1600px perspective, then steps back at the close.

Shadows are few and soft. The window carries one ambient lift; the follow-up mail card carries a lighter one. Gate buttons and Submit grow a flat ring instead of a shadow, and the ring size is driven by scroll. Digits in the score arrive on a reel: a stacked column of numerals that moves by whole rows, so a changing value is a change of depth.

**Shadow Vocabulary:**
- **Window lift** (`0 0 0 1px rgba(255,255,255,0.09), 0 40px 120px -30px rgba(0,0,0,0.9), 0 18px 40px -20px rgba(0,0,0,0.7)`): the manager window on the stage.
- **Mail lift** (`0 24px 50px -28px rgba(0,0,0,0.35)`): the follow-up card inside the window.
- **Gate ring** (`0 0 0 calc(var(--ring) * 4px)` in 55 percent amber; 6px at 60 percent on Submit): the lit gate.
- **Stage light** (radial-gradient, 7 percent stage-white to transparent at 72 percent, 120vw by 90vh): the one light behind the window.

### Named Rules
**The Stack, Not Blur Rule.** A layer is separated from its neighbour by position, tilt or a hairline, not by backdrop blur or a frosted fill.
**The Ring Is the Gate Rule.** A gate announces itself with an amber ring that grows with scroll. No pulse, no glow animation.

## Shapes

Rounded, soft, never sharp. Pills (999px) for actions, tags, chips and the chapter rail; 28px for large dark cards (tree, film frames, step cards); 20px for the terminal; 16px for the window; 14px for manager cards and tables; 8px for manager buttons and form fields; 6px for list-row hits and focus rings. Borders are 1px hairlines: 10 percent stage-white on ink, Paper Line on paper. Rows are separated by a hairline on top, not by boxes. The window's screen is clipped to the window's rounding.

## Components

### Buttons
**The pill.** Stage White on ink, Ink type, 650 weight, 48px high with 26px side padding (34px high, 16px padding in the nav). Hover lifts 1px to pure white, press settles to 98 percent scale; 250ms with the page's ease-out. Secondary action is a text link with a 1px underline that appears on hover (Stage White, 550). Focus is a 3px amber outline at 3px offset.

### Chapter rail
A pill-shaped capsule centred at the foot of the stage: five labels in Stage Dim, past chapters in Stage White, the current chapter as a filled white pill. It fades in when the window settles and out at the close.

### Manager window
The one lit object. A 38px dark title bar with three grey dots and a muted URL pill over a paper screen with a 22px dot grid. Inside: a 64px nav with a serif wordmark and the current tab underlined in Manager Blue; white cards on 14px rounding with Paper Line borders; chips in Paper Chip; buttons 38px high on 8px rounding.

### Gates
A gate is a normal manager button until its chapter reaches it, then it takes Amber Wash fill, Amber Wash Ink type, an amber border and a ring that grows to 4px (Submit: 6px) as scroll advances. An amber pill tag ("you press it") sits beside it, placed right, else left, else below by measurement. The agent never presses; the camera pushes in on Submit and stops.

### Score reels (signature)
The score is a two-digit serif number at 150px made of two stacked columns of numerals in an overflow-hidden window. The ones column is 85 rows (eight full turns plus four) and the tens column 9 rows; scroll moves each column by whole em rows, easing from 0 to 84. Tabular figures keep the width fixed.

### Cards and lists
Dark pages use graphite cards (28px, 1px hairline, 24px to 30px padding) with ink code chips inside; the manager uses white cards with Paper Line rules. Candidate and job rows are a four-column grid (220px, flexible, score, actions) with a 16px by 26px padding.

### The never-field (signature)
One flat amber section with Amber Ink type. Each refusal is a Never Line beside a plain explanation, on a two-column grid with a hairline above. Rows rest at 22 percent opacity and rise to full ink as they cross 55 percent of the viewport height. The amber field rises as the closing apron of the stage and continues unbroken into this section.

### Terminal and tree
The terminal is Ink Raised at 20px rounding with a 40px bar of three grey dots, an amber prompt marker, green ok marks and a dim sans reply line. The file tree is graphite at 28px with mono at 15px, comments in a dimmer grey that drop out on phones.

### Slash-command clip
A terminal drawn in code that plays four commands (`pages/index.html#commands`, `src/clip.js`, `src/clip.css`) in about 37 seconds, once, and rests on the last. The markup is the still version: every line, in order, for reduced motion and for no script. Drawing is a pure function of time, so pause, replay and resize only choose a moment. Each command starts at the top of a fixed-height frame, so the page never moves. `/jf-apply` opens a second window in graphite, never paper: beside the log on wide screens, over the foot of the terminal on phones. Amber is the person: the prompt mark and caret, the ring on Submit, its tag, and a pointer that exists only for that press. System mono is what a command reports, shortened; Mona Sans is a plain description of what it does. After the press the ring stays lit and the tag reads "You sent it". The four copy buttons sit below on hairlines that fill while their command plays. `tests/test_pages_clip.py` compares the text with the skills and with real `jf` output: change them together.

### Footer wordmark (signature)
"Steadyhand" set in Ghost Ink at weight 760 and -0.055em, sized by measurement so it spans the container exactly, under a hairline and a row of small links.

### Guide
A reading surface in Paper with Paper Ink type. Links are Manager Blue at 600 weight with offset underlines; tables are hairline rows with small uppercase column heads; code blocks are Ink panels at 14px rounding. The four-lane publishing figure is a dark panel with a 1px grid of lanes.

## Do's and Don'ts

### Do:
- **Do** keep amber (#ffb547) to gates, refusals, focus and selection; set type on it in Amber Ink (#1d1406).
- **Do** use Stage White (#f5f4ef) on Ink (#05070a) for page type and Stage Dim (#a2a5ad) for secondary type.
- **Do** write scroll-driven motion as progress windows in the shared loop (range, smoothstep, ease-out cubic) and set styles directly; keep CSS transitions to hover, focus and reveals (200ms to 300ms hover, 800ms reveal with 70ms per step of delay).
- **Do** use the 999px pill for actions and tags and the 28px radius for large dark cards.
- **Do** ensure every moving element has a resting state that reads without script: reveals are hidden only once the script has run, and reduced motion shows them at once.
- **Do** keep manager content fictional and consistent: Jordan Example, Acme AI at 84, Brightline at 78, Northwind at 66.
- **Do** keep manager proof in paper, serif and blue; keep stage chrome in ink, sans and white.

### Don't:
- **Don't** use amber for decoration, a second accent or a hover state.
- **Don't** add backdrop blur, frosted panels, gradient text, glows or a purple tint; the one allowed light is the 7 percent radial behind the window.
- **Don't** set serif or paper fields outside the manager window and the guide.
- **Don't** use CSS transitions on anything driven by scroll, or let a scroll effect be the only way to read content.
- **Don't** reach for an icon font, glyph icons or illustration; the page is type, hairlines and the window.
- **Don't** pulse or loop a gate; it lights once, with the scroll, and stays lit.
- **Don't** center body copy in long blocks; centre only the hero, captions and the closing line.
