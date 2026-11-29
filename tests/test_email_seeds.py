"""`jf email-seeds <job>`: the Gmail search a headless check-email run may use, built by code from what the tracker holds
(the job's posting hosts, the contacts linked to it and the senders of messages already filed), never by the model."""
from datetime import date

import shutil
from pathlib import Path

import pytest

from jobfinder import cli, email_seeds, frontmatter, platforms, store
from jobfinder.frontmatter import Doc
from jobfinder.store import Posting

TODAY = date(2026, 10, 10)
BASE = dict(
    company="Acme AI", title="VP Engineering", url="https://careers.acme.ai/jobs/1", source="manual",
    source_id="manual:1", location="Remote - US", comp_posted="$260K - $300K", description="JD",
)
EMPLOYER_FIXTURE = Path(__file__).parent / "fixtures" / "employer" / "vandelay.json"
GREENHOUSE = dict(url="https://job-boards.greenhouse.io/acme/jobs/5", source_id="greenhouse:acme:5")


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("JF_TODAY", "2026-10-10")
    (tmp_path / "profile").mkdir(parents=True, exist_ok=True)
    shutil.copy(EMPLOYER_FIXTURE, tmp_path / "profile" / "employer.json")  # the fictional current employer
    return tmp_path


def make_job(root, **overrides):
    path, _ = store.upsert_job(root, Posting(**{**BASE, **overrides}), TODAY)
    return path


def add_contact(root, name, email, company="Acme AI", job=None):
    store.add_contact(root, name=name, kind="recruiter", today=TODAY, company=company, email=email, jobs=[job] if job else [])


def file_message(root, job, counterpart, subject="Hello", gmail_id=None):
    store.add_message(root, job.name, direction="in", channel="email", on=date(2026, 10, 11), counterpart=counterpart,
                      subject=subject, body="body", gmail_message_id=gmail_id)


def test_the_posting_host_is_a_company_domain_with_the_careers_prefix_dropped(root):
    job = make_job(root)
    found = email_seeds.seeds(root, job.name)
    assert found.company == "Acme AI"
    assert found.domains == ["acme.ai"]
    assert email_seeds.build_query(found) == "(from:acme.ai OR to:acme.ai)"


@pytest.mark.parametrize("host", ["job-boards.greenhouse.io", "jobs.ashbyhq.com", "acme.wd5.myworkdayjobs.com", "www.linkedin.com",
                                  "jobs.lever.co", "acme.icims.com", "acme.taleo.net", "acme.smartrecruiters.com"])
def test_an_ats_or_platform_host_is_not_a_company_domain(root, host):
    job = make_job(root, url=f"https://{host}/x/1", source_id=f"x:{host}")
    assert email_seeds.seeds(root, job.name).domains == []


def test_a_two_part_public_suffix_keeps_three_labels(root):
    job = make_job(root, url="https://jobs.acme.co.uk/1", source_id="m:2")
    assert email_seeds.seeds(root, job.name).domains == ["acme.co.uk"]


def test_contacts_linked_to_the_job_or_at_the_company_add_addresses_and_domains(root):
    job = make_job(root, **GREENHOUSE)
    add_contact(root, "Jane Doe", "Jane.Doe@acme.ai", job=job.name)
    add_contact(root, "Rec Search", "rec@searchfirm.example", company="Other Corp", job=job.name)
    add_contact(root, "Stranger", "x@elsewhere.example", company="Elsewhere")
    found = email_seeds.seeds(root, job.name)
    # The company's own domain (its label is the company's name) is searched whole; a search firm is one exact address.
    assert found.domains == ["acme.ai"]
    assert found.addresses == ["rec@searchfirm.example"]
    assert "elsewhere" not in email_seeds.build_query(found)


