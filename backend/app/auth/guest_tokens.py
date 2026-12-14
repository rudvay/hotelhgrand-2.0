from datetime import datetime, timedelta, timezone

from flask import current_app
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from app.auth.decorators import _error_response as json_error

GUEST_BOOKING_TOKEN_SALT = "hotelhgrand-guest-booking-token-v1"
GUEST_BOOKING_TOKEN_PURPOSE = "guest_booking_access"
DEFAULT_GUEST_TOKEN_MIN_SECONDS = 7 * 24 * 60 * 60
DEFAULT_GUEST_TOKEN_POST_CHECKOUT_SECONDS = 7 * 24 * 60 * 60
DEFAULT_GUEST_TOKEN_MAX_LIFETIME_SECONDS = 90 * 24 * 60 * 60


def _get_guest_token_serializer() -> URLSafeTimedSerializer:
    secret_key = current_app.config.get("SECRET_KEY") or current_app.secret_key
    if not secret_key:
        raise RuntimeError("SECRET_KEY must be configured to sign guest booking tokens.")
    return URLSafeTimedSerializer(secret_key, salt=GUEST_BOOKING_TOKEN_SALT)


def _read_positive_int_config(key: str, default: int) -> int:
    raw = current_app.config.get(key)
    if raw is None:
        return default
    try:
        parsed = int(raw)
        return parsed if parsed >= 1 else default
    except (TypeError, ValueError):
        return default


def _compute_token_expiry(booking, issued_at: datetime) -> tuple[datetime, int]:
    """Derive booking-lifecycle expiry from check_out_at while respecting configurable lifetime cap."""
    explicit_max_age = current_app.config.get("GUEST_BOOKING_TOKEN_MAX_AGE_SECONDS")
    if explicit_max_age is not None:
        try:
            max_age_sec = max(1, int(explicit_max_age))
            return issued_at + timedelta(seconds=max_age_sec), max_age_sec
        except (TypeError, ValueError):
            pass

    max_lifetime_sec = _read_positive_int_config(
        "GUEST_BOOKING_TOKEN_MAX_LIFETIME_SECONDS",
        DEFAULT_GUEST_TOKEN_MAX_LIFETIME_SECONDS,
    )
    post_checkout_sec = _read_positive_int_config(
        "GUEST_BOOKING_TOKEN_POST_CHECKOUT_SECONDS",
        DEFAULT_GUEST_TOKEN_POST_CHECKOUT_SECONDS,
    )
    min_floor_sec = min(DEFAULT_GUEST_TOKEN_MIN_SECONDS, max_lifetime_sec)

    target_exp = issued_at + timedelta(seconds=min_floor_sec)
    check_out_at = getattr(booking, "check_out_at", None)
    if isinstance(check_out_at, datetime):
        co_utc = (
            check_out_at.replace(tzinfo=timezone.utc)
            if check_out_at.tzinfo is None
            else check_out_at.astimezone(timezone.utc)
        )
        schedule_exp = co_utc + timedelta(seconds=post_checkout_sec)
        if schedule_exp > target_exp:
            target_exp = schedule_exp

    max_cap_dt = issued_at + timedelta(seconds=max_lifetime_sec)
    expires_at = min(target_exp, max_cap_dt)
    lifetime_sec = max(1, int((expires_at - issued_at).total_seconds()))
    return expires_at, lifetime_sec


def _get_verification_ceiling_seconds() -> int:
    explicit_max_age = current_app.config.get("GUEST_BOOKING_TOKEN_MAX_AGE_SECONDS")
    if explicit_max_age is not None:
        try:
            return max(1, int(explicit_max_age))
        except (TypeError, ValueError):
            pass
    return _read_positive_int_config(
        "GUEST_BOOKING_TOKEN_MAX_LIFETIME_SECONDS",
        DEFAULT_GUEST_TOKEN_MAX_LIFETIME_SECONDS,
    )


def normalize_guest_token_datetime(dt: datetime) -> datetime:
    """Normalize a datetime to UTC with zeroed microseconds for consistent DB storage/comparison."""
    if dt.tzinfo is None or dt.utcoffset() is None:
        utc_dt = dt.replace(tzinfo=timezone.utc)
    else:
        utc_dt = dt.astimezone(timezone.utc)
    return utc_dt.replace(microsecond=0)


