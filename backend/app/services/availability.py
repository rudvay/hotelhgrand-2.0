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

MAX_CURRENCY_AMOUNT = Decimal("99999999.99")
ZERO_MONEY = Decimal("0.00")
CENT = Decimal("0.01")
SUPPORTED_CURRENCY = "INR"
SUCCESSFUL_PAYMENT_STATUSES = ("completed", "partially_refunded", "refunded")
BLOCKING_BOOKING_STATUSES = ("confirmed", "checked_in")
UNBOOKABLE_ROOM_STATUSES = ("cleaning", "maintenance", "out_of_service")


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

    total_amount = (unit_rate * Decimal(duration_units)).quantize(CENT)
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

    if room.status in UNBOOKABLE_ROOM_STATUSES:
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
                selectinload(Booking.room).selectinload(Room.category),
                selectinload(Booking.customer),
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
    """Check if confirmed or checked_in bookings overlap [check_in_at, check_out_at)."""
    stmt = db.select(Booking.id).where(
        Booking.room_id == room_id,
        Booking.status.in_(BLOCKING_BOOKING_STATUSES),
        Booking.check_in_at < check_out_at,
        Booking.check_out_at > check_in_at,
    )
    if exclude_booking_id is not None:
        stmt = stmt.where(Booking.id != exclude_booking_id)
    if lock_rows:
        stmt = stmt.with_for_update()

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
    lock_rows: bool = True,
) -> tuple | None:
    """Ensure room status and active flag do not conflict with room bookings.

    Callers mutating Room should lock the Room row first via ``lock_room_for_update``
    before invoking this helper with ``lock_rows=True`` to preserve Room -> Booking order.
    """
    checked_in_stmt = db.select(Booking.id).where(
        Booking.room_id == room_id,
        Booking.status == "checked_in",
    )
    if lock_rows:
        checked_in_stmt = checked_in_stmt.with_for_update()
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
    if lock_rows:
        upcoming_stmt = upcoming_stmt.with_for_update()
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
) -> list[Room]:
    """Query all bookable rooms without overlapping blocking bookings in [check_in_at, check_out_at)."""
    overlapping_subq = (
        db.select(Booking.id)
        .where(
            Booking.room_id == Room.id,
            Booking.status.in_(BLOCKING_BOOKING_STATUSES),
            Booking.check_in_at < check_out_at,
            Booking.check_out_at > check_in_at,
        )
        .exists()
    )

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
