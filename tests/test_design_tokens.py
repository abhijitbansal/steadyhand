"""The side panel, the local manager and /mc share one design token set.

The tokens live in site/app/globals.css (the local manager loads that file) and are copied into
extension/src/panel.css between `static:start/end` (fonts, sizes, the composed shadow) and `tokens:start/end` (the colours)
markers. Every colour is one `light-dark(light, dark)` pair, so a theme is a `color-scheme` and nothing else. The site
wraps the pairs in `@supports (color: light-dark(...))` and carries the light values as plain colours in a `fallback`
block outside it, so a browser without `light-dark()` still gets a readable light page; the panel needs Chrome 123 anyway. This test splits the pairs and compares the light maps and the
dark maps, so a colour changed in one place and not the other fails here. `compare`, `light_dark` and `block` are pure
helpers; the planted-drift tests feed them bad input first, so the guard is shown to fire before it is trusted on the real files.
"""
from __future__ import annotations

import re
from pathlib import Path
from tests import owner_data

pytestmark = owner_data.requires_site

REPO = Path(__file__).resolve().parent.parent
SITE_CSS = REPO / "site" / "app" / "globals.css"
PANEL_CSS = REPO / "extension" / "src" / "panel.css"
LOCAL_CSS = REPO / "local" / "app" / "local.css"

DECLARATION = re.compile(r"(--[a-z0-9-]+)\s*:\s*([^;]+);")
REQUIRED = {"--bg", "--surface", "--fg", "--muted", "--line", "--accent", "--serif", "--sans", "--fs-base", "--hit"}
# The colour tokens: each must be a light-dark pair. The shadow is composed from two pair tokens, so it is not one itself.
COLOUR_TOKENS = {
    "--bg", "--surface", "--surface-2", "--fg", "--muted", "--line", "--line-strong", "--accent", "--accent-fg", "--accent-soft",
    "--tone-none-bg", "--tone-none-fg", "--tone-due-bg", "--tone-due-fg", "--tone-overdue-bg", "--tone-overdue-fg",
    "--shadow-near", "--shadow-far",
}
BARE_COLOUR = re.compile(r"^(#[0-9a-fA-F]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\()")


def block(css: str, name: str) -> dict[str, str]:
    """The custom properties between `/* <name>:start */` and `/* <name>:end */`."""
    match = re.search(rf"/\*\s*{name}:start\s*\*/(.*?)/\*\s*{name}:end\s*\*/", css, re.S)
    assert match, f"no {name} block"
    return {key: " ".join(value.split()) for key, value in DECLARATION.findall(match.group(1))}


def light_dark(value: str) -> tuple[str, str]:
    """The two colours of `light-dark(a, b)`; a bare colour or anything else is refused."""
    text = " ".join(value.split())
    assert text.startswith("light-dark(") and text.endswith(")"), f"not a light-dark pair: {value!r}"
    inner, depth, cut = text[len("light-dark("):-1], 0, None
    for index, char in enumerate(inner):
        depth += char == "("
        depth -= char == ")"
        if char == "," and depth == 0:
            assert cut is None, f"more than two colours: {value!r}"
            cut = index
    assert cut is not None, f"only one colour: {value!r}"
    return inner[:cut].strip(), inner[cut + 1:].strip()


def split(tokens: dict[str, str]) -> tuple[dict[str, str], dict[str, str]]:
    """(light, dark) maps: a pair splits in two, any other value (font, size, the composed shadow) is in both."""
    light: dict[str, str] = {}
    dark: dict[str, str] = {}
    for key, value in tokens.items():
        if value.startswith("light-dark("):
            light[key], dark[key] = light_dark(value)
        else:
            light[key] = dark[key] = value
    return light, dark


def all_tokens(css: str) -> dict[str, str]:
    """Every shared token: the static ones and the colour pairs."""
    return {**block(css, "static"), **block(css, "tokens")}


def compare(first: dict[str, str], second: dict[str, str]) -> list[str]:
    """Human-readable differences between two token blocks; empty when they match."""
    problems = [f"{key} only in the first" for key in sorted(first.keys() - second.keys())]
    problems += [f"{key} only in the second" for key in sorted(second.keys() - first.keys())]
    problems += [f"{key}: {first[key]!r} != {second[key]!r}" for key in sorted(first.keys() & second.keys()) if first[key] != second[key]]
    return problems