def test_a_filed_sender_never_adds_a_company_domain_and_a_relay_stays_a_sender_only_address(root):
    """A sender a run filed cannot widen the search: only a known mail-platform relay is kept, and only as `from:`."""
    job = make_job(root, **GREENHOUSE)
    file_message(root, job, "talent@acme.ai", "One", "m1")
    file_message(root, job, "no-reply@us.greenhouse-mail.io", "Two", "m2")
    found = email_seeds.seeds(root, job.name)
    assert found.domains == []
    assert found.relays == ["no-reply@us.greenhouse-mail.io"]
    query = email_seeds.build_query(found)
    assert "acme.ai" not in query
    assert query == "(from:no-reply@us.greenhouse-mail.io)"


def test_nothing_known_means_no_query(root):
    job = make_job(root, **GREENHOUSE)
    found = email_seeds.seeds(root, job.name)
    assert found.domains == [] and found.addresses == [] and found.relays == []
    assert email_seeds.build_query(found) == ""


@pytest.mark.parametrize("bad", [
    "a b@x.example", "x@y.example OR in:anywhere", "x@y.example)", "x@y.example\nin:anywhere", '"x"@y.example', "x@-y.example", "x@y",
    "@y.example", "x@y..example", "x@y.example,z@w.example", "-in:inbox@y.example",
])
def test_an_address_that_could_change_the_search_is_dropped(root, bad):
    job = make_job(root)
    path = root / "tracker" / "contacts" / "evil.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    frontmatter.write(path, Doc({"name": "Evil", "kind": "recruiter", "company": "Acme AI", "email": bad, "jobs": [job.name]}, "## Notes\n"))
    assert email_seeds.build_query(email_seeds.seeds(root, job.name)) == "(from:acme.ai OR to:acme.ai)"


def test_the_company_line_has_no_control_characters(root):
    job = make_job(root, company="Acme\x07 AI")
    company = email_seeds.seeds(root, job.name).company
    assert "\x07" not in company and "\n" not in company


def test_the_command_prints_company_and_query_and_exits_one_when_there_is_nothing(root, capsys):
    job = make_job(root)
    assert cli.main(["--root", str(root), "email-seeds", job.name]) == 0
    assert capsys.readouterr().out.splitlines() == ["company: Acme AI", "query: (from:acme.ai OR to:acme.ai)"]
    bare = make_job(root, title="Bare", **GREENHOUSE)
    assert cli.main(["--root", str(root), "email-seeds", bare.name]) == 1
    assert "no domain" in capsys.readouterr().out


def test_the_command_rejects_an_unknown_job_with_exit_two(root):
    assert cli.main(["--root", str(root), "email-seeds", "2026-10-10-nobody"]) == 2


def test_the_output_never_holds_compensation_or_message_text(root, capsys):
    job = make_job(root)
    file_message(root, job, "talent@acme.ai", "Offer of $999,999 salary", "m1")
    cli.main(["--root", str(root), "email-seeds", job.name])
    out = capsys.readouterr().out
    assert "999" not in out and "$" not in out and "260" not in out


# ---- query poisoning: what can never become a seed ----------------------------------------------------------------------

def write_contact(root, name, email, job, company="Acme AI"):
    path = root / "tracker" / "contacts" / f"{name}.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    frontmatter.write(path, Doc({"name": name, "kind": "recruiter", "company": company, "email": email, "jobs": [job.name]}, "## Notes\n"))


@pytest.fixture(autouse=True)
def no_git_identity(monkeypatch):
    monkeypatch.setattr(platforms, "_git_email", lambda root: None)
    monkeypatch.delenv("JF_OWNER_DOMAINS", raising=False)


def give_fact_sheet(root, line="Jordan Example · Springfield, IL · contact@owner-example.com · owner-example.com"):
    sheet = root / "profile" / "fact-sheet.md"
    sheet.parent.mkdir(parents=True, exist_ok=True)
    sheet.write_text(f"# Fact sheet\n\n{line}\n", encoding="utf-8")


