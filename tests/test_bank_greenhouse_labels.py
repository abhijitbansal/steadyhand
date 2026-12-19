"""Label patterns against the 26 labels of a real Greenhouse form (owner decisions 2026-10-31).

Every test runs against two banks: the `jf init` starter bank (fictional values) and the owner's committed
`profile/answer-bank.yaml`. The starter carries only the entries these labels need, with the same label patterns
for them; the owner's bank has more entries (street-address, state, ...) that a pattern could collide with.
Only keys and statuses are asserted, never a value.
"""
from pathlib import Path

import pytest

from jobfinder import bank, init_workspace
from tests import owner_data

REAL_ROOT = Path(__file__).resolve().parent.parent

ADDRESS = ('What is the address from which you plan on working? If you would need to relocate, '
           'please type "relocating".')
SPONSOR_LONG = ("Will you now or will you in the future require employment visa sponsorship to work in the "
                "country in which the job you're applying for is located?")

# label -> (status, key). key None means "no entry owns it": the label stays manual.
EXPECTED = {
    "First Name": ("exact", "first-name"),
    "Last Name": ("exact", "last-name"),
    "Email": ("exact", "email"),
    "Country": ("exact", "country"),
    "Phone": ("exact", "phone"),
    "Attach": ("manual", None),
    "(Optional) Personal Preferences": ("manual", None),
    "Website": ("exact", "website"),
    "Are you open to working in-person in one of our offices 25% of the time?": ("needs-human", "onsite-days"),
    "When is the earliest you would want to start working with us?": ("exact", "notice-period"),
    "Do you have any deadlines or timeline considerations we should be aware of?": ("exact", "timeline-considerations"),
    "AI Policy for Application": ("needs-human", "ai-use-acknowledgment"),
    "Tell us about an AI/ML deployment or agentic solution you led into production": ("manual", None),
    "Why Anthropic?": ("needs-human", "why-company"),
    "Do you require visa sponsorship?": ("exact", "visa-sponsorship"),
    SPONSOR_LONG: ("exact", "visa-sponsorship"),
    "Additional Information": ("manual", None),
    "LinkedIn Profile": ("exact", "linkedin"),
    "Are you open to relocation for this role?": ("exact", "relocate"),
    ADDRESS: ("exact", "location"),
    "Have you ever interviewed at Anthropic before?": ("manual", None),
    "Please read the arbitration agreement below": ("needs-human", "employment-agreement"),
    "Agreement to Arbitrate": ("needs-human", "employment-agreement"),
    "Gender": ("exact", "eeo-gender"),
    "Are you Hispanic/Latino?": ("exact", "eeo-hispanic-latino"),
    "Veteran Status": ("exact", "eeo-veteran"),
}


# The owner's bank is this repository's own: a copy has a profile/answer-bank.yaml too (the starter's, then its own), which is not the
# bank these label tables were written against.
BANKS = ["starter", *(["owner"] if owner_data.HAS_OVERLAY else [])]


@pytest.fixture(scope="module", params=BANKS)
def starter(request):
    """The bank under test (named `starter` for the tests below): the starter bank, then the owner's bank."""
    if request.param == "starter":
        return bank.load_bank(init_workspace.EXAMPLE_DIR)
    if not (REAL_ROOT / bank.BANK_PATH).is_file():
        pytest.skip("no profile/answer-bank.yaml in this checkout")
    return bank.load_bank(REAL_ROOT)


def owners(starter, label):
    normal = bank._normalise(label)
    return [entry.key for entry in starter.entries if bank._matches(entry, normal)]


def test_the_table_holds_all_26_labels():
    assert len(EXPECTED) == 26


@pytest.mark.parametrize("label", list(EXPECTED))
def test_starter_bank_resolves_the_greenhouse_label(starter, label):
    status, key = EXPECTED[label]
    result = bank.resolve([label], ats="greenhouse", bank=starter)[0]
    if key is None:
        assert result["status"] != "exact" and result["value"] is None, result
        assert owners(starter, label) == []
        return
    assert (result["status"], result["key"]) == (status, key), result


@pytest.mark.parametrize("label", list(EXPECTED))
def test_each_greenhouse_label_hits_at_most_one_entry(starter, label):
    assert len(owners(starter, label)) <= 1, owners(starter, label)


def test_address_question_never_resolves_to_relocate(starter):
    assert "relocate" not in owners(starter, ADDRESS)
    assert owners(starter, ADDRESS) == ["location"]
    assert owners(starter, "Are you open to relocation for this role?") == ["relocate"]


