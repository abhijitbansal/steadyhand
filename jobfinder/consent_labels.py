"""Labels a plan may never fill: a Python copy of the Save to bank refusal list (`local/lib/bank-add-labels.ts`, `isProtectedLabel`).

A form-plan row on a pay question, a sensitive identifier, or an answer that stays the applicant's (consents, attestations, terms, legal
agreements, criminal history and background checks, self-identification, SMS opt-ins, signatures) must be `yours`. The patterns are copied
from the TypeScript file, which copies the panel's own (`extension/src/bank-save-actions.js`); the three readers share one table,
`tests/fixtures/bank-add-labels.json`, and `tests/test_consent_labels.py` walks every case of it. When one list gains a word, change all three.

JavaScript's `\\b`, `\\w` and `/i` (no `u` flag) are ASCII-only; `re.ASCII` gives Python the same reading.
"""
from __future__ import annotations

import re
import unicodedata

_FLAGS = re.ASCII
_ICASE = re.ASCII | re.IGNORECASE

_COMP_LABEL = re.compile(
    r"\b(?:salary|salaries|compensation|comp|remuneration|pay|desired pay|ote|target cash|income|ctc|wages?|earnings?"
    r"|(?:hourly|daily|day|bill(?:ing)?|pay) rates?|(?:compensation|salary|total|benefits?|relocation) package)\b", _FLAGS)
_AMBIGUOUS_PAY_WORDS = re.compile(r"\b(?:base|requirements?|expected|expectations?)\b", _FLAGS)
_NOT_PAY_PHRASE = re.compile(
    r"\bexpected\s+(?:(?:start(?:ing)?|graduation|completion|joining|end)\s+)?date\b"
    r"|\bexpected\s+to\s+(?:learn|travel|relocate|start|join|work|commute|graduate)\b"
    r"|\bbase\s+locations?\b"
    r"|\bbased\s+(?:(?:in|at)\s+)?(?:location|city|country|office)\b"
    r"|\b(?:visa|degree|education(?:al)?|eligibility|travel|language|security|clearance|experience|skills?)\s+requirements?\b"
    r"|\bmeet\b(?:(?!\b(?:base|expected|expectations?)\b)[^?.]){0,80}?\brequirements?\b", _FLAGS)

_SENSITIVE = [
    re.compile(r"\b(ssn|social security|social insurance)\b", _ICASE),
    re.compile(r"\bSIN\b", _FLAGS),
    re.compile(r"\b(date of birth|year of birth|birth ?date|birth year|birthday|dob)\b|\bd\.o\.b\b", _ICASE),
    re.compile(r"\b(bank (account|details|name|information|info)|account number|routing (number|no)|iban|sort code|swift code)\b", _ICASE),
    re.compile(r"\b(tax (id|identification|payer|number)|taxpayer|tin)\b", _ICASE),
    re.compile(r"\bnational (id|identity|identification|insurance)\b", _ICASE),
    re.compile(r"\bnino\b", _ICASE),
    re.compile(r"\bmaiden name\b", _ICASE),
    re.compile(r"\bn\.i\.(?!\w)", _ICASE),
    re.compile(r"\b(ni|nhs)\b\)?\s*(numbers?|num|no\b|#|id\b)", _ICASE),
    re.compile(r"\b(government|state)[- ](issued )?id\b", _ICASE),
    re.compile(r"\b(identification|id) number\b", _ICASE),
    re.compile(r"\bA-number\b|\balien (registration|number)\b|\buscis\b|\bi-?94\b", _ICASE),
    re.compile(r"\bcard (number|num|no\b)|\b(cvv|cvc)\b", _ICASE),
    re.compile(r"\b(passport|(?:driver['’]?s?|driving)\s+licen[cs]e|licen[cs]e\s+(number|no\b))", _ICASE),
    re.compile(r"^(?=.*\bvisa\b)(?=.*(\bnumbers?\b|\bnum\b|\bno\.|\bno$|#|\bid\b|\bidentification\b))", _ICASE),
]

