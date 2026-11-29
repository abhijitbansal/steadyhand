"""Host classes and the owner's own mail, shared by `jobfinder/email_seeds.py` (which builds the Gmail search of a headless check-email
run) and `scripts/hooks/runner_bash_guard.py` (which loads this file by path and checks the lists the manager hands the run).
Standard library only: the hook must not need PyYAML or the rest of the package.

Labels are the registrable-domain label with everything but a-z and 0-9 removed (`mail.protonmail.com` -> `protonmail`).
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

# Mail a person has at home or work with no company in the name: a contact there is one exact address, never a domain.
FREE_MAIL_LABELS = frozenset({
    "gmail", "googlemail", "google", "yahoo", "ymail", "rocketmail", "outlook", "hotmail", "live", "msn", "passport", "windowslive", "icloud", "me", "mac", "apple", "aol", "aim",
    "proton", "protonmail", "pm", "tutanota", "tuta", "tutamail", "keemail", "fastmail", "zoho", "zohomail", "gmx", "mail", "yandex", "ya", "qq", "foxmail", "163", "126", "yeah", "sina",
    "sohu", "aliyun", "naver", "daum", "hanmail", "nate", "kakao", "hey", "hushmail", "mailfence", "runbox", "posteo", "mailbox", "btinternet", "btopenworld", "talktalk",
    "virginmedia", "blueyonder", "ntlworld", "tiscali", "plusnet", "sky", "comcast", "verizon", "att", "sbcglobal", "bellsouth", "pacbell", "ameritech", "swbell", "prodigy",
    "cox", "charter", "spectrum", "roadrunner", "rr", "twc", "optonline", "earthlink", "mindspring", "netscape", "juno", "netzero", "frontier", "windstream", "centurylink",
    "shaw", "telus", "rogers", "bell", "sympatico", "videotron", "cogeco", "bigpond", "optusnet", "iinet", "xtra", "rediffmail", "sify", "indiatimes", "web", "tonline",
    "freenet", "arcor", "orange", "wanadoo", "laposte", "sfr", "neuf", "free", "libero", "virgilio", "alice", "terra", "seznam", "wp", "o2", "rambler", "telia", "tele2",
    "ziggo", "kpn", "xs4all", "bluewin", "telenet", "skynet", "duck", "pobox", "inbox", "email", "usa", "post", "myway", "lycos", "excite", "microsoft",
})
# Hosts anyone can publish on; a link to one says nothing about which company wrote.
GENERIC_HOST_LABELS = frozenset({
    "rippling", "teamtailor", "dover", "recruitee", "breezy", "notion", "github", "gitlab", "ycombinator", "workatastartup", "wordpress", "wixsite", "wix", "squarespace",
    "weebly", "medium", "substack", "linktr", "linktree", "carrd", "bitly", "bit", "tinyurl", "amazonaws", "cloudfront", "herokuapp", "vercel", "netlify", "pages", "airtable",
    "typeform", "jotform", "hubspot", "hsforms", "slack", "dropbox", "box", "sharepoint", "onedrive", "canva", "figma", "bubble", "webflow", "framer", "glitch", "replit", "sites",
    "docs", "zoom",
})
ATS_LABELS = frozenset({
    "greenhouse", "greenhousemail", "lever", "ashbyhq", "workday", "myworkday", "myworkdayjobs", "workable", "icims", "taleo", "smartrecruiters", "oraclecloud",
    "successfactors", "avature", "jobvite", "bamboohr", "hiringthing", "pinpointhq", "comeet", "jazzhr",
    "applytojob", "recruiterbox", "paylocity", "adp", "ultipro", "ukg", "dayforce", "paycomonline", "paycor", "cornerstoneondemand", "csod", "eightfold", "phenom",
    "phenompeople", "beamery", "hirevue", "calendly",
})
JOB_BOARD_LABELS = frozenset({
    "linkedin", "indeed", "glassdoor", "ziprecruiter", "wellfound", "angel", "otta", "builtin", "dice", "monster", "careerbuilder", "simplyhired", "snagajob",
    "theladders", "execthread", "flexjobs", "remoteok", "weworkremotely",
})
# Hosts whose application form a posting page may embed in an iframe. The extension asks Chrome for access to such a frame's origin in the
# same click as Fill and attach (extension/src/ats-hosts.js mirrors this tuple; extension/test/safety.test.js pins the match). Host suffixes,
# in this order. Any other large frame needs the applicant's own Allow press.
EMBEDDED_ATS_HOSTS = (
    "comeet.co", "greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com", "icims.com", "smartrecruiters.com",
    "jobvite.com", "bamboohr.com", "workable.com", "recruitee.com", "breezy.hr", "jazzhr.com", "applytojob.com",
)
PLATFORM_LABELS = FREE_MAIL_LABELS | GENERIC_HOST_LABELS | ATS_LABELS | JOB_BOARD_LABELS
# Mail platforms whose no-reply address may be searched as a sender (never as a recipient, never as a draft or contact address). EXACT
# registrable domains: a look-alike (`green-house.io`, `lever.ninja`) is not a relay.
RELAY_DOMAINS = frozenset({
    "greenhouse.io", "greenhouse-mail.io", "lever.co", "ashbyhq.com", "workday.com", "myworkday.com", "myworkdayjobs.com", "workable.com", "icims.com", "taleo.net",
    "smartrecruiters.com", "oraclecloud.com", "successfactors.com", "successfactors.eu", "avature.net", "jobvite.com", "bamboohr.com", "hiringthing.com", "pinpointhq.com",
    "comeet.co", "comeet.com", "jazzhr.com", "theresumator.com", "applytojob.com", "recruiterbox.com", "paylocity.com", "adp.com", "ultipro.com", "ukg.com", "dayforce.com",
    "paycomonline.net", "paycor.com", "csod.com", "cornerstoneondemand.com", "eightfold.ai", "phenom.com", "phenompeople.com", "beamery.com", "hirevue.com",
    "linkedin.com", "indeed.com", "glassdoor.com", "ziprecruiter.com", "wellfound.com", "angel.co", "otta.com", "builtin.com", "dice.com", "monster.com", "careerbuilder.com",
    "simplyhired.com", "snagajob.com", "theladders.com", "execthread.com", "flexjobs.com", "remoteok.com", "weworkremotely.com",
})
SECOND_LEVEL = frozenset({"co", "com", "org", "net", "ac", "gov", "edu", "ne", "or", "go", "gob"})
# Public DNS names that resolve to whatever address is written in them (127.0.0.1.nip.io): a way round a private-host check. One list for the
# find-jobs hook (scripts/hooks/runner_find_guard.py) and the candidate URL checks (jobfinder/candidates_schema.py).
WILDCARD_LOOPBACK_DOMAINS = ("nip.io", "sslip.io", "localtest.me", "lvh.me", "localho.st", "traefik.me", "xip.io", "vcap.me", "lacolhost.com", "1u.ms")
# LinkedIn: a host whose registrable label is linkedin, licdn or lnkd under any top-level name (linkedin.com, linkedin.cn, linkedin.de, linkedin.co.uk,
# media.licdn.com, lnkd.in), subdomains included; one trailing dot is the same host. Matched whole (`fullmatch`, case-blind). The pattern is repeated
# word for word in local/lib/ext-find.ts, local/lib/apply-url.ts and extension/src/{match,dom,page}.js, which cannot import this file;
# tests/test_linkedin_host.py checks the text in each and tests/fixtures/linkedin-hosts.json drives every copy.
LINKEDIN_HOST_PATTERN = r"(?:.*\.)?(?:linkedin|licdn|lnkd)\.(?:[a-z0-9-]{2,63}|(?:co|com|org|net|ac|gov|edu|ne|or|go|gob)\.[a-z]{2})\.?"
LINKEDIN_HOST = re.compile(LINKEDIN_HOST_PATTERN, re.IGNORECASE | re.ASCII)
OWNER_DOMAINS_ENV = "JF_OWNER_DOMAINS"
GIT_TIMEOUT_SECONDS = 5
GMAIL_HOSTS = frozenset({"gmail.com", "googlemail.com"})
_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_DOMAIN = re.compile(rf"(?:{_LABEL}\.)+[a-z]{{2,24}}")
_SQUASH = re.compile(r"[^a-z0-9]")
_ANY_ADDRESS = re.compile(r"[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,24}")


def registrable(host: str) -> str | None:
    """The domain a company owns: the last two labels, three when the suffix has two parts (`acme.co.uk`). None when it is not a plain domain."""
    host = host.strip().lower().rstrip(".")
    if not _DOMAIN.fullmatch(host):
        return None
    labels = host.split(".")
    keep = 3 if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in SECOND_LEVEL else 2
    return ".".join(labels[-keep:])


def domain_label(domain: str) -> str:
    """The squashed label of the registrable domain (`careers.acme-ai.co.uk` -> `acmeai`)."""
    labels = domain.strip().lower().rstrip(".").split(".")
    second_level = labels[-3] if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in SECOND_LEVEL else labels[-2] if len(labels) >= 2 else labels[0]
    return _SQUASH.sub("", second_level)


def is_linkedin_host(host) -> bool:
    """True for a LinkedIn host name (a host only: no port, no scheme). Anything that is not a string is not one."""
    return isinstance(host, str) and LINKEDIN_HOST.fullmatch(host) is not None


def is_platform(domain: str) -> bool:
    return domain_label(domain) in PLATFORM_LABELS


def is_free_mail(domain: str) -> bool:
    return domain_label(domain) in FREE_MAIL_LABELS


def is_relay_domain(domain: str) -> bool:
    """True only for a mail platform's own registrable domain, spelled exactly."""
    return registrable(domain) in RELAY_DOMAINS