def test_compare_reports_a_changed_value_a_missing_token_and_an_extra_one() -> None:
    base = {"--bg": "#fff", "--fg": "#000"}
    assert compare(base, dict(base)) == []
    assert compare(base, {**base, "--bg": "#fefefe"}) == ["--bg: '#fff' != '#fefefe'"]
    assert compare(base, {"--bg": "#fff"}) == ["--fg only in the first"]
    assert compare({"--bg": "#fff"}, base) == ["--fg only in the second"]


def test_block_reads_the_marked_declarations_and_needs_the_markers() -> None:
    css = "a{--x:1}/* tokens:start */ --bg: light-dark(#fff, #000);\n --fg:   #000; /* tokens:end */ b{--y:2}"
    assert block(css, "tokens") == {"--bg": "light-dark(#fff, #000)", "--fg": "#000"}
    try:
        block("--bg: #fff;", "tokens")
    except AssertionError:
        return
    raise AssertionError("a missing marker must fail")


def test_light_dark_splits_a_pair_and_rejects_a_bare_colour() -> None:
    assert light_dark("light-dark(#faf8f3, #151412)") == ("#faf8f3", "#151412")
    assert light_dark("light-dark(rgb(1 2 3 / 0.5), rgb(0 0 0 / 0.4))") == ("rgb(1 2 3 / 0.5)", "rgb(0 0 0 / 0.4)")
    for bad in ("#faf8f3", "light-dark(#fff)", "light-dark(#fff, #000, #111)", "rgb(0 0 0)"):
        try:
            light_dark(bad)
        except AssertionError:
            continue
        raise AssertionError(f"{bad!r} must be refused")
    light, dark = split({"--bg": "light-dark(#fff, #000)", "--hit": "44px"})
    assert (light, dark) == ({"--bg": "#fff", "--hit": "44px"}, {"--bg": "#000", "--hit": "44px"})


def test_every_colour_token_is_a_light_dark_pair() -> None:
    for path in (SITE_CSS, PANEL_CSS):
        css = path.read_text()
        pairs = block(css, "tokens")
        assert set(pairs) == COLOUR_TOKENS, f"{path.name}: {sorted(set(pairs) ^ COLOUR_TOKENS)}"
        for key in sorted(COLOUR_TOKENS):
            light_dark(pairs[key])  # a bare colour fails here
        bare = [key for key, value in all_tokens(css).items() if not value.startswith("light-dark(") and BARE_COLOUR.match(value)]
        assert not bare, f"{path.name}: bare colours {bare}"


def test_the_pairs_sit_inside_a_supports_guard_and_the_fallback_is_their_light_half() -> None:
    css = SITE_CSS.read_text()
    guard = "@supports (color: light-dark(#000, #fff))"
    pairs_at = css.index("/* tokens:start */")
    guard_at = css.rindex(guard, 0, pairs_at)
    assert css.count("{", guard_at, pairs_at) - css.count("}", guard_at, pairs_at) == 2, "tokens:start must sit inside the @supports and its :root rule"
    fallback = block(css, "fallback")
    assert css.index("/* fallback:end */") < guard_at, "the fallback must sit outside (before) the guard"
    assert set(fallback) == COLOUR_TOKENS
    light, _ = split(block(css, "tokens"))
    assert compare({k: light[k] for k in COLOUR_TOKENS}, fallback) == []
    for key, value in fallback.items():
        assert BARE_COLOUR.match(value) and not value.startswith("light-dark("), f"{key} fallback must be a plain colour"


def test_the_base_tokens_have_the_same_fallback_shape() -> None:
    css = SITE_CSS.read_text()
    guard = "@supports (color: light-dark(#000, #fff))"
    assert css.count(guard) == 2, "one guard for the base tokens, one for the main.mc tokens"
    base = re.search(r"(?m)^:root\s*{([^}]*)}", css)
    guarded = re.search(r"@supports \(color: light-dark\(#000, #fff\)\)\s*{\s*:root\s*{([^}]*)}", css)
    assert base and guarded
    plain = {k: " ".join(v.split()) for k, v in DECLARATION.findall(base.group(1))}
    pairs = {k: " ".join(v.split()) for k, v in DECLARATION.findall(guarded.group(1))}
    assert plain and set(plain) == set(pairs)
    assert compare(plain, split(pairs)[0]) == []


