from datetime import datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import func
from sqlalchemy.orm import selectinload

from app.auth.decorators import _error_response as json_error
from app.extensions import db
from app.models import (
    BOOKING_SOURCES,
    BOOKING_TYPES,
    Booking,
    Branch,
    Payment,
    Room,
    RoomCategory,
)
from app.models.base import utcnow
from app.services.pricing_service import (
    ResolvedBookingPricing,
    compute_package_quote,
    find_matching_pricing_rule,
    has_active_package_rules_for_option,
    list_public_pricing_packages_for_option,
    list_public_weekday_offers_for_option,
)

MAX_CURRENCY_AMOUNT = Decimal("99999999.99")
ZERO_MONEY = Decimal("0.00")
CENT = Decimal("0.01")
SUPPORTED_CURRENCY = "INR"
SUCCESSFUL_PAYMENT_STATUSES = ("completed", "partially_refunded", "refunded")
BLOCKING_BOOKING_STATUSES = ("confirmed", "checked_in")
UNBOOKABLE_ROOM_STATUSES = ("cleaning", "maintenance", "out_of_service")


def sanitize_public_category_description(raw_description: str | None) -> str | None:
    """Strip stale development placeholder text from public category descriptions."""
    if not isinstance(raw_description, str):
        return None
    cleaned = raw_description.strip()
    if not cleaned:
        return None
    lowered = cleaned.lower()
    if (
        lowered.startswith("temporary development room category")
        or "pricing not configured" in lowered
    ):
        return None
    return cleaned


def parse_utc_datetime(value, field_name: str) -> tuple[datetime | None, tuple | None]:
    """Parse an ISO-8601 timestamp requiring explicit timezone info and normalize to UTC."""
    if not isinstance(value, str) or not value.strip():
        return None, json_error("validation_error", f"{field_name} is required.", 400)

    try:
        parsed = datetime.fromisoformat(value.strip())
    except ValueError:
        return None, json_error(
            "validation_error",
            f"{field_name} must be a valid ISO-8601 datetime with timezone.",
            400,
        )

    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None, json_error(
            "validation_error",
            f"{field_name} must include a timezone offset (e.g. 'Z' or '+05:30').",
            400,
        )

    return parsed.astimezone(timezone.utc), None


def validate_booking_type(value) -> tuple[str | None, tuple | None]:
    """Validate booking_type against allowed values ('hourly', 'full_day')."""
    if not isinstance(value, str) or value.strip() not in BOOKING_TYPES:
        return None, json_error(
            "validation_error",
            f"booking_type must be one of: {', '.join(BOOKING_TYPES)}.",
            400,
        )
    return value.strip(), None


def validate_booking_source(value) -> tuple[str | None, tuple | None]:
    """Validate booking_source against allowed values ('online', 'offline', 'walk_in')."""
    if not isinstance(value, str) or value.strip() not in BOOKING_SOURCES:
        return None, json_error(
            "validation_error",
            f"booking_source must be one of: {', '.join(BOOKING_SOURCES)}.",
            400,
        )
    return value.strip(), None


def to_money_decimal(value) -> Decimal:
    """Convert a numeric column or scalar to a 2-decimal-place Decimal."""
    if value is None:
        return ZERO_MONEY
    if isinstance(value, Decimal):
        return value.quantize(CENT)
    return Decimal(str(value)).quantize(CENT)


