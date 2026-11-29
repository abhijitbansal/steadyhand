---
name: Steadyhand public showcase
description: A deep blue-grey hammered pegboard hung with steel, brass, wood and rubber tools, labelled in ochre tape. A tool wall, not a pitch.
colors:
  enamel: "#1c3a57"
  enamel-deep: "#0b1826"
  paint: "#e6e8e2"
  zinc: "#c9ccc6"
  ink: "#12151a"
  oxblood: "#7f2a1c"
  tape-ochre: "#c99a2e"
typography:
  display:
    fontFamily: "'Big Shoulders Display', Impact, sans-serif"
    fontSize: "clamp(62px, min(7vw, 12vh), 108px)"
    fontWeight: 900
    lineHeight: 0.88
    letterSpacing: "normal"
  headline:
    fontFamily: "'Big Shoulders Display', Impact, sans-serif"
    fontSize: "clamp(44px, 5.6vw, 92px)"
    fontWeight: 900
    lineHeight: 0.92
    letterSpacing: "normal"
  title:
    fontFamily: "'Big Shoulders Display', Impact, sans-serif"
    fontSize: "34px"
    fontWeight: 900
    lineHeight: 1
    letterSpacing: "normal"
  body:
    fontFamily: "'Atkinson Hyperlegible', system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "normal"
  label:
    fontFamily: "'Big Shoulders Display', Impact, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0.06em"
  code:
    fontFamily: "ui-monospace, Menlo, monospace"
    fontSize: "0.88em"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "normal"
rounded:
  none: "0px"
spacing:
  peg: "40px"
  gutter: "clamp(20px, 3.8vw, 60px)"
  section: "clamp(72px, 8vw, 120px)"
  row: "18px"
  tape-gap: "8px"
components:
  tape-label:
    backgroundColor: "{colors.tape-ochre}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "9px 12px 8px"
  tape-label-pressed:
    backgroundColor: "{colors.oxblood}"
    textColor: "#ffffff"
  tool-card:
    backgroundColor: "{colors.paint}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "18px 20px"
  range-thumb:
    backgroundColor: "{colors.oxblood}"
    rounded: "{rounded.none}"
    width: "26px"
    height: "36px"
  section-bench:
    backgroundColor: "{colors.enamel-deep}"
    textColor: "{colors.paint}"
  section-status:
    backgroundColor: "{colors.oxblood}"
    textColor: "#ffffff"
---

# Design System: Steadyhand public showcase

Scope: the public showcase in `pages/` only. The hosted case-study site (`site/`), the local manager (`local/`) and the extension (`extension/`) have their own tokens and do not follow this system.

## Overview

**Creative North Star: "The Shadow Board"**

A workshop wall. A deep blue-grey hammered pegboard holds nine tools; each tool has a white painted outline, so a tool taken down leaves its shape behind. The page is that wall: the first screen is the board, and every lower section is another strip of the same board, with a peg-hole band along its top edge. Content is stated plainly, labelled in condensed industrial capitals, and handled rather than pitched. There is no score hero, no user count, no sign-up.

Density is moderate and physical. Surfaces are flat colour panels, square-cornered, with one hard offset shadow on the tool card. Colour is a committed blue-grey enamel broken by three other section grounds: deep blue, tape ochre, oxblood. Motion is small and mechanical: a tool lifts, a label nudges.

**Key Characteristics:**
- Pegboard grid is the structural motif: 40px pitch, dark peg holes on enamel.
- One data source (`src/tools.js`) draws the 3D objects, the painted outlines, the flat fallback and the section marks. Shapes never diverge between them.
- Uppercase condensed display for everything that is a label or heading; a hyperlegible humanist sans for reading.
- Square corners everywhere in the UI. Rounded forms exist only inside tool silhouettes.
- Rules are solid blocks in ink or translucent paint, never decorative gradients.

## Colors

A committed palette of one blue-grey enamel, three further section grounds, and a near-white paint for outlines and panels.

### Primary
- **Hammered Enamel** (`{colors.enamel}`): the board, hero ground, painted-surface base, and the favicon ground. Peg holes are drawn in Enamel Deep.
- **Tape Ochre** (`{colors.tape-ochre}`): tape labels, the focus ring, the selected-tool outline, and the whole "How much" section ground.