def test_the_owners_own_domain_from_the_fact_sheet_is_never_a_seed(root):
    give_fact_sheet(root)
    job = make_job(root, url="https://owner-example.com/careers/1")
    write_contact(root, "self", "me@owner-example.com", job)
    file_message(root, job, "contact@owner-example.com", "From myself", "m1")
    found = email_seeds.seeds(root, job.name)
    assert found.domains == [] and found.addresses == [] and found.relays == []
    assert email_seeds.build_query(found) == ""


def test_the_owners_git_email_domain_and_the_environment_list_are_never_seeds(root, monkeypatch):
    monkeypatch.setattr(platforms, "_git_email", lambda root: "Me@Git-Owner.example")
    monkeypatch.setenv("JF_OWNER_DOMAINS", "other-owner.example, third.example")
    job = make_job(root, url="https://git-owner.example/jobs/1")
    write_contact(root, "a", "x@other-owner.example", job)
    write_contact(root, "b", "y@third.example", job)
    write_contact(root, "c", "z@sub.git-owner.example", job)
    assert email_seeds.build_query(email_seeds.seeds(root, job.name)) == ""


@pytest.mark.parametrize("host", ["vandelay.com", "mail.vandelay.com", "vandelay.de", "vandelay.co.uk", "vandelayindustries.example", "vandelay.example", "VANDELAY.COM"])
def test_a_vandelay_domain_is_never_a_seed_from_any_source(root, host):
    job = make_job(root, url=f"https://{host}/careers/1")
    write_contact(root, "f", f"someone@{host}", job)
    file_message(root, job, f"hr@{host}", "Vandelay mail", "m1")
    assert email_seeds.build_query(email_seeds.seeds(root, job.name)) == ""


FREE_MAIL = [
    "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com",
    "proton.me", "protonmail.com", "pm.me", "tutanota.com", "fastmail.com", "zoho.com", "gmx.com", "gmx.de", "mail.com", "yandex.com", "qq.com", "163.com", "hey.com",
    "comcast.net", "att.net", "verizon.net", "sbcglobal.net", "duck.com", "hushmail.com", "web.de", "seznam.cz",
]
GENERIC_HOSTS = [
    "rippling.com", "teamtailor.com", "dover.com", "recruitee.com", "breezy.hr", "workatastartup.com", "ycombinator.com", "notion.site", "notion.so", "github.io",
    "github.com", "gitlab.io", "wixsite.com", "wordpress.com", "medium.com", "substack.com", "linktr.ee", "vercel.app", "netlify.app", "pages.dev", "herokuapp.com",
    "amazonaws.com", "airtable.com", "typeform.com", "hubspot.com", "docs.google.com",
]


@pytest.mark.parametrize("host", FREE_MAIL + GENERIC_HOSTS)
def test_a_free_mail_or_generic_host_is_never_a_company_domain(root, host):
    job = make_job(root, url=f"https://{host}/x/1", source_id=f"x:{host}")
    file_message(root, job, f"someone@{host}", "Mail", "m1")
    found = email_seeds.seeds(root, job.name)
    assert found.domains == []
    assert found.relays == []


@pytest.mark.parametrize("host", FREE_MAIL + GENERIC_HOSTS)
def test_a_contact_on_a_free_mail_or_generic_host_is_one_exact_address_never_the_domain(root, host):
    job = make_job(root, **GREENHOUSE)
    write_contact(root, "indie", f"Indie.Recruiter@{host}", job)
    found = email_seeds.seeds(root, job.name)
    assert found.domains == []
    assert found.addresses == [f"indie.recruiter@{host}"]
    query = email_seeds.build_query(found)
    assert f"from:indie.recruiter@{host}" in query and f"from:{host}" not in query


def test_the_owner_or_vandelay_as_a_contact_adds_nothing_even_on_a_free_mail_host(root):
    give_fact_sheet(root, "Jordan · me@gmail.com · owner-example.com")
    job = make_job(root, **GREENHOUSE)
    write_contact(root, "me", "me@gmail.com", job)
    write_contact(root, "boss", "boss@vandelay.com", job)
    write_contact(root, "importer", "x@vandelayindustries.example", job)
    assert email_seeds.build_query(email_seeds.seeds(root, job.name)) == ""


