import pytest

from jobfinder.filters import FilterRules, has_non_us, is_target, is_target_title, is_us_or_remote

ENG_US = FilterRules("engineering-leadership", "us")


@pytest.mark.parametrize(
    "title,expected",
    [
        ("Head of Engineering, Agent Platform", True),
        ("VP Engineering", True),
        ("Senior Director, AI Platform", True),
        ("Director of Software Engineering", True),
        ("CTO", True),
        ("Account Director, Enterprise", False),
        ("Director, Product Marketing", False),
        ("Senior Software Engineer", False),
        ("Head of People", False),
        ("Engineering Manager, Infrastructure", False),
    ],
)
def test_is_target_title(title, expected):
    assert is_target_title(title) is expected


@pytest.mark.parametrize(
    "location,expected",
    [
        ("Remote-Friendly (Travel-Required) | United States", True),
        ("Columbus, OH", True),
        ("San Francisco, CA", True),
        ("London, UK", False),
        ("Dublin, IE; Remote", False),
        ("", True),
        ("London, UK; New York, NY", True),
    ],
)
def test_is_us_or_remote(location, expected):
    assert is_us_or_remote(location) is expected


def test_is_target_combines_both():
    assert is_target("VP Engineering", "Remote - US", ENG_US)
    assert not is_target("VP Engineering", "London, UK", ENG_US)


@pytest.mark.parametrize(
    "title",
    [
        "Director of Engineering, Creative Tools", "Director of Engineering, Payments & Financial Infrastructure",
        "VP Engineering, Finance Platform", "Head of Engineering, Marketing Technology",
        "Director of Engineering, Sales Platform", "Head of GTM Engineering",
        "VP of Eng", "Head, Engineering", "Head, AI Platform", "Vice-President, Engineering", "AVP, Engineering",
        "Dir. of Engineering", "Vice President, R&D", "Director of SRE", "Director, DevOps", "CIO",
        "Chief Information Officer", "Chief Architect", "Chief Technology Officer",
    ],
)
def test_title_inclusive_true(title):
    assert is_target_title(title) is True


@pytest.mark.parametrize(
    "title",
    [
        "Director, Sales Engineering", "Head of Solutions Engineering", "Director, SOX Infrastructure",
        "Director, Compute & Infrastructure FP&A", "Head of Technical Training", "Chief of Staff, Engineering",
        "Director, Technical Program Management", "Director, Product Management - AI Platform",
        "Director, UX Research", "Head of Developer Relations", "Director, Technical Support",
    ],
)
def test_title_excluded_false(title):
    assert is_target_title(title) is False


@pytest.mark.parametrize(
    "location",
    ["Berlin, DE", "Tel Aviv, IL", "Bangalore, IN", "Medellin, CO", "Toronto, CA", "Z\u00fcrich, CH", "Milan, Italy", "Australia - Remote"],
)
def test_location_non_us_false(location):
    assert is_us_or_remote(location) is False


@pytest.mark.parametrize(
    "location",
    ["Remote - U.S.; London, UK", "NYC or London", "Santa Fe, New Mexico", "Remote - Americas; Toronto", "Columbus, OH", "San Francisco"],
)
def test_location_strong_us_true(location):
    assert is_us_or_remote(location) is True


def test_has_non_us():
    assert has_non_us("Remote, Poland") and has_non_us("S\u00e3o Paulo")
    assert not has_non_us("Santa Fe, New Mexico") and not has_non_us("Austin, TX")


@pytest.mark.parametrize(
    "title",
    [
        "Director, ML Training Infrastructure", "Head of Pre-training", "Director of Engineering, Model Training",
        "Head of Training Infrastructure", "Director, Inference & Training Platform",
        "Director of Engineering, Support Platform", "Director of Engineering, Compliance Platform",
        "Head of Engineering, Audit & Risk Systems", "Director, Developer Support Engineering",
        "Director, Product Engineering",
    ],
)
def test_title_round2_true(title):
    assert is_target_title(title) is True


@pytest.mark.parametrize(
    "title",
    [
        "Director, AI Policy", "Head of AI Sales", "Account Director, AI", "Head of AI Marketing",
        "Director, AI Partnerships", "Head of Recruiting, AI", "Head of AI Communications",
        "Director, Infrastructure Finance", "Head of Data Centers", "Director of Product, AI Platform",
        "Product Director, Developer Platform", "Director, Product - AI", "Head of Technical Training",
        "Director, SOX Infrastructure",
    ],
)
def test_title_round2_false(title):
    assert is_target_title(title) is False


@pytest.mark.parametrize(
    "location",
    ["Dayton, OH; Toronto, ON", "Akron, OH or Toronto", "Toledo, OH / Windsor, Ontario", "Vancouver, WA",
     "Paris, TX", "Remote (can be based anywhere)", "Remote - US or Canada"],
)
def test_location_round2_true(location):
    assert is_us_or_remote(location) is True


def test_remote_can_only_as_country_code():
    assert has_non_us("Toronto, CAN") and not has_non_us("Remote (can be based anywhere)")


@pytest.mark.parametrize(
    "title",
    [
        "Director of Product Engineering", "Director, Product & Engineering", "Director of Product and Engineering",
        "Product Director, Engineering", "Director, Infrastructure Operations", "Director, AI Operations",
        "Director, Platform Operations", "Director, Cloud Operations", "Head of Inference", "Director, Model Training",
    ],
)
def test_title_round3_true(title):
    assert is_target_title(title) is True


@pytest.mark.parametrize(
    "title",
    [
        "Director of Product, AI Platform", "Product Director, Developer Platform", "Director, Product - AI",
        "Director, Business Operations", "Head of Revenue Operations", "Head of Technical Training",
        "Head of Sales Training",
    ],
)
def test_title_round3_false(title):
    assert is_target_title(title) is False