### Secondary
- **Oxblood** (`{colors.oxblood}`): pressed tape, slider thumb, the "Where it stands" section ground.

### Neutral
- **Enamel Deep** (`{colors.enamel-deep}`): peg holes, the card's offset shadow, the "Open it up" ground, video letterbox.
- **Outline Paint** (`{colors.paint}`): text on blue, painted tool outlines, the tool card ground.
- **Galvanised Zinc** (`{colors.zinc}`): page ground behind everything that is not a section.
- **Shop Ink** (`{colors.ink}`): all text on light grounds, tape text, rules on ochre and paper.

### Named Rules
**The Four Grounds Rule.** Each content section takes one ground: enamel (hero), deep enamel, tape ochre, or oxblood. Text is Paint on blue and Ink on ochre; white on oxblood. Do not tint a ground to a fifth colour.
**The Tape Is Interactive Rule.** Ochre with ink caps means "press this" (tool selectors, the home label). Ochre as a section ground or focus ring is allowed; ochre as plain emphasis text is not.

## Typography

**Display Font:** Big Shoulders Display (Impact, sans-serif fallback), weights 700 and 900
**Body Font:** Atkinson Hyperlegible (system-ui fallback), weights 400 and 700
**Label/Mono Font:** the display face for labels; the system monospace stack for file paths and commands

**Character:** A stamped industrial condensed face against a deliberately legible reading face. The display carries the signage; Atkinson carries every sentence a visitor must read and act on.

### Hierarchy
- **Display** (900, clamp(62px, min(7vw, 12vh), 108px), 0.88): the hero headline only; uppercase. 62px fixed on narrow screens.
- **Headline** (900, clamp(44px, 5.6vw, 92px), 0.92): section titles; uppercase.
- **Title** (900, 34px, 1): the tool name in the card; uppercase. Stop labels use 44px and rule names clamp(26px, 2.6vw, 38px), same face and case.
- **Body** (400, 18px, 1.5): running text. Intros 20px, max-width 36em; notes 15px, 50em; card text 15 to 16px.
- **Label** (700, 15px to 19px, letter-spacing .04em to .08em, uppercase): tape, nav links, card terms, slider ticks, table headers.
- **Code** (mono, .88em): paths and commands, wrapped with `overflow-wrap:anywhere` on small screens.

### Named Rules
**The Stamped Caps Rule.** Anything set in the display face is uppercase. Sentences, descriptions and notes are never display.
**The Plain Sentence Rule.** Body copy states what a part does and what it needs, in sentence case, without superlatives.

## Layout

A full-viewport hero (`min-height:100svh`), then stacked full-width sections. Horizontal gutter is `clamp(20px, 3.8vw, 60px)`; vertical section padding `clamp(72px, 8vw, 120px)`. The hero is a left column (about 37vw, max 620px) of headline, lede and tool card over a board that extends right; tape selectors run along the base. The board is drawn in a 1600 by 900 space and fitted by contain, so no tool crops on any aspect.

Below 900px the 3D canvas is removed. The flat SVG board (cropped to the tool region) takes its place, between headline and selectors, at 58vw height. Grids collapse to one column and the table becomes stacked rows. Under 820px height on wide screens the lede is hidden to keep the card in the first viewport.

Section content is capped to about 1100px and, on wide screens, narrowed by 28vw to leave room for the painted section mark at the right (hidden below 1180px). The "How much" grid is 5fr to 7fr. Rhythm is generous between sections and tight inside lists (14 to 18px row padding).

## Elevation & Depth

Flat by default, with the board as the one physical scene. In the DOM there are no blurred shadows. Depth is carried by the 3D board (a real directional light with soft cast shadows; a selected tool lifts toward the viewer), one hard offset shadow under the tool card (`box-shadow: 6px 6px 0` in Enamel Deep), and a 1px darker underline shadow under tape (`0 1px 0 #0005`).

### Named Rules
**The Cast Shadow Rule.** Shadows are either the 3D scene's own light or a hard, zero-blur offset in Enamel Deep. No soft box-shadow glows on interface elements.

## Shapes