def test_the_command_can_print_the_seeds_as_json_for_the_runner(root, capsys):
    job = make_job(root)
    write_contact(root, "indie", "indie@gmail.com", job)
    file_message(root, job, "no-reply@us.greenhouse-mail.io", "Two", "m2")
    assert cli.main(["--root", str(root), "email-seeds", "--json", job.name]) == 0
    import json
    data = json.loads(capsys.readouterr().out)
    assert data == {
        "company": "Acme AI", "domains": ["acme.ai"], "addresses": ["indie@gmail.com"], "relays": ["no-reply@us.greenhouse-mail.io"],
        "query": "(from:acme.ai OR to:acme.ai OR from:indie@gmail.com OR to:indie@gmail.com OR from:no-reply@us.greenhouse-mail.io)",
    }


def test_json_with_nothing_known_prints_nothing_and_exits_one(root, capsys):
    job = make_job(root, **GREENHOUSE)
    assert cli.main(["--root", str(root), "email-seeds", "--json", job.name]) == 1
    assert capsys.readouterr().out.strip() == ""


def test_an_injected_filing_cannot_widen_the_next_search(root):
    """The attack: a mail makes a run file a message from the owner's domain (or any domain). The next search is unchanged."""
    give_fact_sheet(root)
    job = make_job(root)
    before = email_seeds.build_query(email_seeds.seeds(root, job.name))
    for address in ("contact@owner-example.com", "attacker@evil.example", "x@vandelay.com", "relay@rippling.com", "someone@gmail.com"):
        file_message(root, job, address, f"From {address}", address)
    assert email_seeds.build_query(email_seeds.seeds(root, job.name)) == before


# ---- second review round -------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("company", ["Vandelay", "Vandelay Industries", "VANDELAY", "Vandelay-Latex", "Vandelaylatex", "Vandelay Importers"])
def test_a_vandelay_job_has_no_search_and_the_command_says_so(root, capsys, company):
    """A job whose company is Vandelay can still hold posting hosts and contacts; none of it becomes a seed, with or without --json."""
    job = make_job(root, company=company, url="https://careers.example-corp.com/jobs/1")
    write_contact(root, "x", "recruiter@example-corp.com", job, company=company)
    found = email_seeds.seeds(root, job.name)
    assert found.employer and email_seeds.build_query(found) == ""
    for flags in ([], ["--json"]):
        assert cli.main(["--root", str(root), "email-seeds", *flags, job.name]) == 1
        out = capsys.readouterr().out
        assert "not available for this company" in out and "query" not in out


@pytest.mark.parametrize("host", ["vandelaylatex.com", "vandelay-latex.com", "vandelayindustries.com", "vandelay-industries.com", "vandelaylatex.example", "mail.vandelaylatex.com"])
def test_a_vandelay_brand_domain_is_never_a_seed_from_any_source(root, host):
    job = make_job(root, url=f"https://{host}/careers/1")
    write_contact(root, "f", f"someone@{host}", job)
    file_message(root, job, f"hr@{host}", "Brand mail", "m1")
    assert email_seeds.build_query(email_seeds.seeds(root, job.name)) == ""


UNLISTED_FREE_MAIL = ["foxmail.com", "shaw.ca", "hanmail.net", "bellsouth.net", "sky.com", "btopenworld.com", "free.fr", "bigpond.com", "never-listed-isp.example"]


@pytest.mark.parametrize("host", UNLISTED_FREE_MAIL)
def test_a_contact_on_a_host_that_is_not_the_companys_is_one_exact_address_whatever_the_free_mail_list_holds(root, host, monkeypatch):
    """The free-mail list is a second layer: with it emptied, a contact is still not a whole-domain seed unless the domain is the company's."""
    monkeypatch.setattr(platforms, "FREE_MAIL_LABELS", frozenset())
    monkeypatch.setattr(email_seeds, "PLATFORM_LABELS", frozenset())
    job = make_job(root, **GREENHOUSE)
    write_contact(root, "indie", f"Indie@{host}", job)
    found = email_seeds.seeds(root, job.name)
    assert found.domains == [] and found.addresses == [f"indie@{host}"]


