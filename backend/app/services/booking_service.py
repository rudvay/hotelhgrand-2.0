import hashlib
import json
import re
import uuid
from datetime import date, datetime, time, timedelta, timezone

from flask import current_app
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import selectinload

import app.services.availability as avail_svc
from app.services.notification_service import notify_booking_cancelled, notify_booking_created
from app.auth.decorators import _error_response as json_error
from app.auth.guest_tokens import (
    compute_guest_booking_token_expiry,
    is_guest_token_access_expired,
)
from app.auth.validators import (
    build_legacy_exact_phone_candidates,
    normalize_email,
    parse_and_normalize_phone,
    parse_legacy_phone_strict,
    validate_email,
    validate_full_name,
    validate_phone,
)
from app.extensions import db
from app.models import (
    Booking,
    BookingIdempotencyRecord,
    Branch,
    DashboardNotification,
    Room,
    RoomCategory,
    User,
)

PROPERTY_TIMEZONE = timezone(timedelta(hours=5, minutes=30))
EDITABLE_BOOKING_STATUSES = ("pending", "confirmed")
MAX_SPECIAL_REQUESTS_LENGTH = 1000
DEFAULT_UNPAID_BOOKING_GRACE_MINUTES = 30
DEFAULT_PUBLIC_BOOKING_PAST_CHECKIN_GRACE_SECONDS = 0
_UUID_V4_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
)
GUEST_CONTACT_UNAVAILABLE_MESSAGE = (
    "Unable to proceed with the provided contact details. "
    "Please verify your name, email address, and phone number or contact the hotel front desk."
)


def validate_idempotency_key_header(raw_key: str | None) -> tuple[str | None, tuple | None]:
    """Validate an explicit Idempotency-Key header strictly as a lowercase RFC 4122 UUID v4."""
    if not isinstance(raw_key, str) or not raw_key.strip():
        return None, json_error(
            "validation_error",
            "Idempotency-Key header cannot be empty.",
            400,
        )
    normalized = raw_key.strip().lower()
    if not _UUID_V4_RE.match(normalized):
        return None, json_error(
            "validation_error",
            "Idempotency-Key header must be a valid UUID v4.",
            400,
        )
    return normalized, None