def test_the_main_mc_token_block_never_sets_color_scheme() -> None:
    """:root:has(main.mc) out-ranks :root[data-theme=...]; a color-scheme there would make the switch do nothing."""
    css = SITE_CSS.read_text()
    blocks = re.findall(r":root:has\(main\.mc\)\s*{([^}]*)}", css)
    assert len(blocks) >= 2, "the fallback and the guarded pair blocks"
    for body in blocks:
        assert "color-scheme" not in body, body[:80]
    assert "color-scheme" in "\n".join(re.findall(r"(?m)^:root\s*{([^}]*)}", css))


def reduced_motion_selectors(css: str) -> str:
    """The text of every `@media (prefers-reduced-motion: reduce)` block (one level of nesting)."""
    return "\n".join(m.group(1) for m in re.finditer(r"@media \(prefers-reduced-motion: reduce\)\s*{((?:[^{}]|{[^{}]*})*)}", css))


def test_reduced_motion_names_the_switch_with_the_selectors_that_set_its_transition() -> None:
    """A bare `.theme-switch` loses to `.mc button.theme-switch` on specificity, so the reduced-motion rule must repeat both."""
    bad = ".theme-switch { transition: none; }"
    assert "button.theme-switch" not in reduced_motion_selectors(f"@media (prefers-reduced-motion: reduce) {{ {bad} }}")
    css = SITE_CSS.read_text()
    rule = reduced_motion_selectors(css)
    assert "button.theme-switch" in rule and ".mc button.theme-switch" in rule
    assert "::view-transition-new(*)" in rule


def test_the_planted_color_scheme_in_the_mc_block_is_seen() -> None:
    css = ":root:has(main.mc) { color-scheme: light dark; --bg: #fff; }"
    assert "color-scheme" in re.findall(r":root:has\(main\.mc\)\s*{([^}]*)}", css)[0]


def test_data_theme_selectors_set_color_scheme() -> None:
    css = SITE_CSS.read_text()
    for choice in ("light", "dark"):
        rule = re.findall(rf":root\[data-theme=\"{choice}\"\]\s*{{([^}}]*)}}", css)
        assert len(rule) == 1, f"expected one :root[data-theme=\"{choice}\"] rule, found {len(rule)}"
        assert re.fullmatch(rf"\s*color-scheme:\s*{choice};?\s*", rule[0]), rule[0]
    base = re.search(r"(?m)^:root\s*{([^}]*)}", css)
    assert base and re.search(r"color-scheme:\s*light dark;", base.group(1)), "the base :root rule must set color-scheme: light dark"
    assert "@media (prefers-color-scheme" not in css, "the dark values are light-dark() pairs; no @media duplicate"
    assert "@media (prefers-color-scheme" not in PANEL_CSS.read_text()


def test_the_panel_and_the_site_share_every_token_light_and_dark() -> None:
    site_light, site_dark = split(all_tokens(SITE_CSS.read_text()))
    panel_light, panel_dark = split(all_tokens(PANEL_CSS.read_text()))
    assert compare(site_light, panel_light) == []
    assert compare(site_dark, panel_dark) == []


def test_the_token_set_covers_what_the_screens_need() -> None:
    light, dark = split(all_tokens(SITE_CSS.read_text()))
    assert REQUIRED <= light.keys()
    assert light["--hit"] == "44px"
    assert "Charter" in light["--serif"] and "Georgia" in light["--serif"]
    assert {"--bg", "--surface", "--fg", "--muted", "--line", "--accent"} <= dark.keys()


def test_the_local_manager_defines_no_tokens_of_its_own() -> None:
    """It loads site/app/globals.css; a second definition would drift."""
    own = {key for key, _ in DECLARATION.findall(LOCAL_CSS.read_text())}
    assert not own & set(all_tokens(SITE_CSS.read_text())), sorted(own & set(all_tokens(SITE_CSS.read_text())))


def test_no_web_fonts_are_fetched() -> None:
    for path in (SITE_CSS, PANEL_CSS, LOCAL_CSS):
        text = path.read_text()
        assert "@import" not in text and "fonts.googleapis" not in text and "@font-face" not in text, path.name