@pytest.mark.parametrize("label", [
    "Do you have any deadlines or timeline considerations?",
    "Any timeline considerations we should know about?",
    "Are there deadlines or timelines we should be aware of?",
])
def test_timeline_variants_match(starter, label):
    assert owners(starter, label) == ["timeline-considerations"]


@pytest.mark.parametrize("label", ["What is your earliest start date?", "When can you start?"])
def test_notice_period_keeps_older_wording(starter, label):
    assert owners(starter, label) == ["notice-period"]


@pytest.mark.parametrize("label,key", [
    ("First name", "first-name"), ("Given name", "first-name"), ("Legal first name", "first-name"),
    ("Last name", "last-name"), ("Family name", "last-name"), ("Surname", "last-name"),
    ("Full name", "full-name"), ("Name", "full-name"),
    ("Country", "country"), ("Country of residence", "country"),
])
def test_name_and_country_labels_do_not_collide(starter, label, key):
    assert owners(starter, label) == [key]


@pytest.mark.parametrize("label", [
    "In which country is the job you're applying for?",
    "Are you authorized to work in the country in which the job is located?",
    "Country code",
])
def test_country_does_not_catch_other_country_questions(starter, label):
    assert "country" not in owners(starter, label)


@pytest.mark.parametrize("label", [
    "Are you open to working in-person 3 days a week?",
    "Are you comfortable with a hybrid schedule in one of our offices?",
    "How many days a week can you be on-site?",
])
def test_onsite_days_covers_in_person_and_hybrid_wording(starter, label):
    assert owners(starter, label) == ["onsite-days"]


@pytest.mark.parametrize("label", ["Why Acme?", "Why Northwind", "Why this company?"])
def test_why_company_matches_a_company_name(starter, label):
    assert owners(starter, label) == ["why-company"]


@pytest.mark.parametrize("label", [
    "Why do you want to leave your current job?",
    "Why are you a good fit?",
    "Why should we hire you?",
])
def test_why_company_leaves_generic_why_questions_alone(starter, label):
    assert owners(starter, label) == []


@pytest.mark.parametrize("label", [
    "Describe a project timeline and deadlines you managed",
    "Timeline and deadlines for the project you are most proud of",
])
def test_timeline_does_not_fill_essay_prompts(starter, label):
    assert "timeline-considerations" not in owners(starter, label)


@pytest.mark.parametrize("label", ["Timing considerations", "Are there any timing or timeline considerations for your search?"])
def test_timeline_question_forms_still_match(starter, label):
    assert owners(starter, label) == ["timeline-considerations"]


@pytest.mark.parametrize("label", [
    "What is the earliest-stage startup you have worked at?",
    "What is the earliest startup you have worked at?",
    "Start date of your most recent role",
])
def test_notice_period_does_not_match_startup_or_job_history(starter, label):
    assert "notice-period" not in owners(starter, label)


@pytest.mark.parametrize("label", [
    "Earliest start date", "Earliest available start date", "Available to start", "Desired start date",
    "When can you start?", "What is your notice period?",
])
def test_notice_period_keeps_availability_wording(starter, label):
    assert owners(starter, label) == ["notice-period"]


def test_location_address_pattern_is_anchored_to_the_question(starter):
    label = "Please confirm the address from which you will be working is in the US"
    assert "location" not in owners(starter, label)
    assert owners(starter, "What is the address from which you will be working?") == ["location"]


@pytest.mark.parametrize("label", [
    "Why not?", "Why this role?", "Why the gap?", "Why now?", "Why you?", "Why leaving", "Why remote?",
    "Why product management?", "Why AI?", "Why Acme Corp Inc?",
])
def test_why_company_does_not_match_generic_why_words(starter, label):
    assert "why-company" not in owners(starter, label)


@pytest.mark.parametrize("label", ["First", "Last", "Given", "Family", "First name of your referrer"])
def test_name_patterns_require_the_word_name(starter, label):
    assert not {"first-name", "last-name"} & set(owners(starter, label))


def test_relocate_still_fills_a_relocation_question_that_mentions_an_address(starter):
    label = "Are you willing to relocate? If so, please provide your current address."
    assert owners(starter, label) == ["relocate"]


@pytest.mark.parametrize("label", [
    "Do you have experience working in a hybrid environment with distributed teams across the week?",
])
def test_onsite_days_ignores_hybrid_experience_questions(starter, label):
    assert owners(starter, label) == []
