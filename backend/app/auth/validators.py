import re

MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 128

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_PHONE_ALLOWED_RE = re.compile(r"^[+\d][\d\s\-()]{5,19}$")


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


def validate_phone(value: object, *, required: bool = True) -> tuple[str | None, str | None]:
    """Validate a phone number string."""
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            return None, "Phone number is required."
        return None, None

    if not isinstance(value, str):
        return None, "Please provide a valid phone number."

    cleaned = value.strip()
    digits_only = re.sub(r"\D", "", cleaned)
    if len(cleaned) > 20 or not _PHONE_ALLOWED_RE.match(cleaned) or not (7 <= len(digits_only) <= 15):
        return None, "Please provide a valid phone number."
    return cleaned, None


def validate_password(value: object) -> str | None:
    """Validate password length bounds; returns an error message or None."""
    if not isinstance(value, str) or not value:
        return "Password is required."
    if len(value) < MIN_PASSWORD_LENGTH:
        return f"Password must be at least {MIN_PASSWORD_LENGTH} characters long."
    if len(value) > MAX_PASSWORD_LENGTH:
        return f"Password must not exceed {MAX_PASSWORD_LENGTH} characters."
    return None