_APPLICANT_ONLY = re.compile(
    r"\b(?:shar(?:e|ing) (?:my|your)\b[^?.]{0,60}\b(?:information|info|data|details|resume|cv|profile)\b[^?.]{0,40}\bwith"
    r"|consent\w*|agree\w*|acknowledg\w*|certif(?:y|ies|ied|ication)|attest\w*|declar\w*|i confirm|confirm (?:that|the above)"
    r"|(?:may|can|could) we (?:share|keep|retain|store|process|use)|process(?:ing)? (?:of )?(?:my|your) (?:personal )?(?:data|information)"
    r"|(?:resume|cv|application|details|data|profile|information) on file|(?:candidate|applicant|recruitment|data protection) notice"
    r"|accept\w*|authori[sz]e|terms|privacy (?:notice|policy|statement)|criminal|crimes?|convict\w*|charged|charges|indict\w*"
    r"|offen[cs]es?|felon\w*|misdemeanou?r\w*|arrest\w*|guilty|no contest|nolo|plead\w*|sued|lawsuits?|litigation"
    r"|legal proceedings?|bankrupt\w*|credit (?:check|history|report)|background (?:check|screen)\w*|drug (?:test|screen)\w*"
    r"|non-?compete|non-?solicit\w*|restrictive covenant|post-?employment|arbitrat\w*|conflicts? of interest|relatives?"
    r"|family members?|related to (?:anyone|someone|any(?: of)? (?:our )?employees?|an? (?:current )?employee)|terminat\w*"
    r"|fired|dismiss\w*|resign\w*|signature|signed|to sign|password|disab\w*|accommodat\w*|veterans?|military|gender|sex|sexual"
    r"|orientation|transgender|lgbt\w*|race|racial|ethnic\w*|national origin|identify as|hispanic|latin[oax]|pronouns?|religio\w*"
    r"|pregnan\w*|marital|married|age(?![-\w])|how old|sms|whatsapp|opt[- ]?in|text (?:me|messages?|updates))\b", _ICASE)

_EXTRA_PAY = re.compile(
    r"\b(?:(?:desired|expected|current|target|total) tc|tc expectations?|total comp\w*|stipends?"
    r"|(?:desired|expected|compensation|salary|total|benefits?|relocation|pay) packages?|remun\w*"
    r"|(?:hourly|daily|day|bill(?:ing)?|pay|contract|consulting)[- ]rates?|rate expectations?|bonus\w*"
    r"|(?<!diversity, )(?<!diversity )equity(?! and inclusion)|stock (?:options?|grants?|units?|comp\w*)|rsus?|commission\w*)\b", _ICASE)

# Pay in the words of other forms and languages; the same list as OTHER_PAY in extension/src/apply-run-pay.js (tests/test_consent_labels.py compares them).
_OTHER_PAY = re.compile(
    r"gehalt|vergütung|\blohn|salaire|rémunération|\bsalario|\bsueldo|remuneraci|retribuzion|\bsalaris|\bloon\b"
    r"|\b(?:make|making|earn|earning|paid)\b.{0,20}\b(?:today|now|currently|annually|a year|per year)\b"
    r"|\bhow much\b.{0,30}\b(?:make|earn|paid)\b|\bcurrently (?:make|making|earn|earning)\b"
    r"|\bto be paid\b|\bhow much money\b|\b(?:annual|yearly|gross) package\b|^(?:hourly|rate)\W*$|\bfigure\b.{0,20}\blooking for\b|\bminimum\b.{0,20}\boffer\b", _ICASE)

_AI_USE = re.compile(
    r"\b(?:ai|artificial intelligence|generative|chatgpt|gpt|llms?|copilot)\b(?=.*\b(?:application|cover letter|resume|cv|this form|answers?|responses?)\b)"
    r"|\b(?:application|cover letter|resume|cv|answers?|responses?)\b(?=.*\b(?:ai|artificial intelligence|generative|chatgpt|gpt|llms?)\b)", _ICASE)


def normalise_label(text: str) -> str:
    """What `jf` stores and matches: compatibility forms folded, dotless and dotted i read as i, whitespace collapsed."""
    folded = unicodedata.normalize("NFKC", str(text)).replace("ı", "i").replace("İ", "I").replace("̇", "")
    return " ".join(folded.split())


def _is_pay(lower: str) -> bool:
    return bool(_COMP_LABEL.search(lower) or _AMBIGUOUS_PAY_WORDS.search(_NOT_PAY_PHRASE.sub(" ", lower)))


def is_pay_label(label: str) -> bool:
    """True when a question asks for pay in any form (salary, bonus, equity, a rate)."""
    text = normalise_label(label)
    return bool(_is_pay(text.lower()) or _EXTRA_PAY.search(text) or _OTHER_PAY.search(text))


_SECRET = re.compile(r"\b(?:passwords?|passcodes?|passphrases?|pin(?: code| number)?|otp|2fa|(?:verification|security|one-?time|access|login) codes?)\b", _ICASE)


def asks_for_secret(text: str) -> bool:
    """True when a text asks for a password, a sign-in code or an identity, bank or tax number."""
    plain = normalise_label(text)
    return bool(_SECRET.search(plain) or any(p.search(plain) for p in _SENSITIVE))


def is_ai_use(text: str) -> bool:
    """True when a text is about the use of AI for this application."""
    return bool(_AI_USE.search(normalise_label(text)))


def is_withheld_label(label: str) -> bool:
    """True when a plan may not fill this question: pay, a sensitive identifier, or an answer that stays the applicant's."""
    text = normalise_label(label)
    return bool(
        is_pay_label(text) or any(p.search(text) for p in _SENSITIVE)
        or _APPLICANT_ONLY.search(text) or is_ai_use(text)
    )