Square. Radius is 0 on cards, tape, the slider thumb and tracks. Curves live only inside tool silhouettes (shear bows, lens ring, padlock shackle). Section edges are cut, not rounded; the top of every section carries a 40px peg-hole band. Rules are solid blocks: 2px translucent paint on the table, 3px ink between rule items, an 8px ink slider track.

Lower sections carry a single-tone painted outline (stroke 4, opacity .5) of the matching tool: spanner for "Open it up", padlock for "What it will not do", clipboard for "Where it stands".

## Components

### Tape labels (buttons and nav home)
- **Shape:** square cut, no radius.
- **Default:** Tape Ochre ground, Ink caps, display 700 at 18px, .06em tracking, padding 9px 12px 8px, hairline shadow below.
- **Hover / Active:** rises 2px on hover, presses 1px on active (transform .16s ease-out).
- **Pressed (selected tool):** Oxblood ground, white text.
- **Focus:** 3px Tape Ochre outline, 2px offset.

### Tool card
- Paint ground, Ink text, 18px 20px padding, square, hard 6px offset shadow in Enamel Deep.
- Head row: tool name (Title) left, object noun (label, grey) right. Then one sentence of what it does, then a "Needs / Change it" definition list in 15px with the change path in code.
- Announces changes politely (`aria-live`).
- Every text slot reserves the height of its longest tool (invisible copies in one grid cell), so choosing a tool moves nothing. A shorter tool leaves space inside the card.

### Film credit
- Under each film, a tape label "Made with make-motion" links to the Portable Artifacts page, followed by one 15px sentence.

### Share image
- `public/og-image.jpg`, 1200x630, is a capture of the real hero, not separate artwork: a 1200x630 viewport at 2x, the guard tool selected, then downsampled. Beta bar, lede, card, tape row and nav links hidden; the home label reads "Steadyhand"; headline 96px. Retake it when the board or headline changes.
- The home label says "Steadyhand" here because preview text and image should match; link titles use title case.

### Tool board (signature)
- Nine tools, each a set of parts (brushed steel, aluminium, brass, wood, black rubber, hardboard, paper, a green vial) extruded from the same outline paths; thickness 1 to 26 units.
- Resting: hung on a steel hook, painted white outline beneath. Hover lifts a little; selection lifts toward the camera, tilts and swings aside, leaving the outline. Pointer parallax is small; reduced motion removes parallax and settles instantly.
- Fallback: the same outlines as filled Paint shapes on a CSS peg grid; the selected tool becomes a 5px Tape Ochre outline with no fill.

### Range slider ("How much")
- Ink 8px track, Oxblood square thumb (26 by 36, 3px ink border), ticks in label type below. The mini board beside it fills tools solid Paint as they join (fill and opacity .22s ease-out) and leaves the rest as outlines.

### Table ("Open it up")
- Left-aligned, 2px translucent-paint row rules, uppercase label header, 52% first column; below 900px each row stacks and the header hides.

### Rule list ("What it will not do")
- Ordered list without markers. Each row: a display heading naming the refusal on the left, one plain sentence on the right, 3px ink rule above, 18px row padding.

## Do's and Don'ts

### Do:
- **Do** draw every new object from the same outline source as the tools, so outline, 3D form and fallback agree.
- **Do** keep each section on one of the four grounds and set text to match it.
- **Do** keep the focus ring 3px with a 2px offset; on ochre grounds confirm it still reads.
- **Do** keep a peg-hole band along the top of any new section.
- **Do** keep body at 18px or above (small notes 15px) and intro measure near 36em.
- **Do** honour `prefers-reduced-motion` for smooth scroll and board parallax.

### Don't:
- **Don't** add a score hero, user counts, testimonials, pricing or a sign-up button; the stance is show, not sell.
- **Don't** use rounded corners on interface boxes, buttons or thumbs.
- **Don't** put soft blurred shadows or gradients on interface elements; hard offset or the 3D light only.
- **Don't** set sentences in the display face, or display text in lowercase.
- **Don't** import tokens from `site/`, `local/` or `extension/`, or describe this system as shared with them.
- **Don't** put any real name, employer or personal detail in copy or film; the example workspace is fictional.