def mailbox_key(address: str) -> str:
    """The address as one mailbox: lower case, and for Gmail the dots and the `+tag` of the local part do not make a different inbox."""
    local, _, host = address.strip().lower().rpartition("@")
    if host in GMAIL_HOSTS:
        return f"{local.split('+', 1)[0].replace('.', '')}@gmail.com"
    return f"{local}@{host}"


def _git_email(root: Path) -> str | None:
    """The e-mail the repository is configured with, or None (no git, no value, a slow answer)."""
    try:
        done = subprocess.run(
            ["git", "-C", str(root), "config", "user.email"], capture_output=True, text=True, timeout=GIT_TIMEOUT_SECONDS, check=False,
            env={"PATH": os.environ.get("PATH", os.defpath), "HOME": os.environ.get("HOME", "")},
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip() or None if done.returncode == 0 else None


def owner_addresses(root: Path, environ=None) -> frozenset[str]:
    """The owner's own mailboxes (`mailbox_key` form): addresses in the fact sheet and the repository's configured e-mail."""
    found: set[str] = set()
    try:
        found |= {mailbox_key(m) for m in _ANY_ADDRESS.findall((root / "profile" / "fact-sheet.md").read_text(encoding="utf-8"))}
    except (OSError, UnicodeDecodeError):
        pass
    configured = _git_email(root)
    if configured and "@" in configured:
        found.add(mailbox_key(configured))
    return frozenset(found)


def owner_domains(root: Path, environ=None, addresses: frozenset[str] | None = None) -> frozenset[str]:
    """The registrable domains that are the owner's own mail: those of the owner's addresses and `JF_OWNER_DOMAINS`. A free-mail provider is never
    a whole-domain exclusion (the owner's exact mailbox is: `owner_addresses`). Pass `addresses` when the caller already has them (one git lookup)."""
    environ = os.environ if environ is None else environ
    found = {a.rsplit("@", 1)[1] for a in (owner_addresses(root) if addresses is None else addresses)}
    found |= {part.strip().lower() for part in str(environ.get(OWNER_DOMAINS_ENV, "")).split(",") if part.strip()}
    domains = {d for domain in found if (d := registrable(domain))}
    return frozenset(d for d in domains if not is_free_mail(d))
