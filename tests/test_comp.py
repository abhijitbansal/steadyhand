import pytest

from jobfinder.comp import comp_flag, parse_base_range


@pytest.mark.parametrize(
    "text,expected",
    [
        ("$250,000 - $320,000", (250000, 320000)),
        ("$250K – $320K • Offers Equity", (250000, 320000)),
        ("The base salary range is $210,000—$260,000 USD", (210000, 260000)),
        ("$287k", (287000, 287000)),
        ("$250-300K", (250000, 300000)),
        ("$1.2M - $1.5M", (1200000, 1500000)),
        ("$250,000 - $320,000 + equity + 401k match", (250000, 320000)),
        ("$120/hr", (None, None)),
        ("250k-300k USD", (None, None)),
        ("Competitive", (None, None)),
        (None, (None, None)),
    ],
)
def test_parse_base_range(text, expected):
    assert parse_base_range(text) == expected


@pytest.mark.parametrize(
    "lo,hi,flag",
    [
        (None, None, "unknown"),
        # the fictional test floors (tests/conftest.py TEST_FLOORS): pass at 180000, review at 160000
        (190000, 240000, "pass"),
        (150000, 180000, "pass"),
        (150000, 170000, "review"),
        (150000, 160000, "review"),
        (120000, 159999, "below-floor"),
    ],
)
def test_comp_flag_uses_top_of_range(lo, hi, flag):
    assert comp_flag(lo, hi) == flag


@pytest.mark.parametrize(
    "text,expected",
    [
        ("$210,000.00 - $260,000.00", (210000, 260000)),
        ("$210,000.00\u2014$260,000.00 USD", (210000, 260000)),
        ("$50k equity grant; base $230k", (230000, 230000)),
        ("$100k-$150k equity, base $260k", (260000, 260000)),
        ("Total compensation $350,000-$450,000; base $220,000-$240,000", (220000, 240000)),
        ("OTE $300,000 ($210,000 base)", (210000, 210000)),
        ("$30,000 stipend", (None, None)),
        ("US$210,000 - US$260,000", (210000, 260000)),
        ("$210,000 USD - $260,000 USD", (210000, 260000)),
        ("between $200,000 and $260,000", (200000, 260000)),
        ("CA$250,000 - CA$300,000", (None, None)),
        ("\u00a3250,000 - \u00a3300,000", (None, None)),
        ("$200,000 - $260K", (200000, 260000)),
    ],
)
def test_parse_base_range_review_fixes(text, expected):
    assert parse_base_range(text) == expected


@pytest.mark.parametrize(
    "text,expected",
    [
        ("Salary: $250k-$300k (OTE $400k)", (250000, 300000)),
        ("$250,000 - $320,000 plus equity", (250000, 320000)),
        ("$250,000 - $320,000 plus bonus and equity", (250000, 320000)),
        ("$250,000 - $320,000 with equity", (250000, 320000)),
        ("$250K \u2013 $320K \u2022 Equity", (250000, 320000)),
        ("$250,000 - $320,000 (equity)", (250000, 320000)),
        ("Annual base salary range (equity and bonus eligible): $220,000 - $280,000", (220000, 280000)),
        ("Base salary + equity: $250,000-$300,000", (250000, 300000)),
        ("Salary (excluding bonus): $250,000-$300,000", (250000, 300000)),
        ("$220,000 and $40,000 sign-on bonus", (220000, 220000)),
        ("a base of $250,000 and $30,000 annual bonus", (250000, 250000)),
        ("$250,000 and $50,000 in equity", (250000, 250000)),
        ("$30k relocation and $250k base", (250000, 250000)),
        ("$180K \u2013 $220K (Level 5) \u00b7 $230K \u2013 $290K (Level 6)", (230000, 290000)),
        ("Colorado: $200,000-$240,000; New York: $230,000-$280,000", (230000, 280000)),
        ("$400k\u2013$500k TC", (None, None)),
        ("CAD$250,000 - CAD$300,000", (None, None)),
        ("$180,000 - $220,000 CAD", (None, None)),
        ("USD $210,000 - USD $260,000", (210000, 260000)),
        (
            "The base pay range for this role is $240,000\u2014$300,000. This role is also eligible for equity and bonus.",
            (240000, 300000),
        ),
        ("Compensation: $300k-$400k total comp, base $230k-$260k", (230000, 260000)),
    ],
)
def test_parse_base_range_clause_classification(text, expected):
    assert parse_base_range(text) == expected


@pytest.mark.parametrize(
    "text,expected",
    [
        ("$200k base / $300k OTE", (200000, 200000)),
        ("base of $200,000 and a $300,000 equity grant", (200000, 200000)),
        ("The base salary range is $180,000 - $220,000 and total compensation is up to $400,000", (180000, 220000)),
        ("The hiring range is $180,000 - $220,000. Total compensation of up to $400,000", (180000, 220000)),
        ("You will own a $2M budget. Compensation: $200,000 - $240,000", (200000, 240000)),
        (
            "The salary range for this position is $185,000 - $230,000. You are also eligible for a sign-on bonus of up to $50,000 and RSUs.",
            (185000, 230000),
        ),
        ("Total target cash $300k-$350k (base $230k-$260k)", (230000, 260000)),
        ("Hiring range $185K-$215K; up to $260K for exceptional candidates", (185000, 260000)),
    ],
)
def test_parse_base_range_precedence(text, expected):
    assert parse_base_range(text) == expected


@pytest.mark.parametrize(
    "text,expected",
    [
        ("Salary from $200,000 up to $260,000 depending on experience", (200000, 260000)),
        ("Base salary starts at $200,000 and can go up to $260,000", (200000, 260000)),
        ("Starting salary $200k, up to $260k for senior candidates", (200000, 260000)),
        ("Base salary $260K; you will own deals of $50K-$150K ACV", (260000, 260000)),
        ("Base salary: $287,000. Remote (Tier 2) range: $200,000-$220,000", (287000, 287000)),
        (
            "The base salary is $260,000. Total compensation (base + bonus + equity) ranges from $400,000 to $500,000",
            (260000, 260000),
        ),
        ("Total rewards: base salary $260,000-$300,000 plus equity", (260000, 300000)),
        ("Total comp: base $260k-$300k, equity $100k", (260000, 300000)),
        ("$180k–$220k (CAD)", (None, None)),
    ],
)
def test_parse_base_range_up_to_and_base_singles(text, expected):
    assert parse_base_range(text) == expected


@pytest.mark.parametrize(
    "text,expected",
    [
        ("Salary range: $180K – $220K (Level 5) · $230K – $290K (Level 6)", (180000, 290000)),
        (
            "Base pay range: $180,000-$220,000 (Tier 2 locations); $230,000-$280,000 (Tier 1: SF, NYC)",
            (180000, 280000),
        ),
        ("Salary range for Colorado: $200,000 - $240,000; New York: $230,000 - $280,000", (200000, 280000)),
        ("Compensation: $260,000 - $300,000. Annual bonus on top of base salary: $40,000 - $60,000", (260000, 300000)),
        ("Salary: $200k (L5), $260k (L6)", (200000, 260000)),
        ("Starting salary $200k; $260k for senior candidates", (200000, 260000)),
        ("Total compensation including base salary: $400,000-$500,000", (None, None)),
        ("$260,000 USD (EUR 235,000)", (260000, 260000)),
    ],
)
def test_parse_base_range_widens_within_sentence(text, expected):
    assert parse_base_range(text) == expected