def _serialize_booking_hash_payload(
    *,
    branch_id: int,
    room_id: int,
    booking_type: str,
    booking_source: str,
    check_in_at: datetime,
    check_out_at: datetime,
    guest_count: int,
    full_name: str,
    email: str,
    phone: str,
    special_requests: str | None,
) -> str:
    canonical = {
        "booking_source": str(booking_source),
        "booking_type": str(booking_type),
        "branch_id": int(branch_id),
        "check_in_at": _normalize_utc(check_in_at).isoformat(),
        "check_out_at": _normalize_utc(check_out_at).isoformat(),
        "email": str(email),
        "full_name": str(full_name),
        "guest_count": int(guest_count),
        "phone": str(phone),
        "room_id": int(room_id),
        "special_requests": special_requests,
    }
    encoded = json.dumps(
        canonical,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def compute_public_booking_legacy_request_hash(
    *,
    branch_id: int,
    room_id: int,
    booking_type: str,
    booking_source: str,
    check_in_at: datetime,
    check_out_at: datetime,
    guest_count: int,
    full_name: str,
    email: str,
    phone: str,
    special_requests: str | None,
) -> str:
    """Compute legacy pre-normalization SHA-256 fingerprint using raw-trimmed phone text."""
    return _serialize_booking_hash_payload(
        branch_id=branch_id,
        room_id=room_id,
        booking_type=booking_type,
        booking_source=booking_source,
        check_in_at=check_in_at,
        check_out_at=check_out_at,
        guest_count=guest_count,
        full_name=full_name,
        email=email,
        phone=str(phone).strip(),
        special_requests=special_requests,
    )


def compute_public_booking_request_hash(
    *,
    branch_id: int,
    room_id: int,
    booking_type: str,
    booking_source: str,
    check_in_at: datetime,
    check_out_at: datetime,
    guest_count: int,
    full_name: str,
    email: str,
    phone: str,
    special_requests: str | None,
    phone_country: str | None = None,
) -> str:
    """Compute a deterministic SHA-256 fingerprint over semantic public booking fields (canonical E.164)."""
    canonical_phone, phone_err = parse_and_normalize_phone(
        phone,
        phone_country=phone_country,
        required=True,
    )
    hashed_phone = canonical_phone if phone_err is None and canonical_phone is not None else str(phone).strip()
    return _serialize_booking_hash_payload(
        branch_id=branch_id,
        room_id=room_id,
        booking_type=booking_type,
        booking_source=booking_source,
        check_in_at=check_in_at,
        check_out_at=check_out_at,
        guest_count=guest_count,
        full_name=full_name,
        email=email,
        phone=hashed_phone,
        special_requests=special_requests,
    )


def compute_public_category_booking_request_hash(
    *,
    branch_id: int,
    category_id: int,
    is_ac: bool | None,
    booking_type: str,
    booking_source: str,
    check_in_at: datetime,
    check_out_at: datetime,
    guest_count: int,
    full_name: str,
    email: str,
    phone: str,
    special_requests: str | None,
    phone_country: str | None = None,
) -> str:
    """Compute a deterministic SHA-256 fingerprint over semantic category-booking fields."""
    canonical_phone, phone_err = parse_and_normalize_phone(
        phone,
        phone_country=phone_country,
        required=True,
    )
    hashed_phone = canonical_phone if phone_err is None and canonical_phone is not None else str(phone).strip()
    canonical = {
        "booking_source": str(booking_source),
        "booking_type": str(booking_type),
        "branch_id": int(branch_id),
        "category_id": int(category_id),
        "check_in_at": _normalize_utc(check_in_at).isoformat(),
        "check_out_at": _normalize_utc(check_out_at).isoformat(),
        "email": str(email),
        "full_name": str(full_name),
        "guest_count": int(guest_count),
        "is_ac": is_ac if isinstance(is_ac, bool) else None,
        "mode": "category",
        "phone": str(hashed_phone),
        "special_requests": special_requests,
    }
    encoded = json.dumps(
        canonical,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _load_booking_with_public_relations(booking_id: int) -> Booking:
    return db.session.execute(
        db.select(Booking)
        .options(
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.branch),
            selectinload(Booking.customer),
            selectinload(Booking.payments),
        )
        .where(Booking.id == booking_id)
    ).scalar_one()


def resolve_public_booking_idempotency_replay(
    idempotency_key: str,
    request_hash: str,
    *,
    compatible_request_hashes: tuple[str, ...] = (),
    release_transaction_before_load: bool = False,
) -> tuple[Booking | None, datetime | None, tuple | None]:
    """Check whether an idempotency key already maps to a committed booking.

    Returns (booking, original_token_expires_at, error_response).
    Accepts primary canonical request_hash plus any explicitly permitted legacy v1 hashes
    for transition compatibility, never exposes original booking details on mismatch, and
    never renews expired guest access windows.
    """
    record = db.session.execute(
        db.select(BookingIdempotencyRecord).where(
            BookingIdempotencyRecord.idempotency_key == idempotency_key
        )
    ).scalar_one_or_none()
    if record is None:
        return None, None, None

    acceptable_hashes = {request_hash, *(h for h in compatible_request_hashes if h)}
    if record.request_hash not in acceptable_hashes:
        if release_transaction_before_load:
            db.session.rollback()
        return (
            None,
            None,
            json_error(
                "idempotency_payload_mismatch",
                "This Idempotency-Key was already used for a different booking request. Please start a new booking attempt.",
                409,
            ),
        )

    if is_guest_token_access_expired(record.token_expires_at):
        if release_transaction_before_load:
            db.session.rollback()
        return (
            None,
            None,
            json_error(
                "idempotency_recovery_expired",
                "The recovery access window for this booking has expired. Please contact the hotel front desk with your booking reference.",
                410,
            ),
        )

    target_booking_id = record.booking_id
    original_token_expires_at = record.token_expires_at
    if release_transaction_before_load:
        db.session.rollback()

    booking = _load_booking_with_public_relations(target_booking_id)
    return booking, original_token_expires_at, None


def generate_booking_reference() -> str:
    """Generate a unique booking reference string."""
    return f"HGR-{uuid.uuid4().hex[:12].upper()}"


def validate_special_requests(value) -> tuple[str | None, tuple | None]:
    """Validate and normalize optional booking special_requests (max 1000 chars)."""
    if value is None:
        return None, None
    if not isinstance(value, str):
        return None, json_error("validation_error", "special_requests must be a string.", 400)
    cleaned = value.strip()
    if not cleaned:
        return None, None
    if len(cleaned) > MAX_SPECIAL_REQUESTS_LENGTH:
        return None, json_error(
            "validation_error",
            f"special_requests must not exceed {MAX_SPECIAL_REQUESTS_LENGTH} characters.",
            400,
        )
    return cleaned, None


def _pick_alias_field(payload: dict, primary_key: str, alias_key: str, label: str):
    has_primary = primary_key in payload and payload.get(primary_key) is not None
    has_alias = alias_key in payload and payload.get(alias_key) is not None
    if has_primary and has_alias:
        primary_val = payload.get(primary_key)
        alias_val = payload.get(alias_key)
        if str(primary_val).strip() != str(alias_val).strip():
            return None, json_error(
                "validation_error",
                f"Conflicting values provided for {primary_key} and {alias_key}.",
                400,
            )
        return primary_val, None
    return (payload.get(primary_key) if has_primary else payload.get(alias_key)), None


def validate_guest_contact_with_raw(
    payload: dict,
) -> tuple[tuple[str, str, str, str] | None, tuple | None]:
    """Validate required guest full name, email, and E.164 phone, returning raw trimmed phone too."""
    raw_name, err = _pick_alias_field(payload, "full_name", "guest_name", "full_name")
    if err is not None:
        return None, err
    full_name, name_err = validate_full_name(raw_name)
    if name_err:
        return None, json_error("validation_error", name_err, 400)

    raw_email, err = _pick_alias_field(payload, "email", "guest_email", "email")
    if err is not None:
        return None, err
    email, email_err = validate_email(raw_email)
    if email_err:
        return None, json_error("validation_error", email_err, 400)

    raw_phone, err = _pick_alias_field(payload, "phone", "guest_phone", "phone")
    if err is not None:
        return None, err
    raw_country, country_alias_err = _pick_alias_field(
        payload, "phone_country", "guest_phone_country", "phone_country"
    )
    if country_alias_err is not None:
        return None, country_alias_err

    canonical_phone, phone_err = validate_phone(
        raw_phone,
        phone_country=raw_country,
        required=True,
    )
    if phone_err:
        return None, json_error("validation_error", phone_err, 400)

    raw_trimmed_phone = raw_phone.strip() if isinstance(raw_phone, str) else canonical_phone
    return (full_name, email, canonical_phone, raw_trimmed_phone), None


def validate_guest_contact(payload: dict) -> tuple[tuple[str, str, str] | None, tuple | None]:
    """Validate required guest full name, email, and canonical E.164 phone."""
    parsed, err = validate_guest_contact_with_raw(payload)
    if err is not None or parsed is None:
        return None, err
    full_name, email, canonical_phone, _ = parsed
    return (full_name, email, canonical_phone), None


def get_public_booking_past_checkin_grace_seconds() -> int:
    """Resolve allowed clock-skew grace window in seconds when validating check_in_at >= now."""
    raw = current_app.config.get(
        "PUBLIC_BOOKING_PAST_CHECKIN_GRACE_SECONDS",
        DEFAULT_PUBLIC_BOOKING_PAST_CHECKIN_GRACE_SECONDS,
    )
    try:
        parsed = int(raw)
        return parsed if parsed >= 0 else DEFAULT_PUBLIC_BOOKING_PAST_CHECKIN_GRACE_SECONDS
    except (TypeError, ValueError):
        return DEFAULT_PUBLIC_BOOKING_PAST_CHECKIN_GRACE_SECONDS


def validate_public_check_in_not_past(
    check_in_at: datetime,
    *,
    reference_time: datetime | None = None,
) -> tuple | None:
    """Reject public guest availability or booking check-in timestamps earlier than current server time."""
    if reference_time is not None:
        ref_utc = _normalize_utc(reference_time)
    else:
        ref_utc = datetime.now(timezone.utc)
    grace_seconds = get_public_booking_past_checkin_grace_seconds()
    check_in_utc = _normalize_utc(check_in_at)
    if check_in_utc < (ref_utc - timedelta(seconds=grace_seconds)):
        return json_error(
            "check_in_in_past",
            "Check-in date and time cannot be in the past. Please select a current or future time (Asia/Kolkata IST).",
            400,
        )
    return None


def parse_public_booking_schedule(
    payload: dict,
    booking_type: str,
    *,
    validate_not_past: bool = True,
) -> tuple[datetime | None, datetime | None, tuple | None]:
    """Parse either ISO check_in_at/check_out_at or property-local booking_date/start_time/duration."""
    has_iso = payload.get("check_in_at") is not None or payload.get("check_out_at") is not None
    raw_duration = payload.get("duration") if payload.get("duration") is not None else payload.get("duration_units")
    has_parts = (
        payload.get("booking_date") is not None
        or payload.get("start_time") is not None
        or raw_duration is not None
    )

    if has_iso and has_parts:
        return None, None, json_error(
            "validation_error",
            "Provide either check_in_at and check_out_at, or booking_date, start_time, and duration.",
            400,
        )

    if has_iso or not has_parts:
        check_in_at, ci_err = avail_svc.parse_utc_datetime(payload.get("check_in_at"), "check_in_at")
        if ci_err is not None:
            return None, None, ci_err
        check_out_at, co_err = avail_svc.parse_utc_datetime(payload.get("check_out_at"), "check_out_at")
        if co_err is not None:
            return None, None, co_err
        if validate_not_past:
            past_err = validate_public_check_in_not_past(check_in_at)
            if past_err is not None:
                return None, None, past_err
        return check_in_at, check_out_at, None

    raw_date = payload.get("booking_date")
    raw_time = payload.get("start_time")
    if not isinstance(raw_date, str) or not raw_date.strip():
        return None, None, json_error("validation_error", "booking_date is required.", 400)
    if not isinstance(raw_time, str) or not raw_time.strip():
        return None, None, json_error("validation_error", "start_time is required.", 400)

    try:
        parsed_date = date.fromisoformat(raw_date.strip())
    except ValueError:
        return None, None, json_error(
            "validation_error",
            "booking_date must be a valid YYYY-MM-DD date.",
            400,
        )

    time_text = raw_time.strip()
    if len(time_text) == 5:
        time_text = f"{time_text}:00"
    try:
        parsed_time = time.fromisoformat(time_text)
    except ValueError:
        return None, None, json_error(
            "validation_error",
            "start_time must be a valid HH:MM time.",
            400,
        )
    if parsed_time.tzinfo is not None:
        return None, None, json_error(
            "validation_error",
            "start_time must be a local HH:MM time without timezone offset.",
            400,
        )

    from app.routes.helpers import parse_int

    duration_field = "duration" if payload.get("duration") is not None else "duration_units"
    duration_units, dur_err = parse_int(raw_duration, duration_field, required=True, minimum=1)
    if dur_err is not None:
        return None, None, dur_err

    local_start = datetime.combine(parsed_date, parsed_time).replace(tzinfo=PROPERTY_TIMEZONE)
    check_in_at = local_start.astimezone(timezone.utc)
    if booking_type == "hourly":
        check_out_at = check_in_at + timedelta(hours=duration_units)
    else:
        check_out_at = check_in_at + timedelta(days=duration_units)
    if validate_not_past:
        past_err = validate_public_check_in_not_past(check_in_at)
        if past_err is not None:
            return None, None, past_err
    return check_in_at, check_out_at, None


def _reject_guest_contact(
    reason_code: str,
    *,
    branch_id: int | None = None,
    room_id: int | None = None,
) -> tuple[None, tuple]:
    """Log safe non-PII diagnostics and return a uniform non-enumerating 409 response."""
    current_app.logger.warning(
        "Public guest booking contact rejected: reason=%s branch_id=%s room_id=%s",
        reason_code,
        branch_id,
        room_id,
    )
    return None, json_error(
        "guest_contact_unavailable",
        GUEST_CONTACT_UNAVAILABLE_MESSAGE,
        409,
    )


def find_users_matching_canonical_phone(
    canonical_phone: str,
    *,
    candidate_users: tuple[User | None, ...] = (),
    exclude_user_id: int | None = None,
) -> list[User]:
    """Find users matching canonical_phone via phone_e164 or strict legacy exact '+' parsing.

    Never performs short-suffix matching and never assumes India for unprefixed legacy rows.
    """
    matches_by_id: dict[int, User] = {}

    canonical_stmt = db.select(User).where(User.phone_e164 == canonical_phone)
    if exclude_user_id is not None:
        canonical_stmt = canonical_stmt.where(User.id != exclude_user_id)
    for user in db.session.execute(canonical_stmt).scalars().all():
        matches_by_id[user.id] = user

    exact_candidates = build_legacy_exact_phone_candidates(canonical_phone)
    if exact_candidates:
        legacy_stmt = db.select(User).where(
            or_(User.phone_e164.is_(None), User.phone_e164 == ""),
            User.phone.in_(exact_candidates),
        )
        if exclude_user_id is not None:
            legacy_stmt = legacy_stmt.where(User.id != exclude_user_id)
        for user in db.session.execute(legacy_stmt).scalars().all():
            parsed_legacy, reason = parse_legacy_phone_strict(user.phone, default_region=None)
            if reason == "ok" and parsed_legacy == canonical_phone:
                matches_by_id[user.id] = user

    for extra_user in candidate_users:
        if extra_user is None or (exclude_user_id is not None and extra_user.id == exclude_user_id):
            continue
        if extra_user.id in matches_by_id:
            continue
        if extra_user.phone_e164 == canonical_phone:
            matches_by_id[extra_user.id] = extra_user
            continue
        if (extra_user.phone_e164 is None or extra_user.phone_e164 == "") and extra_user.phone:
            parsed_legacy, reason = parse_legacy_phone_strict(extra_user.phone, default_region=None)
            if reason == "ok" and parsed_legacy == canonical_phone:
                matches_by_id[extra_user.id] = extra_user

    return list(matches_by_id.values())


def resolve_or_create_guest_customer(
    full_name: str,
    email: str,
    phone: str,
    *,
    phone_country: str | None = None,
    branch_id: int | None = None,
    room_id: int | None = None,
) -> tuple[User | None, tuple | None]:
    """Resolve an eligible customer or create a new passwordless guest record.

    Allows first-time and repeat public bookings as well as contact detail updates
    (new phone or new email) across any prior booking status, while protecting
    staff/inactive/password-protected accounts from unauthenticated public use.
    """
    normalized_email = normalize_email(email)
    if not normalized_email:
        return None, json_error("validation_error", "Email is required.", 400)

    canonical_phone, phone_err = parse_and_normalize_phone(
        phone,
        phone_country=phone_country,
        required=True,
    )
    if phone_err is not None or canonical_phone is None:
        return None, json_error("validation_error", phone_err or "Please provide a valid phone number.", 400)

    email_matches = (
        db.session.execute(
            db.select(User)
            .where(db.func.lower(db.func.trim(User.email)) == normalized_email)
            .order_by(User.id.asc())
        )
        .scalars()
        .all()
    )
    phone_matches = find_users_matching_canonical_phone(canonical_phone)

    all_matched: list[User] = []
    seen_ids: set[int] = set()
    for candidate in (*email_matches, *phone_matches):
        if candidate.id not in seen_ids:
            seen_ids.add(candidate.id)
            all_matched.append(candidate)

    for matched in all_matched:
        if matched.role != "customer":
            return _reject_guest_contact(
                "staff_account_match",
                branch_id=branch_id,
                room_id=room_id,
            )

    eligible_passwordless: list[User] = [
        u
        for u in all_matched
        if u.is_active and (u.password_hash is None or str(u.password_hash).strip() == "")
    ]

    if not eligible_passwordless and all_matched:
        if any(not u.is_active for u in all_matched):
            return _reject_guest_contact(
                "inactive_account_match",
                branch_id=branch_id,
                room_id=room_id,
            )
        return _reject_guest_contact(
            "password_protected_customer_match",
            branch_id=branch_id,
            room_id=room_id,
        )

    if eligible_passwordless:
        # Pick the primary matching passwordless customer record:
        # 1) Exact match on both email & phone if available
        # 2) Email match
        # 3) Phone match
        email_ids = {u.id for u in email_matches}
        phone_ids = {u.id for u in phone_matches}
        both_match = next(
            (u for u in eligible_passwordless if u.id in email_ids and u.id in phone_ids),
            None,
        )
        email_only = next((u for u in eligible_passwordless if u.id in email_ids), None)
        phone_only = next((u for u in eligible_passwordless if u.id in phone_ids), None)
        chosen = both_match or email_only or phone_only or eligible_passwordless[0]

        # Only persist contact updates when email or phone genuinely changed to a free value
        updated_contact = False
        if not phone_matches:
            chosen.phone = canonical_phone
            chosen.phone_e164 = canonical_phone
            updated_contact = True
        if not email_matches:
            chosen.email = normalized_email
            updated_contact = True
        if updated_contact:
            if chosen.password_hash == "":
                chosen.password_hash = None
            db.session.flush()
        return chosen, None

    guest_user = User(
        full_name=full_name,
        email=normalized_email,
        phone=canonical_phone,
        phone_e164=canonical_phone,
        role="customer",
        branch_id=None,
        password_hash=None,
        is_active=True,
    )
    db.session.add(guest_user)
    db.session.flush()
    return guest_user, None


def build_confirmed_booking_notification(
    booking: Booking,
    room: Room,
) -> DashboardNotification:
    """Create a branch-scoped unread dashboard notification for a newly confirmed online booking."""
    branch_code = room.branch.code if room.branch is not None else f"BR-{booking.branch_id}"
    stay_label = "Hourly stay" if booking.booking_type == "hourly" else "Full-day stay"
    unit_word = "hr" if booking.booking_type == "hourly" else "day"
    unit_suffix = "" if booking.duration_units == 1 else "s"

    title = f"New Online Booking Confirmed - Room {room.room_number}"[:160]
    message = (
        f"Booking {booking.booking_reference} confirmed for Room {room.room_number} "
        f"({branch_code}) · {stay_label} · {booking.duration_units} {unit_word}{unit_suffix}."
    )[:500]

    return DashboardNotification(
        branch_id=booking.branch_id,
        booking_id=booking.id,
        notification_type="guest_booking_confirmed",
        title=title,
        message=message,
        is_read=False,
    )


def _is_user_uniqueness_integrity_error(exc: IntegrityError) -> bool:
    """Identify IntegrityError originating from users email/phone/phone_e164 unique constraints."""
    orig = getattr(exc, "orig", None)
    pgcode = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    diag = getattr(orig, "diag", None)
    constraint_name = (getattr(diag, "constraint_name", None) or "").strip().lower()
    orig_args = getattr(orig, "args", None)
    if isinstance(orig_args, (tuple, list)) and orig_args and isinstance(orig_args[0], dict):
        pgcode = pgcode or orig_args[0].get("C")
        constraint_name = constraint_name or (orig_args[0].get("n") or "").strip().lower()
    user_constraints = frozenset(
        {"uq_users_phone_e164", "uq_users_phone", "ix_users_email", "uq_users_email_lower"}
    )

    if pgcode == "23505" and constraint_name:
        return constraint_name in user_constraints

    text_parts = [str(exc).lower()]
    if orig is not None:
        text_parts.append(str(orig).lower())
    if constraint_name:
        text_parts.append(constraint_name)
    combined = " ".join(text_parts)
    markers = (
        "uq_users_phone_e164",
        "uq_users_phone",
        "ix_users_email",
        "uq_users_email_lower",
        "users.phone_e164",
        "users.phone",
        "users.email",
    )
    return any(marker in combined for marker in markers)


def _persist_locked_booking_attempt(
    *,
    room: Room,
    booking_type: str,
    booking_source: str,
    check_in_at: datetime,
    check_out_at: datetime,
    guest_count: int,
    duration_units: int,
    unit_rate,
    total_amount,
    special_requests: str | None,
    status: str,
    resolve_customer_fn,
    guest_snapshot: tuple[str, str, str] | None,
    create_notification: bool,
    attempt: int,
    idempotency_key: str | None = None,
    request_hash: str | None = None,
    compatible_request_hashes: tuple[str, ...] = (),
    idempotency_meta: dict | None = None,
    pricing_result=None,
    post_flush_fn=None,
) -> tuple[Booking | None, tuple | None, bool]:
    """Persist Booking, notification, and idempotency record in the active room-locked transaction."""
    stage = "customer_resolve"
    try:
        target_customer_id, customer_err = resolve_customer_fn()
        if customer_err is not None:
            db.session.rollback()
            return None, customer_err, False

        stage = "booking_persist"
        booking = Booking(
            booking_reference=generate_booking_reference(),
            branch_id=room.branch_id,
            room_id=room.id,
            user_id=target_customer_id,
            booking_type=booking_type,
            booking_source=booking_source,
            status=status,
            check_in_at=check_in_at,
            check_out_at=check_out_at,
            guest_count=guest_count,
            duration_units=duration_units,
            unit_rate=unit_rate,
            total_amount=total_amount,
            pricing_rule_id=pricing_result.pricing_rule_id if pricing_result else None,
            pricing_mode=pricing_result.pricing_mode if pricing_result else booking_type,
            base_package_price=pricing_result.base_package_price if pricing_result else None,
            extra_person_count=pricing_result.extra_person_count if pricing_result else 0,
            extra_person_fee_total=(
                pricing_result.extra_person_fee_total
                if pricing_result
                else avail_svc.ZERO_MONEY
            ),
            pricing_snapshot=pricing_result.pricing_snapshot if pricing_result else None,
            special_requests=special_requests,
            guest_name=guest_snapshot[0] if guest_snapshot else None,
            guest_email=guest_snapshot[1] if guest_snapshot else None,
            guest_phone=guest_snapshot[2] if guest_snapshot else None,
        )
        db.session.add(booking)
        db.session.flush()

        if create_notification:
            if booking.booking_source == "online" and booking.status == "confirmed":
                existing_notif = db.session.execute(
                    db.select(DashboardNotification.id).where(
                        DashboardNotification.booking_id == booking.id
                    )
                ).scalar_one_or_none()
                if existing_notif is None:
                    notification = build_confirmed_booking_notification(booking, room)
                    db.session.add(notification)
            else:
                notify_booking_created(booking, room)

        if idempotency_key is not None and request_hash is not None:
            original_token_expires_at = compute_guest_booking_token_expiry(booking)
            idem_record = BookingIdempotencyRecord(
                idempotency_key=idempotency_key,
                request_hash=request_hash,
                booking_id=booking.id,
                token_expires_at=original_token_expires_at,
            )
            db.session.add(idem_record)
            if idempotency_meta is not None:
                idempotency_meta["idempotent_replay"] = False
                idempotency_meta["token_expires_at"] = original_token_expires_at

        if post_flush_fn is not None:
            hook_err = post_flush_fn(booking, room)
            if hook_err is not None:
                db.session.rollback()
                return None, hook_err, False

        db.session.commit()
        return _load_booking_with_public_relations(booking.id), None, False
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error creating public booking")
        return None, json_error("validation_error", "Provided booking details are invalid.", 400), False
    except IntegrityError as exc:
        db.session.rollback()
        if idempotency_key is not None and request_hash is not None:
            replay_booking, replay_exp, replay_err = resolve_public_booking_idempotency_replay(
                idempotency_key,
                request_hash,
                compatible_request_hashes=compatible_request_hashes,
            )
            if replay_err is not None:
                return None, replay_err, False
            if replay_booking is not None:
                if idempotency_meta is not None:
                    idempotency_meta["idempotent_replay"] = True
                    idempotency_meta["token_expires_at"] = replay_exp
                return replay_booking, None, False
        if (
            stage == "customer_resolve"
            and attempt < 2
            and _is_user_uniqueness_integrity_error(exc)
        ):
            # Full transaction rolled back & locks released above; retry on fresh snapshot.
            return None, None, True
        return None, json_error("conflict", "Could not create booking due to a conflict.", 409), False
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error during booking creation")
        return (
            None,
            json_error(
                "database_error",
                "A database error occurred while processing the booking request.",
                503,
            ),
            False,
        )


def execute_locked_booking_creation(
    *,
    room_id: int,
    supplied_branch_id: int | None,
    require_branch_match: bool,
    booking_type: str,
    booking_source: str,
    check_in_at: datetime,
    check_out_at: datetime,
    guest_count: int,
    special_requests: str | None,
    status: str,
    resolve_customer_fn,
    guest_snapshot: tuple[str, str, str] | None = None,
    create_notification: bool = False,
    caller_branch_manager_branch_id: int | None = None,
    lock_room_fn=None,
    idempotency_key: str | None = None,
    request_hash: str | None = None,
    compatible_request_hashes: tuple[str, ...] = (),
    idempotency_meta: dict | None = None,
    post_flush_fn=None,
) -> tuple[Booking | None, tuple | None]:
    """Shared transactional booking creation under Room -> Booking FOR UPDATE locking."""
    lock_fn = lock_room_fn or avail_svc.lock_room_for_update

    for attempt in range(3):
        try:
            # Close any prior unlocked read transaction so MySQL REPEATABLE READ begins
            # a fresh snapshot only after Room FOR UPDATE lock acquisition.
            db.session.rollback()

            # Strict Room -> Booking lock order serialized at Room row level
            room = lock_fn(room_id)
            if idempotency_key is not None and request_hash is not None:
                replay_booking, replay_exp, replay_err = resolve_public_booking_idempotency_replay(
                    idempotency_key,
                    request_hash,
                    compatible_request_hashes=compatible_request_hashes,
                    release_transaction_before_load=True,
                )
                if replay_err is not None:
                    return None, replay_err
                if replay_booking is not None:
                    if idempotency_meta is not None:
                        idempotency_meta["idempotent_replay"] = True
                        idempotency_meta["token_expires_at"] = replay_exp
                    return replay_booking, None

            if room is None:
                db.session.rollback()
                return None, json_error("room_not_found", "Room was not found.", 404)

            if (
                caller_branch_manager_branch_id is not None
                and room.branch_id != caller_branch_manager_branch_id
            ):
                db.session.rollback()
                return None, json_error("forbidden", "You do not have access to this branch.", 403)

            if supplied_branch_id is not None:
                branch = db.session.get(Branch, supplied_branch_id)
                if require_branch_match:
                    if branch is None:
                        db.session.rollback()
                        return None, json_error("branch_not_found", "Target branch was not found.", 404)
                    if not branch.is_active:
                        db.session.rollback()
                        return None, json_error("branch_inactive", "Target branch is inactive.", 400)
                if supplied_branch_id != room.branch_id:
                    db.session.rollback()
                    return None, json_error(
                        "branch_mismatch",
                        "Supplied branch_id does not match the selected room's branch.",
                        400,
                    )

            bookable_err = avail_svc.validate_room_and_category_bookable(room)
            if bookable_err is not None:
                db.session.rollback()
                return None, bookable_err

            pricing_result, pricing_err = avail_svc.resolve_room_booking_pricing(
                booking_type,
                check_in_at,
                check_out_at,
                room,
                guest_count=guest_count,
            )
            if pricing_err is not None:
                db.session.rollback()
                return None, pricing_err

            duration_units = pricing_result.duration_units
            unit_rate = pricing_result.unit_rate
            total_amount = pricing_result.total_amount

            available, avail_err = avail_svc.is_room_available(
                room,
                check_in_at,
                check_out_at,
                lock_rows=False,
            )
            if not available:
                db.session.rollback()
                return None, avail_err
        except SQLAlchemyError:
            db.session.rollback()
            current_app.logger.exception("Database error during booking creation")
            return None, json_error(
                "database_error",
                "A database error occurred while processing the booking request.",
                503,
            )

        created_booking, persist_err, should_retry = _persist_locked_booking_attempt(
            room=room,
            booking_type=booking_type,
            booking_source=booking_source,
            check_in_at=check_in_at,
            check_out_at=check_out_at,
            guest_count=guest_count,
            duration_units=duration_units,
            unit_rate=unit_rate,
            total_amount=total_amount,
            special_requests=special_requests,
            status=status,
            resolve_customer_fn=resolve_customer_fn,
            guest_snapshot=guest_snapshot,
            create_notification=create_notification,
            attempt=attempt,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            compatible_request_hashes=compatible_request_hashes,
            idempotency_meta=idempotency_meta,
            pricing_result=pricing_result,
            post_flush_fn=post_flush_fn,
        )
        if should_retry:
            continue
        return created_booking, persist_err

    return None, json_error("conflict", "Could not create booking due to a conflict.", 409)


def execute_locked_category_booking_creation(
    *,
    branch_id: int,
    category_id: int,
    is_ac: bool | None,
    booking_type: str,
    booking_source: str,
    check_in_at: datetime,
    check_out_at: datetime,
    guest_count: int,
    special_requests: str | None,
    status: str,
    resolve_customer_fn,
    guest_snapshot: tuple[str, str, str] | None = None,
    create_notification: bool = True,
    lock_room_fn=None,
    idempotency_key: str | None = None,
    request_hash: str | None = None,
    compatible_request_hashes: tuple[str, ...] = (),
    idempotency_meta: dict | None = None,
    post_flush_fn=None,
) -> tuple[Booking | None, tuple | None]:
    """Automatically allocate one physical room from branch+category under single-room locking."""
    lock_fn = lock_room_fn or avail_svc.lock_room_for_update

    try:
        db.session.rollback()
        if idempotency_key is not None and request_hash is not None:
            replay_booking, replay_exp, replay_err = resolve_public_booking_idempotency_replay(
                idempotency_key,
                request_hash,
                compatible_request_hashes=compatible_request_hashes,
                release_transaction_before_load=True,
            )
            if replay_err is not None:
                return None, replay_err
            if replay_booking is not None:
                if idempotency_meta is not None:
                    idempotency_meta["idempotent_replay"] = True
                    idempotency_meta["token_expires_at"] = replay_exp
                return replay_booking, None

        branch = db.session.get(Branch, branch_id)
        if branch is None:
            db.session.rollback()
            return None, json_error("branch_not_found", "Target branch was not found.", 404)
        if not branch.is_active:
            db.session.rollback()
            return None, json_error("branch_inactive", "Target branch is inactive.", 400)

        category = db.session.get(RoomCategory, category_id)
        if category is None or category.branch_id != branch.id:
            db.session.rollback()
            return None, json_error(
                "category_not_found",
                "Room category was not found at this branch.",
                404,
            )
        if not category.is_active:
            db.session.rollback()
            return None, json_error("category_inactive", "Target room category is inactive.", 400)

        candidate_ids = avail_svc.find_category_allocation_candidate_ids(
            branch.id,
            category.id,
            is_ac=is_ac,
        )
        cat_rate = (
            category.base_hourly_rate if booking_type == "hourly" else category.base_full_day_rate
        )
        cat_max_occ = category.max_occupancy
        db.session.rollback()
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error during category allocation precheck")
        return None, json_error(
            "database_error",
            "A database error occurred while processing the booking request.",
            503,
        )

    if not candidate_ids:
        if cat_rate is None or avail_svc.to_money_decimal(cat_rate) <= avail_svc.ZERO_MONEY:
            return None, json_error(
                "pricing_not_configured",
                f"{booking_type.replace('_', '-').title()} pricing is not configured for this category.",
                400,
            )
        if guest_count > cat_max_occ:
            return None, json_error(
                "validation_error",
                f"guest_count cannot exceed room max_occupancy ({cat_max_occ}).",
                400,
            )
        return None, json_error(
            "booking_conflict",
            "No active rooms are available in the selected category.",
            409,
        )

    saw_schedule_conflict = False
    saw_priced_valid = False
    last_pricing_err = None
    last_validation_err = None

    for cid in candidate_ids:
        for attempt in range(3):
            try:
                db.session.rollback()
                room = lock_fn(cid)

                if attempt == 0 and idempotency_key is not None and request_hash is not None:
                    replay_booking, replay_exp, replay_err = resolve_public_booking_idempotency_replay(
                        idempotency_key,
                        request_hash,
                        compatible_request_hashes=compatible_request_hashes,
                        release_transaction_before_load=True,
                    )
                    if replay_err is not None:
                        return None, replay_err
                    if replay_booking is not None:
                        if idempotency_meta is not None:
                            idempotency_meta["idempotent_replay"] = True
                            idempotency_meta["token_expires_at"] = replay_exp
                        return replay_booking, None

                if (
                    room is None
                    or room.branch_id != branch_id
                    or room.category_id != category_id
                    or (is_ac is not None and bool(room.is_ac) != is_ac)
                ):
                    db.session.rollback()
                    break

                bookable_err = avail_svc.validate_room_and_category_bookable(room)
                if bookable_err is not None:
                    db.session.rollback()
                    break

                pricing_result, pricing_err = avail_svc.resolve_room_booking_pricing(
                    booking_type,
                    check_in_at,
                    check_out_at,
                    room,
                    guest_count=guest_count,
                )
                if pricing_err is not None:
                    err_payload = pricing_err[0].get_json(silent=True) or {}
                    raw_err = err_payload.get("error")
                    err_code = raw_err.get("code") if isinstance(raw_err, dict) else raw_err
                    if err_code == "pricing_not_configured":
                        last_pricing_err = pricing_err
                    else:
                        last_validation_err = pricing_err
                    db.session.rollback()
                    break

                duration_units = pricing_result.duration_units
                unit_rate = pricing_result.unit_rate
                total_amount = pricing_result.total_amount

                saw_priced_valid = True

                available, _ = avail_svc.is_room_available(
                    room,
                    check_in_at,
                    check_out_at,
                    lock_rows=False,
                )
                if not available:
                    saw_schedule_conflict = True
                    db.session.rollback()
                    break
            except SQLAlchemyError:
                db.session.rollback()
                current_app.logger.exception("Database error during category allocation")
                return None, json_error(
                    "database_error",
                    "A database error occurred while processing the booking request.",
                    503,
                )

            created_booking, persist_err, should_retry = _persist_locked_booking_attempt(
                room=room,
                booking_type=booking_type,
                booking_source=booking_source,
                check_in_at=check_in_at,
                check_out_at=check_out_at,
                guest_count=guest_count,
                duration_units=duration_units,
                unit_rate=unit_rate,
                total_amount=total_amount,
                special_requests=special_requests,
                status=status,
                resolve_customer_fn=resolve_customer_fn,
                guest_snapshot=guest_snapshot,
                create_notification=create_notification,
                attempt=attempt,
                idempotency_key=idempotency_key,
                request_hash=request_hash,
                compatible_request_hashes=compatible_request_hashes,
                idempotency_meta=idempotency_meta,
                pricing_result=pricing_result,
                post_flush_fn=post_flush_fn,
            )
            if should_retry:
                continue
            return created_booking, persist_err

    db.session.rollback()
    if last_pricing_err is not None and not saw_priced_valid:
        return None, last_pricing_err
    if saw_schedule_conflict:
        return None, json_error(
            "booking_conflict",
            "No rooms in the selected category are available for the requested dates and times.",
            409,
        )
    if last_validation_err is not None:
        return None, last_validation_err
    if last_pricing_err is not None:
        return None, last_pricing_err
    return None, json_error(
        "booking_conflict",
        "No rooms in the selected category are currently available for online booking.",
        409,
    )


def default_cancellation_reason_for_initiator(initiator: str) -> str:
    """Return a clear non-empty fallback cancellation reason when no custom note is supplied."""
    cleaned = (initiator or "").strip().lower()
    if cleaned == "customer":
        return "Cancelled by customer via guest self-service portal."
    if cleaned == "manager":
        return "Cancelled by branch manager via operations dashboard."
    if cleaned == "owner":
        return "Cancelled by owner via operations dashboard."
    return "Automatically cancelled by system."


def resolve_booking_cancellation_audit(booking: Booking) -> dict:
    """Build normalized cancellation audit metadata (ID, ref, initiator, user ID, IST time, source)."""
    actor_user = getattr(booking, "cancelled_by_user", None)
    raw_initiator = getattr(booking, "cancellation_initiator", None)
    reason_text = (
        booking.cancellation_reason.strip()
        if isinstance(booking.cancellation_reason, str) and booking.cancellation_reason.strip()
        else None
    )
    if raw_initiator in ("customer", "manager", "owner", "system"):
        initiator = raw_initiator
    elif reason_text and reason_text.lower().startswith("automatically cancelled"):
        initiator = "system"
    elif actor_user is not None:
        if actor_user.role == "owner":
            initiator = "owner"
        elif actor_user.role == "branch_manager":
            initiator = "manager"
        else:
            initiator = "customer"
    elif booking.status == "cancelled":
        initiator = "customer" if booking.booking_source == "online" else "system"
    else:
        initiator = None

    raw_source = getattr(booking, "cancellation_source", None)
    if isinstance(raw_source, str) and raw_source.strip():
        source = raw_source.strip()
    elif initiator == "system":
        source = "auto_unpaid_grace"
    elif initiator == "owner":
        source = "owner_dashboard"
    elif initiator == "manager":
        source = "manager_dashboard"
    elif initiator == "customer":
        source = "guest_self_service"
    else:
        source = None

    cancelled_at = getattr(booking, "cancelled_at", None)
    cancelled_at_utc = _normalize_utc(cancelled_at).isoformat() if cancelled_at is not None else None
    cancelled_at_ist = (
        _normalize_utc(cancelled_at).astimezone(PROPERTY_TIMEZONE).isoformat()
        if cancelled_at is not None
        else None
    )
    effective_reason = reason_text or (
        default_cancellation_reason_for_initiator(initiator)
        if booking.status == "cancelled" and initiator is not None
        else None
    )

    return {
        "booking_id": booking.id,
        "booking_reference": booking.booking_reference,
        "cancellation_reason": effective_reason,
        "initiated_by": initiator,
        "cancelled_by_user_id": getattr(booking, "cancelled_by", None),
        "cancelled_by_user": (
            {
                "id": actor_user.id,
                "full_name": actor_user.full_name,
                "role": actor_user.role,
            }
            if actor_user is not None
            else None
        ),
        "cancelled_at": cancelled_at_utc,
        "cancelled_at_ist": cancelled_at_ist,
        "cancellation_source": source,
    }


def execute_locked_booking_cancellation(
    *,
    booking_id: int,
    room_id: int,
    cancellation_reason: str | None = None,
    cancelled_by_user_id: int | None = None,
    cancellation_initiator: str | None = None,
    cancellation_source: str | None = None,
    authorize_fn=None,
    block_if_paid: bool = False,
) -> tuple[Booking | None, tuple | None]:
    """Cancel a pending/confirmed booking under strict Room -> Booking locking."""
    try:
        # End prior unlocked read transaction so REPEATABLE READ starts fresh on lock
        db.session.rollback()
        _, booking = avail_svc.lock_room_and_booking(booking_id, room_id)
        if booking is None:
            db.session.rollback()
            return None, json_error("not_found", "Booking was not found.", 404)

        if authorize_fn is not None and not authorize_fn(booking):
            db.session.rollback()
            return None, json_error("forbidden", "You do not have access to this booking.", 403)

        if booking.status not in EDITABLE_BOOKING_STATUSES:
            db.session.rollback()
            return None, json_error(
                "invalid_transition",
                f"Cannot cancel booking in status {booking.status!r}.",
                409,
            )

        if block_if_paid:
            payments = avail_svc.lock_booking_payments_for_update(booking.id)
            _, paid_amount, _, _ = avail_svc.compute_booking_balance(booking, payments)
            if paid_amount > avail_svc.ZERO_MONEY:
                db.session.rollback()
                return None, json_error(
                    "payment_refund_required",
                    "Bookings with completed payments must be cancelled through hotel staff.",
                    409,
                )

        resolved_initiator = (cancellation_initiator or "").strip().lower()
        if resolved_initiator not in ("customer", "manager", "owner", "system"):
            if cancelled_by_user_id is not None:
                actor = db.session.get(User, cancelled_by_user_id)
                if actor is not None and actor.role == "owner":
                    resolved_initiator = "owner"
                elif actor is not None and actor.role == "branch_manager":
                    resolved_initiator = "manager"
                else:
                    resolved_initiator = "customer"
            else:
                resolved_initiator = "customer"

        resolved_source = (cancellation_source or "").strip()[:40] or (
            "owner_dashboard"
            if resolved_initiator == "owner"
            else "manager_dashboard"
            if resolved_initiator == "manager"
            else "guest_self_service"
            if resolved_initiator == "customer"
            else "system"
        )
        cleaned_reason = (
            cancellation_reason.strip()[:1000]
            if isinstance(cancellation_reason, str) and cancellation_reason.strip()
            else None
        )
        final_reason = (
            cleaned_reason
            if cleaned_reason is not None
            else default_cancellation_reason_for_initiator(resolved_initiator)
        )

        booking.status = "cancelled"
        booking.cancellation_reason = final_reason
        booking.cancelled_at = avail_svc.utcnow()
        booking.cancelled_by = cancelled_by_user_id
        booking.cancellation_initiator = resolved_initiator
        booking.cancellation_source = resolved_source
        notify_booking_cancelled(booking)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return None, json_error("conflict", "Could not cancel booking due to a conflict.", 409)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error during cancel_booking")
        return None, json_error(
            "database_error",
            "A database error occurred while processing the booking request.",
            503,
        )

    return booking, None


def get_unpaid_booking_grace_minutes() -> int:
    """Resolve configured unpaid booking check-in grace period in minutes (default 30)."""
    raw = current_app.config.get(
        "UNPAID_BOOKING_GRACE_MINUTES",
        DEFAULT_UNPAID_BOOKING_GRACE_MINUTES,
    )
    try:
        parsed = int(raw)
        return parsed if parsed >= 0 else DEFAULT_UNPAID_BOOKING_GRACE_MINUTES
    except (TypeError, ValueError):
        return DEFAULT_UNPAID_BOOKING_GRACE_MINUTES


def _normalize_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None or dt.utcoffset() is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def cancel_expired_unpaid_bookings(
    *,
    grace_minutes: int | None = None,
    reference_time: datetime | None = None,
    dry_run: bool = False,
) -> dict:
    """Automatically cancel confirmed bookings that remain completely unpaid past check-in grace.

    Acquires locks in strict Room -> Booking -> Payment order per candidate so concurrent
    workers, desk check-ins, or payment completions serialize safely without double-processing.
    Never modifies room operational status and never cancels partially paid or completed bookings.
    """
    if grace_minutes is not None:
        if isinstance(grace_minutes, bool) or not isinstance(grace_minutes, int) or grace_minutes < 0:
            raise ValueError("grace_minutes must be a non-negative integer.")
        resolved_grace = grace_minutes
    else:
        resolved_grace = get_unpaid_booking_grace_minutes()

    if reference_time is not None:
        if reference_time.tzinfo is None or reference_time.utcoffset() is None:
            raise ValueError("reference_time must be timezone-aware.")
        ref_utc = reference_time.astimezone(timezone.utc)
    else:
        ref_utc = datetime.now(timezone.utc)

    cutoff_utc = ref_utc - timedelta(minutes=resolved_grace)

    candidates = db.session.execute(
        db.select(Booking.id, Booking.room_id)
        .where(
            Booking.status == "confirmed",
            Booking.check_in_at <= cutoff_utc,
        )
        .order_by(Booking.id.asc())
    ).all()
    # Close the candidate-discovery read transaction before locking the first candidate.
    db.session.rollback()

    cancelled_booking_ids: list[int] = []
    cancelled_references: list[str] = []
    skipped_paid_count = 0
    skipped_state_count = 0

    for candidate_id, candidate_room_id in candidates:
        try:
            db.session.rollback()
            _, booking = avail_svc.lock_room_and_booking(candidate_id, candidate_room_id)
            if booking is None or booking.status != "confirmed":
                skipped_state_count += 1
                db.session.rollback()
                continue

            check_in_utc = _normalize_utc(booking.check_in_at)
            if check_in_utc > cutoff_utc:
                skipped_state_count += 1
                db.session.rollback()
                continue

            payments = avail_svc.lock_booking_payments_for_update(booking.id)
            booking_total, paid_amount, _, _ = avail_svc.compute_booking_balance(booking, payments)
            has_completed_payment = any(
                p.status in ("completed", "partially_refunded")
                and avail_svc.to_money_decimal(p.amount) > avail_svc.ZERO_MONEY
                for p in payments
            )
            if (
                booking_total <= avail_svc.ZERO_MONEY
                or paid_amount > avail_svc.ZERO_MONEY
                or has_completed_payment
            ):
                skipped_paid_count += 1
                db.session.rollback()
                continue

            if dry_run:
                cancelled_booking_ids.append(booking.id)
                cancelled_references.append(booking.booking_reference)
                db.session.rollback()
                continue

            booking.status = "cancelled"
            booking.cancelled_at = ref_utc
            booking.cancelled_by = None
            booking.cancellation_initiator = "system"
            booking.cancellation_source = "auto_unpaid_grace"
            booking.cancellation_reason = (
                f"Automatically cancelled: unpaid booking exceeded {resolved_grace}-minute "
                "check-in grace period."
            )
            notify_booking_cancelled(booking)
            db.session.commit()
            cancelled_booking_ids.append(booking.id)
            cancelled_references.append(booking.booking_reference)
        except SQLAlchemyError:
            db.session.rollback()
            current_app.logger.exception(
                "Error cancelling expired unpaid booking id=%s",
                candidate_id,
            )
            raise

    return {
        "grace_minutes": resolved_grace,
        "reference_time": ref_utc.isoformat(),
        "cutoff_at": cutoff_utc.isoformat(),
        "dry_run": dry_run,
        "evaluated_count": len(candidates),
        "cancelled_count": len(cancelled_booking_ids),
        "cancelled_booking_ids": cancelled_booking_ids,
        "cancelled_references": cancelled_references,
        "skipped_paid_count": skipped_paid_count,
        "skipped_state_count": skipped_state_count,
    }


def sweep_expired_unpaid_bookings_safely() -> None:
    """Lazily run 30-minute unpaid expiry sweep when overdue confirmed bookings exist."""
    try:
        resolved_grace = get_unpaid_booking_grace_minutes()
        cutoff_utc = datetime.now(timezone.utc) - timedelta(minutes=resolved_grace)
        has_candidate = (
            db.session.execute(
                db.select(Booking.id)
                .where(
                    Booking.status == "confirmed",
                    Booking.check_in_at <= cutoff_utc,
                )
                .limit(1)
            ).scalar_one_or_none()
            is not None
        )
        db.session.rollback()
        if has_candidate:
            cancel_expired_unpaid_bookings(grace_minutes=resolved_grace)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.warning("Lazy unpaid booking expiry sweep skipped due to database error.")