def compute_guest_booking_token_expiry(
    booking,
    *,
    issued_at: datetime | None = None,
) -> datetime:
    """Compute the original booking-scoped guest token expiration boundary in UTC."""
    resolved_issued = (
        normalize_guest_token_datetime(issued_at)
        if issued_at is not None
        else datetime.now(timezone.utc)
    )
    expires_at, _ = _compute_token_expiry(booking, resolved_issued)
    return normalize_guest_token_datetime(expires_at)


def is_guest_token_access_expired(
    expires_at: datetime,
    *,
    reference_time: datetime | None = None,
) -> bool:
    """Return True when the original guest token access window has elapsed."""
    now_utc = (
        normalize_guest_token_datetime(reference_time)
        if reference_time is not None
        else datetime.now(timezone.utc)
    )
    exp_utc = normalize_guest_token_datetime(expires_at)
    return now_utc.timestamp() > float(int(exp_utc.timestamp()))


def create_guest_booking_token(
    booking,
    *,
    expires_at_override: datetime | None = None,
) -> tuple[str, datetime]:
    """Sign a booking-scoped capability token covering the booking schedule cleanly."""
    if expires_at_override is not None:
        expires_at = normalize_guest_token_datetime(expires_at_override)
    else:
        issued_at = datetime.now(timezone.utc)
        raw_expires_at, _ = _compute_token_expiry(booking, issued_at)
        expires_at = normalize_guest_token_datetime(raw_expires_at)
    serializer = _get_guest_token_serializer()
    token = serializer.dumps(
        {
            "purpose": GUEST_BOOKING_TOKEN_PURPOSE,
            "booking_id": int(booking.id),
            "booking_reference": str(booking.booking_reference),
            "exp": int(expires_at.timestamp()),
        }
    )
    return token, expires_at


def verify_guest_booking_token(
    raw_token: str | None,
    expected_booking_reference: str,
) -> tuple[dict | None, tuple | None]:
    """Validate signature, expiry, purpose, and exact booking scope of a guest token."""
    if not isinstance(raw_token, str) or not raw_token.strip():
        return None, json_error(
            "guest_token_required",
            "A valid guest booking access token is required.",
            401,
        )

    cleaned_token = raw_token.strip()
    max_age = _get_verification_ceiling_seconds()
    serializer = _get_guest_token_serializer()

    try:
        claims = serializer.loads(cleaned_token, max_age=max_age)
    except SignatureExpired:
        return None, json_error(
            "guest_token_expired",
            "Guest booking access token has expired.",
            401,
        )
    except BadSignature:
        return None, json_error(
            "invalid_guest_token",
            "Invalid guest booking access token.",
            401,
        )

    if not isinstance(claims, dict):
        return None, json_error(
            "invalid_guest_token",
            "Invalid guest booking access token payload.",
            401,
        )

    if claims.get("purpose") != GUEST_BOOKING_TOKEN_PURPOSE:
        return None, json_error(
            "invalid_guest_token",
            "Invalid guest booking access token purpose.",
            401,
        )

    booking_id = claims.get("booking_id")
    token_ref = claims.get("booking_reference")
    exp_ts = claims.get("exp")

    if (
        isinstance(booking_id, bool)
        or not isinstance(booking_id, int)
        or booking_id < 1
        or not isinstance(token_ref, str)
        or not token_ref.strip()
        or isinstance(exp_ts, bool)
        or not isinstance(exp_ts, (int, float))
    ):
        return None, json_error(
            "invalid_guest_token",
            "Invalid guest booking access token claims.",
            401,
        )

    if datetime.now(timezone.utc).timestamp() > float(exp_ts):
        return None, json_error(
            "guest_token_expired",
            "Guest booking access token has expired.",
            401,
        )

    normalized_expected = expected_booking_reference.strip().upper()
    if token_ref.strip().upper() != normalized_expected:
        return None, json_error(
            "forbidden",
            "Guest token is not valid for this booking.",
            403,
        )

    return claims, None
