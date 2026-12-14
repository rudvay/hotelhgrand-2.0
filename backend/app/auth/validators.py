import re

import phonenumbers
from phonenumbers import NumberParseException, PhoneNumberFormat

MIN_PASSWORD_LENGTH = 10
MAX_PASSWORD_LENGTH = 128
DEFAULT_PHONE_COUNTRY = "IN"

_COMMON_WEAK_PASSWORDS: frozenset[str] = frozenset(
    {
        "password",
        "password1",
        "password12",
        "password123",
        "password1234",
        "password!1",
        "password@1",
        "passw0rd12",
        "p@ssword123",
        "qwertyuiop",
        "qwerty1234",
        "qwerty12345",
        "asdfghjkl1",
        "letmein123",
        "welcome123",
        "admin12345",
        "changeme12",
        "changeme123",
        "iloveyou12",
        "iloveyou123",
        "trustno123",
        "abc1234567",
        "abcd123456",
        "hotelhgrand",
        "hotelhgrand1",
        "hotel12345",
        "0123456789",
        "1234567890",
        "9876543210",
    }
)

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_PHONE_ALLOWED_RE = re.compile(r"^[+\d][\d\s\-()]{3,24}$")
_PHONE_SEPARATORS_RE = re.compile(r"[\s\-()]+")
_AMBIGUOUS_091_RE = re.compile(r"^091\d{6,}$")
_AMBIGUOUS_091_MOBILE_RE = re.compile(r"^091[6-9]\d{9}$")
_ASCII_LETTER_RE = re.compile(r"[A-Za-z]")


def _is_ambiguous_091_phone(cleaned_phone: str, region: str | None) -> bool:
    """Detect unprefixed 091... inputs even when separated by spaces, hyphens, or parentheses."""
    if cleaned_phone.startswith("+"):
        return False
    compact = _PHONE_SEPARATORS_RE.sub("", cleaned_phone)
    return bool(
        (region in (None, "IN") and _AMBIGUOUS_091_RE.match(compact))
        or _AMBIGUOUS_091_MOBILE_RE.match(compact)
    )

AMBIGUOUS_091_PHONE_ERROR = (
    "Phone numbers starting with '091' are ambiguous. "
    "Please enter +91 followed by your number, or select your country and enter the local number."
)
MISSING_PHONE_COUNTRY_ERROR = (
    "Please include an international calling code (e.g. +91) or select a phone country."
)


def normalize_email(value: object) -> str:
    """Normalize an email string by stripping whitespace and lowercasing."""
    if not isinstance(value, str):
        return ""
    return value.strip().lower()


def validate_email(value: object) -> tuple[str | None, str | None]:
    """Validate and normalize an email address."""
    email = normalize_email(value)
    if not email:
        return None, "Email is required."
    if len(email) > 255 or not _EMAIL_RE.match(email):
        return None, "Please provide a valid email address."
    return email, None


def validate_full_name(value: object) -> tuple[str | None, str | None]:
    """Validate a non-empty user full name."""
    if not isinstance(value, str) or not value.strip():
        return None, "Full name is required."
    cleaned = value.strip()
    if len(cleaned) > 120:
        return None, "Full name must not exceed 120 characters."
    return cleaned, None


def normalize_phone_country(value: object) -> tuple[str | None, str | None]:
    """Validate an optional ISO 3166-1 alpha-2 country code for phone parsing."""
    if value is None:
        return None, None
    if not isinstance(value, str):
        return None, "Please select a valid phone country."
    cleaned = value.strip().upper()
    if not cleaned:
        return None, None
    if cleaned not in phonenumbers.SUPPORTED_REGIONS:
        return None, "Please select a valid phone country."
    return cleaned, None


def parse_and_normalize_phone(
    value: object,
    *,
    phone_country: object = None,
    required: bool = True,
) -> tuple[str | None, str | None]:
    """Parse, validate via phonenumbers, and normalize a phone number to strict E.164."""
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            return None, "Phone number is required."
        return None, None

    if not isinstance(value, str):
        return None, "Please provide a valid phone number."

    region, country_err = normalize_phone_country(phone_country)
    if country_err is not None:
        return None, country_err

    cleaned = value.strip()
    if (
        len(cleaned) > 25
        or _ASCII_LETTER_RE.search(cleaned)
        or not _PHONE_ALLOWED_RE.match(cleaned)
    ):
        return None, "Please provide a valid phone number."

    if not cleaned.startswith("+"):
        if _is_ambiguous_091_phone(cleaned, region):
            return None, AMBIGUOUS_091_PHONE_ERROR
        if region is None:
            return None, MISSING_PHONE_COUNTRY_ERROR

    try:
        parsed = phonenumbers.parse(cleaned, region)
    except NumberParseException:
        return None, "Please provide a valid phone number."

    if not phonenumbers.is_valid_number(parsed):
        return None, "Please provide a valid phone number."

    e164 = phonenumbers.format_number(parsed, PhoneNumberFormat.E164)
    if len(e164) > 20:
        return None, "Please provide a valid phone number."
    return e164, None


def validate_phone(
    value: object,
    *,
    phone_country: object = None,
    required: bool = True,
) -> tuple[str | None, str | None]:
    """Validate and canonicalize a phone number into E.164 format."""
    return parse_and_normalize_phone(value, phone_country=phone_country, required=required)