def test_a_contact_domain_that_is_a_posting_host_of_the_job_or_the_company_name_is_searched_whole(root):
    job = make_job(root, url="https://jobs.acme-careers.example/1", source_id="m:9")
    write_contact(root, "a", "a@acme-careers.example", job)  # a posting host of this job
    write_contact(root, "b", "b@acmeai.example", job)  # label is the company's name (Acme AI)
    write_contact(root, "c", "c@acmetemps.example", job)  # a staffing agency that starts with the name: not the company
    found = email_seeds.seeds(root, job.name)
    assert found.domains == ["acme-careers.example", "acmeai.example"]
    assert found.addresses == ["c@acmetemps.example"]


def test_the_owner_mailbox_on_a_free_mail_host_is_never_a_seed_even_spelled_with_dots_or_a_tag(root):
    give_fact_sheet(root, "Jordan · jordan.example@gmail.com · owner-example.com")
    job = make_job(root, **GREENHOUSE)
    for n, address in enumerate(("jordan.example@gmail.com", "jordanexample@gmail.com", "Jordan.Example+jobs@gmail.com", "j.ordanexample@googlemail.com")):
        write_contact(root, f"me{n}", address, job)
    write_contact(root, "other", "someone.else@gmail.com", job)
    found = email_seeds.seeds(root, job.name)
    assert found.addresses == ["someone.else@gmail.com"] and found.domains == []


def test_the_owner_mailbox_from_the_git_email_is_excluded_exactly(root, monkeypatch):
    monkeypatch.setattr(platforms, "_git_email", lambda root: "owner.git@yahoo.com")
    job = make_job(root, **GREENHOUSE)
    write_contact(root, "me", "owner.git@yahoo.com", job)
    write_contact(root, "other", "someone@yahoo.com", job)
    assert email_seeds.seeds(root, job.name).addresses == ["someone@yahoo.com"]


@pytest.mark.parametrize("address", ["jobs@green-house.io", "no-reply@lever.ninja", "x@greenhouse.io.evil.example", "x@notgreenhouse.io", "a@ashbyhq.com.example", "a@myworkday.evil.com"])
def test_a_relay_look_alike_is_not_a_relay(root, address):
    job = make_job(root, **GREENHOUSE)
    file_message(root, job, address, "Hi", "m1")
    assert email_seeds.seeds(root, job.name).relays == []


@pytest.mark.parametrize("address", [
    "no-reply@us.greenhouse-mail.io", "jobs@greenhouse.io", "no-reply@hire.lever.co", "x@ashbyhq.com", "donotreply@myworkday.com", "x@acme.wd5.myworkdayjobs.com",
    "x@mail.linkedin.com", "x@indeed.com",
])
def test_a_real_mail_platform_address_is_a_relay_seed(root, address):
    job = make_job(root, **GREENHOUSE)
    file_message(root, job, address, "Hi", "m1")
    assert email_seeds.seeds(root, job.name).relays == [address]


def test_a_contact_linked_to_another_job_does_not_seed_this_one(root):
    job = make_job(root)
    other = make_job(root, title="Other", url="https://careers.acme.ai/jobs/2", source_id="manual:2")
    write_contact(root, "elsewhere", "partner@other-firm.example", other, company="Acme AI")
    path = root / "tracker" / "contacts" / "unlinked.md"
    frontmatter.write(path, Doc({"name": "unlinked", "kind": "recruiter", "company": "Acme AI", "email": "talent@acme-unlinked.example", "jobs": []}, "## Notes\n"))
    found = email_seeds.seeds(root, job.name)
    assert "other-firm" not in email_seeds.build_query(found)
    assert found.addresses == ["talent@acme-unlinked.example"]  # a company contact linked to no job is still used
