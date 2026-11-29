"""The comp scan for outbound drafts (`localdata.comp_literal_matcher`): spellings it must catch, text it must leave alone.

The synthetic workspace is the fictional example (`jf init`), whose `comp: true` bank value is 100000. A value is only ever
fed in as test input here; the assertions are booleans.
"""
import pytest

from jobfinder import init_workspace, localdata

ZWSP, SHY, LRM, ZWNJ, WORD_JOINER, BOM = "​", "­", "‎", "‌", "⁠", "﻿"

CAUGHT = {
    "plain": "100000", "comma": "100,000", "k": "100k", "dollar K": "$100K", "dot grouping": "100.000", "spaced k": "100 k",
    "million letter": "0.1M", "space group": "100 000", "full width": "１０００００", "decimals": "100,000.00", "float": "100000.0",
    "indian grouping": "1,00,000",
    # added in this round
    "zero width space": f"100{ZWSP}000", "zero width space in comma form": f"100,{ZWSP}000", "soft hyphen": f"100{SHY}000",
    "left-to-right mark": f"100{LRM}000", "zero width non-joiner": f"1{ZWNJ}00000", "word joiner": f"10{WORD_JOINER}0000",
    "byte order mark": f"100{BOM}000", "many format characters": f"1{ZWSP}0{SHY}0{LRM},{WORD_JOINER}000",
    "combining grapheme joiner": "10͏0000", "variation selector": "100️000",
    "apostrophe grouping": "100'000", "underscore grouping": "100_000", "typographic apostrophe grouping": "100’000",
    "scientific": "1e5", "scientific capital": "1E5", "scientific plus": "1e+5", "scientific mantissa": "1.0e5",
    "scientific tens": "10e4", "scientific hundreds": "100e3", "scientific decimal": "0.1e6",
    "tenth of a million": "0.1 million", "tenth of a million, upper": "0.1 Million", "tenth of a million, mm": "0.1mm",
    "hundred thousand digits": "100 thousand", "hundred thousand, upper": "100 Thousand", "hundred grand": "100 grand",
    "k usd": "100 kUSD", "k usd lower": "100kusd", "arabic-indic digits": "١٠٠٠٠٠",
    "extended arabic-indic digits": "۱۰۰۰۰۰",
    "letter o for zero": "1OO,OOO", "lower o for zero": "1oo000", "letter o plain": "1OOOOO",
    "mixed digits and arabic-indic": "1٠٠٠٠٠",
    "leading zero": "0100000", "two leading zeros": "00100000", "leading zero grouped": "0100,000",
    "leading zero full width": "０１０００００",
}

LEFT_ALONE = {
    "other number": "120000", "longer number": "1000000", "other thousand": "101 thousand", "other k": "1000k",
    "other million": "0.2 million", "year": "2020", "version": "version 1.0.0", "word with o": "the role of one hundred people",
    "phone": "+1 555 010 0100", "tenth of a thousand": "0.1 thousand", "scientific other": "1e6", "ten": "10 000",
    "leading zero other number": "0120000", "leading zero longer number": "01000000",
}


@pytest.fixture(scope="module")
def has_comp(tmp_path_factory):
    root = tmp_path_factory.mktemp("comp") / "ws"
    init_workspace.scaffold(root)
    return localdata.comp_literal_matcher(root)


@pytest.mark.parametrize("label", sorted(CAUGHT))
def test_spelling_is_caught(has_comp, label):
    spelled = CAUGHT[label]
    assert has_comp(f"My target is {spelled}."), label
    assert has_comp(f"- target {spelled}"), label
    assert has_comp(spelled), label


@pytest.mark.parametrize("label", sorted(LEFT_ALONE))
def test_unrelated_text_is_left_alone(has_comp, label):
    assert not has_comp(f"Around {LEFT_ALONE[label]} here."), label


def test_ordinary_resume_text_is_left_alone(has_comp):
    assert not has_comp("Led a team of 27 across 3 sites; shipped 12 releases in 2024 and cut cost by 40%. Oct 2020 to Dec 2023.")