def parse_legacy_phone_strict(
    raw_phone: str | None,
    *,
    default_region: str | None = None,
) -> tuple[str | None, str]:
    """Strictly parse a stored legacy phone string without silently inventing country context."""
    if raw_phone is None or not str(raw_phone).strip():
        return None, "empty"

    cleaned = str(raw_phone).strip()
    if len(cleaned) > 25 or _ASCII_LETTER_RE.search(cleaned) or not _PHONE_ALLOWED_RE.match(cleaned):
        return None, "invalid"

    if not cleaned.startswith("+"):
        if _is_ambiguous_091_phone(cleaned, default_region):
            return None, "ambiguous_091"
        if default_region is None:
            return None, "unprefixed_no_country"

    try:
        parsed = phonenumbers.parse(cleaned, default_region)
    except NumberParseException:
        return None, "invalid"

    if not phonenumbers.is_valid_number(parsed):
        return None, "invalid"

    e164 = phonenumbers.format_number(parsed, PhoneNumberFormat.E164)
    if len(e164) > 20:
        return None, "invalid"
    return e164, "ok"


def mask_phone_for_audit(raw_phone: str | None) -> str:
    """Return an anonymized phone descriptor without exposing full PII digits."""
    if raw_phone is None or not str(raw_phone).strip():
        return "<empty>"
    cleaned = str(raw_phone).strip()
    digits = re.sub(r"\D", "", cleaned)
    tail = digits[-2:] if len(digits) >= 2 else "*" * len(digits)
    prefix = "+..." if cleaned.startswith("+") else "unprefixed"
    return f"[{prefix} len={len(cleaned)} digits={len(digits)} ends=**{tail}]"


def extract_phone_search_e164_candidates(search_term: str) -> list[str]:
    """Return strict canonical E.164 search candidates without unsafe short-suffix matching."""
    cleaned = search_term.strip()
    if not cleaned or _ASCII_LETTER_RE.search(cleaned):
        return []

    candidates: list[str] = []
    if cleaned.startswith("+"):
        e164, err = parse_and_normalize_phone(cleaned, phone_country=None, required=True)
        if err is None and e164 is not None:
            candidates.append(e164)
        return candidates

    # For staff search only: if user typed a full valid Indian national number (10+ digits),
    # also resolve its IN E.164 so canonical records can be found without prefixing '+91'.
    digits = re.sub(r"\D", "", cleaned)
    if len(digits) >= 10 and not _is_ambiguous_091_phone(cleaned, DEFAULT_PHONE_COUNTRY):
        in_e164, err = parse_and_normalize_phone(
            cleaned,
            phone_country=DEFAULT_PHONE_COUNTRY,
            required=True,
        )
        if err is None and in_e164 is not None and in_e164 not in candidates:
            candidates.append(in_e164)
    return candidates


def build_legacy_exact_phone_candidates(canonical_e164: str) -> list[str]:
    """Return bounded exact '+'-prefixed formatting candidates for unbackfilled legacy lookups.

    Never infers country codes for unprefixed strings and never generates short suffixes.
    """
    try:
        parsed = phonenumbers.parse(canonical_e164, None)
    except NumberParseException:
        return [canonical_e164] if len(canonical_e164) <= 20 else []

    cc = str(parsed.country_code)
    nsn = phonenumbers.national_significant_number(parsed)
    candidates: list[str] = [
        canonical_e164,
        f"+{cc} {nsn}",
        f"+{cc}-{nsn}",
    ]
    if cc == "91" and len(nsn) == 10:
        candidates.extend(
            [
                f"+91 {nsn[:5]} {nsn[5:]}",
                f"+91-{nsn[:5]}-{nsn[5:]}",
                f"+91 {nsn[:2]} {nsn[2:]}",
                f"+91-{nsn[:2]}-{nsn[2:]}",
                f"+91 {nsn[:3]} {nsn[3:6]} {nsn[6:]}",
                f"+91-{nsn[:3]}-{nsn[3:6]}-{nsn[6:]}",
                f"+91-{nsn[:4]}-{nsn[4:]}",
                f"+91 {nsn[:4]} {nsn[4:]}",
                f"+91 ({nsn[:3]}) {nsn[3:6]}-{nsn[6:]}",
            ]
        )
    elif cc == "1" and len(nsn) == 10:
        candidates.extend(
            [
                f"+1 {nsn[:3]} {nsn[3:6]} {nsn[6:]}",
                f"+1-{nsn[:3]}-{nsn[3:6]}-{nsn[6:]}",
                f"+1 ({nsn[:3]}) {nsn[3:6]}-{nsn[6:]}",
            ]
        )

    deduped: list[str] = []
    for item in candidates:
        if len(item) <= 20 and item not in deduped:
            deduped.append(item)
    return deduped


def validate_password(value: object) -> str | None:
    """Validate password strength policy without arbitrary character-class rules.

    Policy:
    - Non-empty string between 10 and 128 characters, not whitespace-only.
    - Rejects common/breached passwords, all-digit passwords, repeated single/low-variety
      characters (< 4 unique characters), and trivial ascending/descending sequences.
    """
    if not isinstance(value, str) or not value:
        return "Password is required."
    if not value.strip():
        return "Password cannot be blank or whitespace only."
    if len(value) < MIN_PASSWORD_LENGTH:
        return f"Password must be at least {MIN_PASSWORD_LENGTH} characters long."
    if len(value) > MAX_PASSWORD_LENGTH:
        return f"Password must not exceed {MAX_PASSWORD_LENGTH} characters."

    lowered = value.strip().lower()
    if lowered in _COMMON_WEAK_PASSWORDS:
        return "Please choose a stronger, less common password."
    if value.isdigit():
        return "Password cannot consist solely of digits."
    if len(set(value)) < 4:
        return "Please choose a stronger password with more varied characters."
    if lowered in "0123456789abcdefghijklmnopqrstuvwxyz" or lowered in "zyxwvutsrqponmlkjihgfedcba9876543210":
        return "Please avoid sequential character patterns in your password."
    return None