def lock_booking_payments_for_update(booking_id: int) -> list[Payment]:
    """Lock all Payment rows for a booking after locking the Booking row."""
    return (
        db.session.execute(
            db.select(Payment)
            .where(Payment.booking_id == booking_id)
            .order_by(Payment.id.asc())
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        .scalars()
        .all()
    )


def compute_booking_balance(
    booking: Booking, payments: list[Payment]
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    """Return (booking_total, paid_amount, refunded_amount, outstanding_balance) in Decimal.

    Only completed, partially_refunded, and refunded payments count as successful.
    Net paid amount per successful payment is (amount - refunded_amount).
    Pending and failed payments do not reduce the outstanding balance.
    """
    booking_total = to_money_decimal(booking.total_amount)
    paid_amount = ZERO_MONEY
    refunded_amount = ZERO_MONEY

    for payment in payments:
        if getattr(payment, "post_cancellation", False):
            continue
        if payment.status in SUCCESSFUL_PAYMENT_STATUSES:
            p_amount = to_money_decimal(payment.amount)
            p_refunded = to_money_decimal(payment.refunded_amount)
            paid_amount = (paid_amount + (p_amount - p_refunded)).quantize(CENT)
            refunded_amount = (refunded_amount + p_refunded).quantize(CENT)

    outstanding_balance = (booking_total - paid_amount).quantize(CENT)
    if outstanding_balance < ZERO_MONEY:
        outstanding_balance = ZERO_MONEY
    return booking_total, paid_amount, refunded_amount, outstanding_balance


def compute_duration_and_pricing(
    booking_type: str,
    check_in_at: datetime,
    check_out_at: datetime,
    room: Room,
    *,
    unit_rate_override: Decimal | None = None,
) -> tuple[int | None, Decimal | None, Decimal | None, tuple | None]:
    """Validate check-in/out window, duration increments, and compute Decimal pricing."""
    if check_out_at <= check_in_at:
        return (
            None,
            None,
            None,
            json_error(
                "validation_error",
                "check_out_at must be strictly after check_in_at.",
                400,
            ),
        )

    delta = check_out_at - check_in_at
    min_hours = room.effective_min_booking_hours or 1

    if booking_type == "hourly":
        if delta % timedelta(hours=1) != timedelta(0):
            return (
                None,
                None,
                None,
                json_error(
                    "validation_error",
                    "Hourly bookings must have whole-hour durations.",
                    400,
                ),
            )
        duration_units = delta // timedelta(hours=1)
        if duration_units < 1 or duration_units < min_hours:
            return (
                None,
                None,
                None,
                json_error(
                    "validation_error",
                    f"Hourly booking duration must be at least {min_hours} hour(s).",
                    400,
                ),
            )
        unit_rate = room.effective_hourly_rate
    else:
        if delta % timedelta(days=1) != timedelta(0):
            return (
                None,
                None,
                None,
                json_error(
                    "validation_error",
                    "Full-day bookings must have durations in whole 24-hour days.",
                    400,
                ),
            )
        duration_units = delta // timedelta(days=1)
        if duration_units < 1:
            return (
                None,
                None,
                None,
                json_error(
                    "validation_error",
                    "Full-day booking duration must be at least 1 day.",
                    400,
                ),
            )
        unit_rate = room.effective_full_day_rate

    if unit_rate_override is not None:
        unit_rate = to_money_decimal(unit_rate_override)

    if unit_rate is None:
        return (
            None,
            None,
            None,
            json_error(
                "pricing_not_configured",
                f"{booking_type.replace('_', '-').title()} pricing is not configured for this room or category.",
                400,
            ),
        )

    unit_rate = to_money_decimal(unit_rate)
    total_amount = (unit_rate * Decimal(duration_units)).quantize(CENT)
    if unit_rate <= ZERO_MONEY or total_amount <= ZERO_MONEY:
        return (
            None,
            None,
            None,
            json_error(
                "pricing_not_configured",
                f"{booking_type.replace('_', '-').title()} pricing is not configured for this room or category.",
                400,
            ),
        )
    if total_amount > MAX_CURRENCY_AMOUNT:
        return (
            None,
            None,
            None,
            json_error(
                "validation_error",
                f"total_amount must not exceed {MAX_CURRENCY_AMOUNT}.",
                400,
            ),
        )
    return duration_units, unit_rate, total_amount, None


def resolve_room_booking_pricing(
    booking_type: str,
    check_in_at: datetime,
    check_out_at: datetime,
    room: Room,
    *,
    guest_count: int = 1,
    computed_at: datetime | None = None,
) -> tuple[ResolvedBookingPricing | None, tuple | None]:
    """Resolve authoritative booking pricing from branch package rules or room fallback rates."""
    if check_out_at <= check_in_at:
        return None, json_error(
            "validation_error",
            "check_out_at must be strictly after check_in_at.",
            400,
        )

    delta = check_out_at - check_in_at
    if booking_type == "hourly":
        if delta % timedelta(hours=1) != timedelta(0):
            return None, json_error(
                "validation_error",
                "Hourly bookings must have whole-hour durations.",
                400,
            )
        duration_units = delta // timedelta(hours=1)
        if duration_units < 1:
            return None, json_error(
                "validation_error",
                "Hourly booking duration must be at least 1 hour.",
                400,
            )
        duration_hours = duration_units
    else:
        if delta % timedelta(days=1) != timedelta(0):
            return None, json_error(
                "validation_error",
                "Full-day bookings must have durations in whole 24-hour days.",
                400,
            )
        duration_units = delta // timedelta(days=1)
        if duration_units < 1:
            return None, json_error(
                "validation_error",
                "Full-day booking duration must be at least 1 day.",
                400,
            )
        duration_hours = duration_units * 24

    if has_active_package_rules_for_option(
        branch_id=room.branch_id,
        category_id=room.category_id,
        is_ac=bool(room.is_ac),
    ):
        matched_rule = find_matching_pricing_rule(
            branch_id=room.branch_id,
            category_id=room.category_id,
            is_ac=bool(room.is_ac),
            duration_hours=duration_hours,
            check_in_at=check_in_at,
        )
        if matched_rule is None:
            return None, json_error(
                "pricing_not_configured",
                f"No active pricing package is configured for a {duration_hours}-hour stay on this room option.",
                400,
            )
        standard_price = None
        if matched_rule.weekday is not None:
            std_pkgs = list_public_pricing_packages_for_option(
                branch_id=room.branch_id,
                category_id=room.category_id,
                is_ac=bool(room.is_ac),
                check_in_at=None,
                guest_count=1,
            )
            for item in std_pkgs:
                if item["duration_hours"] == duration_hours:
                    standard_price = to_money_decimal(item["standard_package_price"])
                    break
        return compute_package_quote(
            rule=matched_rule,
            duration_units=duration_units,
            guest_count=guest_count,
            room_or_category_max_occ=room.effective_max_occupancy,
            standard_package_price=standard_price,
            computed_at=computed_at,
        )

    duration_units, unit_rate, total_amount, pricing_err = compute_duration_and_pricing(
        booking_type,
        check_in_at,
        check_out_at,
        room,
    )
    if pricing_err is not None:
        return None, pricing_err

    if (
        unit_rate is None
        or total_amount is None
        or to_money_decimal(unit_rate) <= ZERO_MONEY
        or to_money_decimal(total_amount) <= ZERO_MONEY
    ):
        return None, json_error(
            "pricing_not_configured",
            f"{booking_type.replace('_', '-').title()} pricing is not configured for this room or category.",
            400,
        )

    effective_max_occ = room.effective_max_occupancy
    if effective_max_occ is not None and guest_count > effective_max_occ:
        return None, json_error(
            "validation_error",
            f"guest_count cannot exceed room max_occupancy ({effective_max_occ}).",
            400,
        )

    return (
        ResolvedBookingPricing(
            pricing_mode=booking_type,
            duration_units=duration_units,
            unit_rate=to_money_decimal(unit_rate),
            total_amount=to_money_decimal(total_amount),
            pricing_rule_id=None,
            base_package_price=None,
            extra_person_count=0,
            extra_person_fee_total=ZERO_MONEY,
            effective_max_occupancy=effective_max_occ,
            pricing_snapshot={
                "pricing_mode": booking_type,
                "duration_units": duration_units,
                "unit_rate": float(unit_rate),
                "total_amount": float(total_amount),
                "included_occupancy": effective_max_occ,
                "max_occupancy": effective_max_occ,
                "extra_person_count": 0,
                "extra_person_fee_total": 0.0,
            },
        ),
        None,
    )


def is_room_operationally_bookable(room_or_status: Room | str | None) -> bool:
    """Return True when the room's operational status permits public discovery and bookings."""
    status = room_or_status.status if hasattr(room_or_status, "status") else room_or_status
    if not isinstance(status, str) or not status:
        return False
    return status not in UNBOOKABLE_ROOM_STATUSES


def validate_room_and_category_bookable(room: Room | None) -> tuple | None:
    """Verify room, its branch, and its category exist, are active, and are bookable."""
    if room is None:
        return json_error("room_not_found", "Room was not found.", 404)

    branch = room.branch or db.session.get(Branch, room.branch_id)
    if branch is None:
        return json_error("branch_not_found", "Target branch was not found.", 404)
    if not branch.is_active:
        return json_error("branch_inactive", "Target branch is inactive.", 400)

    if not room.is_active:
        return json_error("room_inactive", "Target room is inactive.", 400)

    if not is_room_operationally_bookable(room):
        return json_error(
            "room_unavailable",
            f"Room is currently unavailable ({room.status}).",
            409,
        )

    category = room.category
    if category is None or category.branch_id != room.branch_id:
        return json_error(
            "category_not_found",
            "Valid branch-matched room category was not found.",
            400,
        )
    if not category.is_active:
        return json_error("category_inactive", "Target room category is inactive.", 400)

    return None


def lock_room_for_update(room_id: int) -> Room | None:
    """Acquire a FOR UPDATE row lock on Room using a current read."""
    return db.session.execute(
        db.select(Room)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .where(Room.id == room_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()


def lock_room_and_booking(
    booking_id: int,
    room_id: int,
) -> tuple[Room | None, Booking | None]:
    """Acquire Room then Booking FOR UPDATE locks in strict Room -> Booking order."""
    room = lock_room_for_update(room_id)
    booking = (
        db.session.execute(
            db.select(Booking)
            .options(
                selectinload(Booking.branch),
                selectinload(Booking.room).selectinload(Room.category),
                selectinload(Booking.customer),
                selectinload(Booking.payments),
            )
            .where(Booking.id == booking_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        .scalar_one_or_none()
    )
    return room, booking


def has_overlapping_blocking_booking(
    room_id: int,
    check_in_at: datetime,
    check_out_at: datetime,
    *,
    exclude_booking_id: int | None = None,
    lock_rows: bool = False,
) -> bool:
    """Check if confirmed or checked_in bookings overlap [check_in_at, check_out_at).

    Writes serialize per room via ``lock_room_for_update(room_id)`` after ending any
    prior read transaction. Range-level ``FOR UPDATE`` is intentionally avoided so
    InnoDB ``REPEATABLE READ`` does not acquire cross-room gap/next-key locks on
    ``ix_bookings_room_schedule``.
    """
    stmt = db.select(Booking.id).where(
        Booking.room_id == room_id,
        Booking.status.in_(BLOCKING_BOOKING_STATUSES),
        Booking.check_in_at < check_out_at,
        Booking.check_out_at > check_in_at,
    )
    if exclude_booking_id is not None:
        stmt = stmt.where(Booking.id != exclude_booking_id)

    return db.session.execute(stmt.limit(1)).scalar_one_or_none() is not None


def is_room_available(
    room: Room | None,
    check_in_at: datetime,
    check_out_at: datetime,
    *,
    exclude_booking_id: int | None = None,
    lock_rows: bool = False,
) -> tuple[bool, tuple | None]:
    """Check bookability and overlap availability for a specific room and interval."""
    bookable_err = validate_room_and_category_bookable(room)
    if bookable_err is not None:
        return False, bookable_err

    if room.status == "occupied" and check_in_at <= utcnow():
        return False, json_error(
            "booking_conflict",
            "Room is currently occupied and cannot be booked for an immediate stay.",
            409,
        )

    if has_overlapping_blocking_booking(
        room.id,
        check_in_at,
        check_out_at,
        exclude_booking_id=exclude_booking_id,
        lock_rows=lock_rows,
    ):
        return False, json_error(
            "booking_conflict",
            "Room is not available for the requested time slot.",
            409,
        )
    return True, None


def validate_room_booking_consistency(
    room_id: int,
    target_status: str,
    target_is_active: bool,
    *,
    lock_rows: bool = False,
) -> tuple | None:
    """Ensure room status and active flag do not conflict with room bookings.

    Callers mutating Room must end prior read snapshots and lock the Room row first
    via ``lock_room_for_update(room_id)`` so these room-scoped consistency reads observe
    a post-lock snapshot without acquiring cross-room InnoDB range gap locks.
    """
    checked_in_stmt = db.select(Booking.id).where(
        Booking.room_id == room_id,
        Booking.status == "checked_in",
    )
    has_checked_in = db.session.execute(checked_in_stmt.limit(1)).scalar_one_or_none() is not None

    if has_checked_in and target_status != "occupied":
        return json_error(
            "booking_conflict",
            "Cannot change room status away from 'occupied' while a checked-in booking exists.",
            409,
        )

    if target_status == "occupied" and not has_checked_in:
        return json_error(
            "booking_conflict",
            "Room cannot be set to 'occupied' without an active checked-in booking.",
            409,
        )

    upcoming_stmt = db.select(Booking.id).where(
        Booking.room_id == room_id,
        Booking.status == "confirmed",
        Booking.check_out_at > utcnow(),
    )
    has_upcoming_confirmed = (
        db.session.execute(upcoming_stmt.limit(1)).scalar_one_or_none() is not None
    )

    if not target_is_active and (has_checked_in or has_upcoming_confirmed):
        return json_error(
            "booking_conflict",
            "Cannot deactivate room while checked-in or upcoming confirmed bookings exist.",
            409,
        )

    if target_status in UNBOOKABLE_ROOM_STATUSES and (has_checked_in or has_upcoming_confirmed):
        return json_error(
            "booking_conflict",
            f"Cannot set room to {target_status!r} while checked-in or upcoming confirmed bookings exist.",
            409,
        )

    return None


def find_available_rooms(
    check_in_at: datetime,
    check_out_at: datetime,
    *,
    branch_id: int | None = None,
    category_id: int | None = None,
    room_id: int | None = None,
    booking_type: str | None = None,
    duration_units: int | None = None,
    guest_count: int | None = None,
    is_ac: bool | None = None,
    exclude_booking_id: int | None = None,
) -> list[Room]:
    """Query all bookable rooms without overlapping blocking bookings in [check_in_at, check_out_at)."""
    overlap_conditions = [
        Booking.room_id == Room.id,
        Booking.status.in_(BLOCKING_BOOKING_STATUSES),
        Booking.check_in_at < check_out_at,
        Booking.check_out_at > check_in_at,
    ]
    if exclude_booking_id is not None:
        overlap_conditions.append(Booking.id != exclude_booking_id)

    overlapping_subq = db.select(Booking.id).where(*overlap_conditions).exists()

    stmt = (
        db.select(Room)
        .join(Branch, Room.branch_id == Branch.id)
        .join(RoomCategory, Room.category_id == RoomCategory.id)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .where(
            Branch.is_active.is_(True),
            Room.is_active.is_(True),
            Room.status.notin_(UNBOOKABLE_ROOM_STATUSES),
            RoomCategory.is_active.is_(True),
            RoomCategory.branch_id == Room.branch_id,
            ~overlapping_subq,
        )
        .order_by(Room.branch_id.asc(), Room.room_number.asc(), Room.id.asc())
    )

    if branch_id is not None:
        stmt = stmt.where(Room.branch_id == branch_id)
    if check_in_at <= utcnow():
        stmt = stmt.where(Room.status != "occupied")
    if category_id is not None:
        stmt = stmt.where(Room.category_id == category_id)
    if room_id is not None:
        stmt = stmt.where(Room.id == room_id)
    if is_ac is not None:
        stmt = stmt.where(Room.is_ac == is_ac)
    if booking_type == "hourly" and duration_units is not None:
        effective_min_hours = func.coalesce(Room.min_booking_hours, RoomCategory.min_booking_hours)
        stmt = stmt.where(effective_min_hours <= duration_units)
    if guest_count is not None:
        effective_max_occ = func.coalesce(Room.max_occupancy, RoomCategory.max_occupancy)
        stmt = stmt.where(effective_max_occ >= guest_count)

    return db.session.execute(stmt).scalars().all()


def resolve_public_room_availability_pricing(
    room: Room,
    check_in_at: datetime,
    check_out_at: datetime,
    *,
    booking_type: str | None = None,
    guest_count: int | None = None,
) -> tuple[bool, ResolvedBookingPricing | None]:
    """Evaluate authoritative public bookability and pricing for an available room."""
    effective_guest_count = guest_count if guest_count is not None else 1

    if booking_type is not None:
        pricing_result, pricing_err = resolve_room_booking_pricing(
            booking_type,
            check_in_at,
            check_out_at,
            room,
            guest_count=effective_guest_count,
        )
        if pricing_err is not None or pricing_result is None:
            return False, None
        return True, pricing_result

    delta = check_out_at - check_in_at
    if delta >= timedelta(hours=1) and delta % timedelta(hours=1) == timedelta(0):
        _, hourly_err = resolve_room_booking_pricing(
            "hourly",
            check_in_at,
            check_out_at,
            room,
            guest_count=effective_guest_count,
        )
        if hourly_err is None:
            return True, None

    if delta >= timedelta(days=1) and delta % timedelta(days=1) == timedelta(0):
        _, full_day_err = resolve_room_booking_pricing(
            "full_day",
            check_in_at,
            check_out_at,
            room,
            guest_count=effective_guest_count,
        )
        if full_day_err is None:
            return True, None

    return False, None


def find_category_allocation_candidate_ids(
    branch_id: int,
    category_id: int,
    *,
    is_ac: bool | None = None,
) -> list[int]:
    """Return deterministically ordered active Room IDs for automatic category allocation."""
    stmt = (
        db.select(Room.id)
        .where(
            Room.branch_id == branch_id,
            Room.category_id == category_id,
            Room.is_active.is_(True),
        )
        .order_by(Room.id.asc())
    )
    if is_ac is not None:
        stmt = stmt.where(Room.is_ac == is_ac)
    return list(db.session.execute(stmt).scalars().all())


def _select_positive_rate(values: list[Decimal | None]) -> Decimal | None:
    """Return the lowest strictly positive quantized Decimal rate, or None if unconfigured."""
    positives = [
        to_money_decimal(val)
        for val in values
        if val is not None and to_money_decimal(val) > ZERO_MONEY
    ]
    if not positives:
        return None
    return min(positives)


def find_public_category_options(
    *,
    branch_id: int | None = None,
    category_id: int | None = None,
    is_ac: bool | None = None,
    booking_type: str = "hourly",
    check_in_at: datetime | None = None,
    check_out_at: datetime | None = None,
    guest_count: int | None = None,
) -> tuple[list[dict], tuple | None]:
    """Aggregate public branch-and-category booking options without exposing physical room numbers."""
    if booking_type not in BOOKING_TYPES:
        return [], json_error(
            "validation_error",
            f"booking_type must be one of: {', '.join(BOOKING_TYPES)}.",
            400,
        )

    duration_units: int | None = None
    if check_in_at is not None or check_out_at is not None:
        if check_in_at is None or check_out_at is None:
            return [], json_error(
                "validation_error",
                "Both check_in_at and check_out_at must be provided together.",
                400,
            )
        if check_out_at <= check_in_at:
            return [], json_error(
                "validation_error",
                "check_out_at must be later than check_in_at.",
                400,
            )
        delta = check_out_at - check_in_at
        if booking_type == "hourly":
            if delta.total_seconds() % 3600 != 0:
                return [], json_error(
                    "validation_error",
                    "Hourly bookings must have whole-hour durations.",
                    400,
                )
            duration_units = delta // timedelta(hours=1)
        else:
            if delta.total_seconds() % 86400 != 0:
                return [], json_error(
                    "validation_error",
                    "Full-day bookings must have durations in whole 24-hour days.",
                    400,
                )
            duration_units = delta // timedelta(days=1)

    cat_stmt = (
        db.select(RoomCategory)
        .join(Branch, RoomCategory.branch_id == Branch.id)
        .options(selectinload(RoomCategory.branch))
        .where(
            Branch.is_active.is_(True),
            RoomCategory.is_active.is_(True),
        )
        .order_by(Branch.id.asc(), RoomCategory.id.asc())
    )
    if branch_id is not None:
        cat_stmt = cat_stmt.where(RoomCategory.branch_id == branch_id)
    if category_id is not None:
        cat_stmt = cat_stmt.where(RoomCategory.id == category_id)

    categories = db.session.execute(cat_stmt).scalars().all()
    if not categories:
        return [], None

    cat_ids = [c.id for c in categories]
    rooms_stmt = (
        db.select(Room)
        .where(
            Room.category_id.in_(cat_ids),
            Room.is_active.is_(True),
        )
        .order_by(Room.category_id.asc(), Room.id.asc())
    )
    if is_ac is not None:
        rooms_stmt = rooms_stmt.where(Room.is_ac == is_ac)
    rooms = db.session.execute(rooms_stmt).scalars().all()

    rooms_by_cat: dict[int, list[Room]] = {}
    for room in rooms:
        rooms_by_cat.setdefault(room.category_id, []).append(room)

    overlapping_room_ids: set[int] = set()
    if check_in_at is not None and check_out_at is not None and rooms:
        room_ids = [r.id for r in rooms]
        overlap_stmt = (
            db.select(Booking.room_id)
            .where(
                Booking.room_id.in_(room_ids),
                Booking.status.in_(BLOCKING_BOOKING_STATUSES),
                Booking.check_in_at < check_out_at,
                Booking.check_out_at > check_in_at,
            )
            .distinct()
        )
        overlapping_room_ids = set(db.session.execute(overlap_stmt).scalars().all())

    options: list[dict] = []
    for category in categories:
        cat_rooms = rooms_by_cat.get(category.id, [])
        if not cat_rooms:
            if is_ac is not None:
                continue
            variants: list[tuple[bool | None, list[Room]]] = [(None, [])]
        else:
            ac_buckets: dict[bool, list[Room]] = {}
            for room in cat_rooms:
                ac_buckets.setdefault(bool(room.is_ac), []).append(room)
            variants = [
                (ac_flag, ac_buckets[ac_flag])
                for ac_flag in (True, False)
                if ac_flag in ac_buckets
            ]

        for ac_flag, variant_rooms in variants:
            # Filter operationally bookable rooms (never expose cleaning/maintenance/out_of_service as available).
            op_rooms = [r for r in variant_rooms if is_room_operationally_bookable(r)]

            has_pkg_mode = (
                ac_flag is not None
                and has_active_package_rules_for_option(
                    branch_id=category.branch_id,
                    category_id=category.id,
                    is_ac=bool(ac_flag),
                )
            )
            pricing_packages = (
                list_public_pricing_packages_for_option(
                    branch_id=category.branch_id,
                    category_id=category.id,
                    is_ac=bool(ac_flag),
                    check_in_at=check_in_at,
                    guest_count=guest_count or 1,
                    fallback_max_occupancy=category.max_occupancy,
                )
                if has_pkg_mode and ac_flag is not None
                else []
            )
            weekday_offers = (
                list_public_weekday_offers_for_option(
                    branch_id=category.branch_id,
                    category_id=category.id,
                    is_ac=bool(ac_flag),
                    guest_count=guest_count or 1,
                    fallback_max_occupancy=category.max_occupancy,
                )
                if has_pkg_mode and ac_flag is not None
                else []
            )
            matched_package = None
            if has_pkg_mode and duration_units is not None:
                target_pkg_hours = (
                    duration_units if booking_type == "hourly" else duration_units * 24
                )
                for pkg in pricing_packages:
                    if pkg["duration_hours"] == target_pkg_hours:
                        matched_package = pkg
                        break

            pkg_max_occupancy = None
            if matched_package is not None:
                pkg_max_occupancy = matched_package.get("max_occupancy")
            elif pricing_packages:
                pkg_maxes = [
                    p["max_occupancy"]
                    for p in pricing_packages
                    if p.get("max_occupancy") is not None
                ]
                if pkg_maxes:
                    pkg_max_occupancy = max(pkg_maxes)

            if guest_count is not None:
                if has_pkg_mode and matched_package is not None and matched_package.get("max_occupancy") is not None:
                    cap_rooms = (
                        op_rooms if matched_package["max_occupancy"] >= guest_count else []
                    )
                elif has_pkg_mode and pkg_max_occupancy is not None:
                    cap_rooms = op_rooms if pkg_max_occupancy >= guest_count else []
                else:
                    cap_rooms = [
                        r
                        for r in op_rooms
                        if (r.effective_max_occupancy or category.max_occupancy) >= guest_count
                    ]
            else:
                cap_rooms = op_rooms

            slot_rooms = (
                [r for r in cap_rooms if r.id not in overlapping_room_ids]
                if check_in_at is not None and check_out_at is not None
                else cap_rooms
            )
            if has_pkg_mode:
                duration_eligible_rooms = (
                    slot_rooms
                    if (duration_units is None or matched_package is not None)
                    else []
                )
            elif duration_units is not None and booking_type == "hourly":
                duration_eligible_rooms = [
                    r
                    for r in slot_rooms
                    if (r.effective_min_booking_hours or category.min_booking_hours) <= duration_units
                ]
            else:
                duration_eligible_rooms = slot_rooms

            hourly_rate_dec = _select_positive_rate(
                [r.effective_hourly_rate for r in op_rooms]
                if op_rooms
                else (
                    [r.effective_hourly_rate for r in variant_rooms]
                    if variant_rooms
                    else [category.base_hourly_rate]
                )
            )
            full_day_rate_dec = _select_positive_rate(
                [r.effective_full_day_rate for r in op_rooms]
                if op_rooms
                else (
                    [r.effective_full_day_rate for r in variant_rooms]
                    if variant_rooms
                    else [category.base_full_day_rate]
                )
            )

            if has_pkg_mode and pricing_packages:
                min_booking_hours = min(p["duration_hours"] for p in pricing_packages)
            else:
                min_booking_hours = (
                    min(
                        (r.effective_min_booking_hours or category.min_booking_hours)
                        for r in (op_rooms or variant_rooms)
                    )
                    if (op_rooms or variant_rooms)
                    else category.min_booking_hours
                )

            room_max_occupancy = (
                max(
                    (r.effective_max_occupancy or category.max_occupancy)
                    for r in (op_rooms or variant_rooms)
                )
                if (op_rooms or variant_rooms)
                else category.max_occupancy
            )
            max_occupancy = pkg_max_occupancy if (has_pkg_mode and pkg_max_occupancy is not None) else room_max_occupancy

            amenities: list[str] = []
            seen_amenities: set[str] = set()
            for r in variant_rooms:
                for item in r.amenities or []:
                    key = item.lower()
                    if key not in seen_amenities:
                        seen_amenities.add(key)
                        amenities.append(item)

            if has_pkg_mode:
                if duration_units is not None:
                    is_price_configured = matched_package is not None
                    unit_rate_float = (
                        float(matched_package["package_price"])
                        if matched_package is not None
                        else None
                    )
                    estimated_total_float = (
                        float(matched_package["calculated_total"])
                        if matched_package is not None
                        else None
                    )
                    meets_min_duration = matched_package is not None
                else:
                    is_price_configured = len(pricing_packages) > 0
                    unit_rate_float = (
                        min(float(p["package_price"]) for p in pricing_packages)
                        if pricing_packages
                        else None
                    )
                    estimated_total_float = None
                    meets_min_duration = True
                bookable_rooms = duration_eligible_rooms if is_price_configured else []
            else:
                target_rate_dec = hourly_rate_dec if booking_type == "hourly" else full_day_rate_dec
                is_price_configured = target_rate_dec is not None and target_rate_dec > ZERO_MONEY

                if booking_type == "hourly":
                    bookable_rooms = [
                        r
                        for r in duration_eligible_rooms
                        if r.effective_hourly_rate is not None and to_money_decimal(r.effective_hourly_rate) > ZERO_MONEY
                    ]
                else:
                    bookable_rooms = [
                        r
                        for r in duration_eligible_rooms
                        if r.effective_full_day_rate is not None and to_money_decimal(r.effective_full_day_rate) > ZERO_MONEY
                    ]

                estimated_total_float = None
                unit_rate_float = (
                    float(target_rate_dec) if target_rate_dec is not None else None
                )
                if is_price_configured and duration_units is not None and duration_units >= 1:
                    est_dec = (target_rate_dec * Decimal(duration_units)).quantize(CENT)
                    if est_dec <= MAX_CURRENCY_AMOUNT:
                        estimated_total_float = float(est_dec)

                meets_min_duration = (
                    duration_units is None
                    or booking_type != "hourly"
                    or duration_units >= min_booking_hours
                )

            # Count reflects rooms free for the slot & guest count (and if priced rooms exist, priced count).
            available_rooms_count = len(bookable_rooms) if is_price_configured else len(slot_rooms)
            meets_occupancy = guest_count is None or max_occupancy >= guest_count
            if has_pkg_mode and not meets_occupancy:
                estimated_total_float = None

            is_bookable = bool(
                is_price_configured
                and len(bookable_rooms) > 0
                and meets_occupancy
                and meets_min_duration
            )

            ac_key = "ac" if ac_flag is True else ("non_ac" if ac_flag is False else "all")
            ac_label = "AC" if ac_flag is True else ("Non-AC" if ac_flag is False else None)

            branch_obj = category.branch
            options.append(
                {
                    "option_key": f"{category.id}:{ac_key}",
                    "category_id": category.id,
                    "branch_id": category.branch_id,
                    "name": category.name,
                    "description": sanitize_public_category_description(category.description),
                    "is_ac": ac_flag,
                    "ac_label": ac_label,
                    "pricing_mode": "package" if has_pkg_mode else booking_type,
                    "pricing_packages": pricing_packages,
                    "weekday_offers": weekday_offers,
                    "matched_package": matched_package,
                    "hourly_rate": float(hourly_rate_dec) if (not has_pkg_mode and hourly_rate_dec is not None) else None,
                    "full_day_rate": float(full_day_rate_dec) if (not has_pkg_mode and full_day_rate_dec is not None) else None,
                    "min_booking_hours": min_booking_hours,
                    "max_occupancy": max_occupancy,
                    "amenities": amenities,
                    "is_price_configured": is_price_configured,
                    "price_status": "configured" if is_price_configured else "not_configured",
                    "available_rooms_count": available_rooms_count,
                    "bookable_rooms_count": len(bookable_rooms),
                    "is_bookable": is_bookable,
                    "meets_occupancy": meets_occupancy,
                    "meets_min_duration": meets_min_duration,
                    "booking_type": booking_type if duration_units is not None else None,
                    "duration_units": duration_units,
                    "unit_rate": unit_rate_float,
                    "estimated_total": estimated_total_float,
                    "branch": (
                        {
                            "id": branch_obj.id,
                            "name": branch_obj.name,
                            "code": branch_obj.code,
                            "city": branch_obj.city,
                        }
                        if branch_obj is not None
                        else None
                    ),
                }
            )

    return options, None
