import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from flask import Blueprint, jsonify, request
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.auth.decorators import (
    authenticated_required,
    authorize_branch_access,
    get_current_user,
    roles_required,
)
from app.extensions import db
from app.models import (
    BOOKING_STATUSES,
    BOOKING_TYPES,
    Booking,
    Branch,
    Room,
    User,
)
from app.models.base import utcnow
from app.routes.helpers import (
    MAX_CURRENCY_AMOUNT,
    get_json_body,
    json_error,
    parse_int,
    resolve_authorized_branch,
)

bookings_bp = Blueprint("bookings", __name__, url_prefix="/api/bookings")

BLOCKING_BOOKING_STATUSES = ("confirmed", "checked_in")
EDITABLE_BOOKING_STATUSES = ("pending", "confirmed")
HISTORY_BOOKING_STATUSES = ("checked_out", "cancelled", "no_show")


def _format_dt(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def serialize_booking(booking: Booking) -> dict:
    """Serialize a Booking model into a JSON-safe dictionary."""
    data = {
        "id": booking.id,
        "booking_reference": booking.booking_reference,
        "branch_id": booking.branch_id,
        "room_id": booking.room_id,
        "user_id": booking.user_id,
        "booking_type": booking.booking_type,
        "status": booking.status,
        "check_in_at": _format_dt(booking.check_in_at),
        "check_out_at": _format_dt(booking.check_out_at),
        "actual_check_in_at": _format_dt(booking.actual_check_in_at),
        "actual_check_out_at": _format_dt(booking.actual_check_out_at),
        "guest_count": booking.guest_count,
        "duration_units": booking.duration_units,
        "unit_rate": float(booking.unit_rate),
        "total_amount": float(booking.total_amount),
        "special_requests": booking.special_requests,
        "cancellation_reason": booking.cancellation_reason,
        "created_at": _format_dt(booking.created_at),
        "updated_at": _format_dt(booking.updated_at),
    }
    if booking.room is not None:
        data["room"] = {
            "id": booking.room.id,
            "room_number": booking.room.room_number,
            "floor": booking.room.floor,
            "status": booking.room.status,
            "category_id": booking.room.category_id,
            "category_name": booking.room.category.name if booking.room.category else None,
        }
    if booking.customer is not None:
        data["customer"] = {
            "id": booking.customer.id,
            "full_name": booking.customer.full_name,
            "email": booking.customer.email,
            "phone": booking.customer.phone,
        }
    return data


def _generate_booking_reference() -> str:
    return f"HGR-{uuid.uuid4().hex[:12].upper()}"


def _parse_utc_datetime(value, field_name: str) -> tuple[datetime | None, tuple | None]:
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


def _validate_booking_type(value) -> tuple[str | None, tuple | None]:
    if not isinstance(value, str) or value.strip() not in BOOKING_TYPES:
        return None, json_error(
            "validation_error",
            f"booking_type must be one of: {', '.join(BOOKING_TYPES)}.",
            400,
        )
    return value.strip(), None


def _validate_booking_status(value, allowed=BOOKING_STATUSES) -> tuple[str | None, tuple | None]:
    if not isinstance(value, str) or value.strip() not in allowed:
        return None, json_error(
            "validation_error",
            f"status must be one of: {', '.join(allowed)}.",
            400,
        )
    return value.strip(), None


def _compute_duration_and_pricing(
    booking_type: str,
    check_in_at: datetime,
    check_out_at: datetime,
    room: Room,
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
    category = room.category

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
        if duration_units < 1 or duration_units < category.min_booking_hours:
            return (
                None,
                None,
                None,
                json_error(
                    "validation_error",
                    f"Hourly booking duration must be at least {category.min_booking_hours} hour(s).",
                    400,
                ),
            )
        unit_rate = Decimal(str(category.base_hourly_rate)).quantize(Decimal("0.01"))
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
        unit_rate = Decimal(str(category.base_full_day_rate)).quantize(Decimal("0.01"))

    total_amount = (unit_rate * Decimal(duration_units)).quantize(Decimal("0.01"))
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


def _validate_room_and_category_bookable(room: Room | None) -> tuple | None:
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

    if room.status in ("maintenance", "out_of_service"):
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


def _has_overlapping_blocking_booking(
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


def _can_access_booking(booking: Booking, user: User) -> bool:
    if user.role == "owner":
        return True
    if user.role == "branch_manager":
        return user.branch_id is not None and booking.branch_id == user.branch_id
    if user.role == "customer":
        return booking.user_id == user.id
    return False


def _load_authorized_booking(booking_id: int, user: User) -> tuple[Booking | None, tuple | None]:
    booking = db.session.execute(
        db.select(Booking)
        .options(
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.customer),
        )
        .where(Booking.id == booking_id)
    ).scalar_one_or_none()
    if booking is None:
        return None, json_error("not_found", "Booking was not found.", 404)

    if not _can_access_booking(booking, user):
        return None, json_error("forbidden", "You do not have access to this booking.", 403)

    return booking, None


def _lock_room_for_update(room_id: int) -> Room | None:
    """Acquire a row lock on Room during state-sensitive booking transitions."""
    return db.session.execute(
        db.select(Room)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .where(Room.id == room_id)
        .with_for_update()
    ).scalar_one_or_none()


def _lock_room_and_reload_booking(
    booking_id: int,
    room_id: int,
) -> tuple[Room | None, Booking | None]:
    """Acquire Room then Booking locks in Room -> Booking order using current reads."""
    room = _lock_room_for_update(room_id)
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


@bookings_bp.route("", methods=["POST"])
@authenticated_required
def create_booking():
    """Create a pending hourly or full-day booking with server-computed pricing."""
    current_user = get_current_user()
    payload, err = get_json_body()
    if err is not None:
        return err

    if current_user.role == "customer":
        supplied_user_id = payload.get("user_id")
        if supplied_user_id is not None:
            parsed_uid, uid_err = parse_int(supplied_user_id, "user_id", required=True, minimum=1)
            if uid_err is not None:
                return uid_err
            if parsed_uid != current_user.id:
                return json_error(
                    "forbidden",
                    "Customers can only create bookings for themselves.",
                    403,
                )
        target_customer = current_user
    elif current_user.role in ("owner", "branch_manager"):
        target_user_id, uid_err = parse_int(
            payload.get("user_id"),
            "user_id",
            required=True,
            minimum=1,
        )
        if uid_err is not None:
            return uid_err
        target_customer = db.session.get(User, target_user_id)
        if target_customer is None:
            return json_error("user_not_found", "Target customer was not found.", 404)
        if target_customer.role != "customer":
            return json_error(
                "validation_error",
                "Bookings can only be created for customer accounts.",
                400,
            )
        if not target_customer.is_active:
            return json_error(
                "user_inactive",
                "Target customer account is inactive.",
                400,
            )
    else:
        return json_error("forbidden", "You do not have permission to create bookings.", 403)

    room_id, room_err = parse_int(payload.get("room_id"), "room_id", required=True, minimum=1)
    if room_err is not None:
        return room_err

    room = db.session.execute(
        db.select(Room)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .where(Room.id == room_id)
    ).scalar_one_or_none()

    if room is None:
        return json_error("room_not_found", "Room was not found.", 404)

    if current_user.role == "branch_manager":
        if payload.get("branch_id") is not None:
            supplied_branch_id, b_err = parse_int(
                payload.get("branch_id"),
                "branch_id",
                required=True,
                minimum=1,
            )
            if b_err is not None:
                return b_err
            if supplied_branch_id != current_user.branch_id:
                return json_error("forbidden", "You do not have access to this branch.", 403)
        if room.branch_id != current_user.branch_id:
            return json_error("forbidden", "You do not have access to this branch.", 403)
    elif payload.get("branch_id") is not None:
        supplied_branch_id, b_err = parse_int(
            payload.get("branch_id"),
            "branch_id",
            required=True,
            minimum=1,
        )
        if b_err is not None:
            return b_err
        if supplied_branch_id != room.branch_id:
            return json_error(
                "branch_mismatch",
                "Supplied branch_id does not match the selected room's branch.",
                400,
            )

    bookable_err = _validate_room_and_category_bookable(room)
    if bookable_err is not None:
        return bookable_err

    booking_type, type_err = _validate_booking_type(payload.get("booking_type"))
    if type_err is not None:
        return type_err

    check_in_at, ci_err = _parse_utc_datetime(payload.get("check_in_at"), "check_in_at")
    if ci_err is not None:
        return ci_err

    check_out_at, co_err = _parse_utc_datetime(payload.get("check_out_at"), "check_out_at")
    if co_err is not None:
        return co_err

    duration_units, unit_rate, total_amount, pricing_err = _compute_duration_and_pricing(
        booking_type,
        check_in_at,
        check_out_at,
        room,
    )
    if pricing_err is not None:
        return pricing_err

    if "guest_count" in payload:
        guest_count, gc_err = parse_int(
            payload.get("guest_count"),
            "guest_count",
            required=True,
            minimum=1,
        )
        if gc_err is not None:
            return gc_err
    else:
        guest_count = 1

    if guest_count > room.category.max_occupancy:
        return json_error(
            "validation_error",
            f"guest_count cannot exceed room category max_occupancy ({room.category.max_occupancy}).",
            400,
        )

    special_requests = payload.get("special_requests")
    if special_requests is not None and not isinstance(special_requests, str):
        return json_error("validation_error", "special_requests must be a string.", 400)

    if _has_overlapping_blocking_booking(room.id, check_in_at, check_out_at):
        return json_error(
            "booking_conflict",
            "Room is not available for the requested time slot.",
            409,
        )

    booking = Booking(
        booking_reference=_generate_booking_reference(),
        branch_id=room.branch_id,
        room_id=room.id,
        user_id=target_customer.id,
        booking_type=booking_type,
        status="pending",
        check_in_at=check_in_at,
        check_out_at=check_out_at,
        guest_count=guest_count,
        duration_units=duration_units,
        unit_rate=unit_rate,
        total_amount=total_amount,
        special_requests=special_requests.strip() if isinstance(special_requests, str) else None,
    )

    try:
        db.session.add(booking)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not create booking due to a conflict.", 409)

    created_booking = db.session.execute(
        db.select(Booking)
        .options(
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.customer),
        )
        .where(Booking.id == booking.id)
    ).scalar_one()

    return (
        jsonify(
            {
                "message": "Booking created successfully.",
                "booking": serialize_booking(created_booking),
            }
        ),
        201,
    )


def _query_bookings_for_user(
    current_user: User,
    *,
    allowed_statuses: tuple[str, ...] = BOOKING_STATUSES,
    enforce_statuses: tuple[str, ...] | None = None,
):
    """Shared list/history query builder enforcing role and branch authorization."""
    stmt = (
        db.select(Booking)
        .options(
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.customer),
        )
        .order_by(Booking.check_in_at.desc(), Booking.id.desc())
    )

    if enforce_statuses is not None:
        stmt = stmt.where(Booking.status.in_(enforce_statuses))

    raw_branch_id = request.args.get("branch_id")
    if current_user.role == "owner":
        branch, b_err = resolve_authorized_branch(
            raw_branch_id,
            current_user,
            required_for_owner=False,
            allow_inactive_for_owner=True,
        )
        if b_err is not None:
            return None, b_err
        if branch is not None:
            stmt = stmt.where(Booking.branch_id == branch.id)
    elif current_user.role == "branch_manager":
        branch, b_err = resolve_authorized_branch(
            raw_branch_id,
            current_user,
            required_for_owner=False,
            allow_inactive_for_owner=False,
        )
        if b_err is not None:
            return None, b_err
        stmt = stmt.where(Booking.branch_id == branch.id)
    elif current_user.role == "customer":
        stmt = stmt.where(Booking.user_id == current_user.id)
        if raw_branch_id is not None and raw_branch_id != "":
            branch_id, b_err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
            if b_err is not None:
                return None, b_err
            stmt = stmt.where(Booking.branch_id == branch_id)
    else:
        return None, json_error("forbidden", "You do not have permission to view bookings.", 403)

    room_id, room_err = parse_int(request.args.get("room_id"), "room_id", required=False, minimum=1)
    if room_err is not None:
        return None, room_err
    if room_id is not None:
        stmt = stmt.where(Booking.room_id == room_id)

    raw_user_id = request.args.get("user_id")
    if raw_user_id is not None and raw_user_id != "":
        filter_user_id, uid_err = parse_int(raw_user_id, "user_id", required=True, minimum=1)
        if uid_err is not None:
            return None, uid_err
        if current_user.role == "customer" and filter_user_id != current_user.id:
            return None, json_error(
                "forbidden",
                "Customers can only view their own bookings.",
                403,
            )
        stmt = stmt.where(Booking.user_id == filter_user_id)

    raw_status = request.args.get("status")
    if raw_status is not None and raw_status != "":
        status_filter, status_err = _validate_booking_status(raw_status, allowed=allowed_statuses)
        if status_err is not None:
            return None, status_err
        stmt = stmt.where(Booking.status == status_filter)

    raw_type = request.args.get("booking_type")
    if raw_type is not None and raw_type != "":
        type_filter, type_err = _validate_booking_type(raw_type)
        if type_err is not None:
            return None, type_err
        stmt = stmt.where(Booking.booking_type == type_filter)

    bookings = db.session.execute(stmt).scalars().all()
    return bookings, None


@bookings_bp.route("", methods=["GET"])
@authenticated_required
def list_bookings():
    """List bookings scoped by caller role and optional filters."""
    current_user = get_current_user()
    bookings, err = _query_bookings_for_user(current_user)
    if err is not None:
        return err
    return jsonify({"bookings": [serialize_booking(b) for b in bookings]}), 200


@bookings_bp.route("/history", methods=["GET"])
@authenticated_required
def list_booking_history():
    """List terminal booking history (checked_out, cancelled, no_show) scoped by role."""
    current_user = get_current_user()
    bookings, err = _query_bookings_for_user(
        current_user,
        allowed_statuses=HISTORY_BOOKING_STATUSES,
        enforce_statuses=HISTORY_BOOKING_STATUSES,
    )
    if err is not None:
        return err
    return jsonify({"bookings": [serialize_booking(b) for b in bookings]}), 200


@bookings_bp.route("/<int:booking_id>", methods=["GET"])
@authenticated_required
def get_booking(booking_id: int):
    """Fetch a single booking if authorized."""
    current_user = get_current_user()
    booking, err = _load_authorized_booking(booking_id, current_user)
    if err is not None:
        return err
    return jsonify({"booking": serialize_booking(booking)}), 200


@bookings_bp.route("/<int:booking_id>", methods=["PUT"])
@authenticated_required
def update_booking(booking_id: int):
    """Update permitted booking details for pending or confirmed bookings."""
    current_user = get_current_user()
    initial_booking, err = _load_authorized_booking(booking_id, current_user)
    if err is not None:
        return err

    room, booking = _lock_room_and_reload_booking(booking_id, initial_booking.room_id)
    if booking is None:
        db.session.rollback()
        return json_error("not_found", "Booking was not found.", 404)

    if not _can_access_booking(booking, current_user):
        db.session.rollback()
        return json_error("forbidden", "You do not have access to this booking.", 403)

    if booking.status not in EDITABLE_BOOKING_STATUSES:
        db.session.rollback()
        return json_error(
            "invalid_transition",
            f"Bookings in status {booking.status!r} cannot be edited.",
            409,
        )

    payload, body_err = get_json_body()
    if body_err is not None:
        db.session.rollback()
        return body_err

    if "branch_id" in payload and payload.get("branch_id") is not None:
        supplied_branch_id, b_err = parse_int(payload.get("branch_id"), "branch_id", required=True, minimum=1)
        if b_err is not None:
            db.session.rollback()
            return b_err
        if supplied_branch_id != booking.branch_id:
            db.session.rollback()
            if current_user.role == "branch_manager":
                return json_error("forbidden", "You do not have access to this branch.", 403)
            return json_error(
                "invalid_update",
                "Cannot change branch_id on an existing booking.",
                400,
            )

    if "room_id" in payload and payload.get("room_id") is not None:
        supplied_room_id, r_err = parse_int(payload.get("room_id"), "room_id", required=True, minimum=1)
        if r_err is not None:
            db.session.rollback()
            return r_err
        if supplied_room_id != booking.room_id:
            db.session.rollback()
            return json_error(
                "invalid_update",
                "Cannot change room_id on an existing booking.",
                400,
            )

    if "user_id" in payload and payload.get("user_id") is not None:
        supplied_uid, u_err = parse_int(payload.get("user_id"), "user_id", required=True, minimum=1)
        if u_err is not None:
            db.session.rollback()
            return u_err
        if supplied_uid != booking.user_id:
            db.session.rollback()
            return json_error(
                "invalid_update",
                "Cannot reassign an existing booking to another user.",
                400,
            )

    if "status" in payload and payload.get("status") != booking.status:
        db.session.rollback()
        return json_error(
            "invalid_update",
            "Use the dedicated lifecycle endpoints to change booking status.",
            400,
        )

    schedule_or_type_changed = False
    target_type = booking.booking_type
    if "booking_type" in payload:
        target_type, type_err = _validate_booking_type(payload.get("booking_type"))
        if type_err is not None:
            db.session.rollback()
            return type_err
        if target_type != booking.booking_type:
            schedule_or_type_changed = True

    current_check_in = booking.check_in_at
    if current_check_in.tzinfo is None:
        current_check_in = current_check_in.replace(tzinfo=timezone.utc)
    current_check_out = booking.check_out_at
    if current_check_out.tzinfo is None:
        current_check_out = current_check_out.replace(tzinfo=timezone.utc)

    target_check_in = current_check_in
    if "check_in_at" in payload:
        target_check_in, ci_err = _parse_utc_datetime(payload.get("check_in_at"), "check_in_at")
        if ci_err is not None:
            db.session.rollback()
            return ci_err
        if target_check_in != current_check_in:
            schedule_or_type_changed = True

    target_check_out = current_check_out
    if "check_out_at" in payload:
        target_check_out, co_err = _parse_utc_datetime(payload.get("check_out_at"), "check_out_at")
        if co_err is not None:
            db.session.rollback()
            return co_err
        if target_check_out != current_check_out:
            schedule_or_type_changed = True

    if room is None or room.category is None:
        db.session.rollback()
        return json_error("room_not_found", "Associated room or category was not found.", 404)

    if "guest_count" in payload:
        guest_count, gc_err = parse_int(
            payload.get("guest_count"),
            "guest_count",
            required=True,
            minimum=1,
        )
        if gc_err is not None:
            db.session.rollback()
            return gc_err
        if guest_count > room.category.max_occupancy:
            db.session.rollback()
            return json_error(
                "validation_error",
                f"guest_count cannot exceed room category max_occupancy ({room.category.max_occupancy}).",
                400,
            )
        booking.guest_count = guest_count

    if "special_requests" in payload:
        special_requests = payload.get("special_requests")
        if special_requests is not None and not isinstance(special_requests, str):
            db.session.rollback()
            return json_error("validation_error", "special_requests must be a string.", 400)
        booking.special_requests = special_requests.strip() if isinstance(special_requests, str) else None

    if schedule_or_type_changed:
        bookable_err = _validate_room_and_category_bookable(room)
        if bookable_err is not None:
            db.session.rollback()
            return bookable_err

        duration_units, unit_rate, total_amount, pricing_err = _compute_duration_and_pricing(
            target_type,
            target_check_in,
            target_check_out,
            room,
        )
        if pricing_err is not None:
            db.session.rollback()
            return pricing_err

        if _has_overlapping_blocking_booking(
            room.id,
            target_check_in,
            target_check_out,
            exclude_booking_id=booking.id,
            lock_rows=True,
        ):
            db.session.rollback()
            return json_error(
                "booking_conflict",
                "Room is not available for the requested time slot.",
                409,
            )

        booking.booking_type = target_type
        booking.check_in_at = target_check_in
        booking.check_out_at = target_check_out
        booking.duration_units = duration_units
        booking.unit_rate = unit_rate
        booking.total_amount = total_amount

    try:
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not update booking due to a conflict.", 409)

    return (
        jsonify(
            {
                "message": "Booking updated successfully.",
                "booking": serialize_booking(booking),
            }
        ),
        200,
    )


@bookings_bp.route("/<int:booking_id>/confirm", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def confirm_booking(booking_id: int):
    """Confirm a pending booking after locking the room row and rechecking availability."""
    current_user = get_current_user()
    initial_booking = db.session.get(Booking, booking_id)
    if initial_booking is None:
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(initial_booking.branch_id, current_user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    room, booking = _lock_room_and_reload_booking(booking_id, initial_booking.room_id)
    if booking is None:
        db.session.rollback()
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(booking.branch_id, current_user):
        db.session.rollback()
        return json_error("forbidden", "You do not have access to this branch.", 403)

    if booking.status != "pending":
        db.session.rollback()
        return json_error(
            "invalid_transition",
            f"Cannot confirm booking in status {booking.status!r}.",
            409,
        )

    bookable_err = _validate_room_and_category_bookable(room)
    if bookable_err is not None:
        db.session.rollback()
        return bookable_err

    check_in = booking.check_in_at
    check_out = booking.check_out_at
    if _has_overlapping_blocking_booking(
        room.id,
        check_in,
        check_out,
        exclude_booking_id=booking.id,
        lock_rows=True,
    ):
        db.session.rollback()
        return json_error(
            "booking_conflict",
            "Room is not available for the requested time slot.",
            409,
        )

    booking.status = "confirmed"
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("booking_conflict", "Could not confirm booking due to a conflict.", 409)

    refreshed, _ = _load_authorized_booking(booking.id, current_user)
    return (
        jsonify(
            {
                "message": "Booking confirmed successfully.",
                "booking": serialize_booking(refreshed),
            }
        ),
        200,
    )


@bookings_bp.route("/<int:booking_id>/check-in", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def check_in_booking(booking_id: int):
    """Check in a confirmed booking and synchronize room status to occupied."""
    current_user = get_current_user()
    initial_booking = db.session.get(Booking, booking_id)
    if initial_booking is None:
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(initial_booking.branch_id, current_user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    room, booking = _lock_room_and_reload_booking(booking_id, initial_booking.room_id)
    if booking is None:
        db.session.rollback()
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(booking.branch_id, current_user):
        db.session.rollback()
        return json_error("forbidden", "You do not have access to this branch.", 403)

    if booking.status != "confirmed":
        db.session.rollback()
        return json_error(
            "invalid_transition",
            f"Cannot check in booking in status {booking.status!r}.",
            409,
        )

    bookable_err = _validate_room_and_category_bookable(room)
    if bookable_err is not None:
        db.session.rollback()
        return bookable_err

    if room.status != "available":
        db.session.rollback()
        return json_error(
            "room_unavailable",
            f"Room cannot be checked in while status is {room.status!r}.",
            409,
        )

    other_checked_in = (
        db.session.execute(
            db.select(Booking.id)
            .where(
                Booking.room_id == room.id,
                Booking.status == "checked_in",
                Booking.id != booking.id,
            )
            .with_for_update()
            .limit(1)
        ).scalar_one_or_none()
        is not None
    )
    if other_checked_in:
        db.session.rollback()
        return json_error(
            "booking_conflict",
            "Room already has an active checked-in booking.",
            409,
        )

    booking.status = "checked_in"
    booking.actual_check_in_at = utcnow()
    room.status = "occupied"

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("booking_conflict", "Could not check in booking due to a conflict.", 409)

    refreshed, _ = _load_authorized_booking(booking.id, current_user)
    return (
        jsonify(
            {
                "message": "Guest checked in successfully.",
                "booking": serialize_booking(refreshed),
            }
        ),
        200,
    )


@bookings_bp.route("/<int:booking_id>/check-out", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def check_out_booking(booking_id: int):
    """Check out a checked_in booking and synchronize room status to available."""
    current_user = get_current_user()
    initial_booking = db.session.get(Booking, booking_id)
    if initial_booking is None:
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(initial_booking.branch_id, current_user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    room, booking = _lock_room_and_reload_booking(booking_id, initial_booking.room_id)
    if booking is None:
        db.session.rollback()
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(booking.branch_id, current_user):
        db.session.rollback()
        return json_error("forbidden", "You do not have access to this branch.", 403)

    if booking.status != "checked_in":
        db.session.rollback()
        return json_error(
            "invalid_transition",
            f"Cannot check out booking in status {booking.status!r}.",
            409,
        )

    booking.status = "checked_out"
    booking.actual_check_out_at = utcnow()
    if room is not None:
        room.status = "available"

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("booking_conflict", "Could not check out booking due to a conflict.", 409)

    refreshed, _ = _load_authorized_booking(booking.id, current_user)
    return (
        jsonify(
            {
                "message": "Guest checked out successfully.",
                "booking": serialize_booking(refreshed),
            }
        ),
        200,
    )


@bookings_bp.route("/<int:booking_id>/cancel", methods=["PATCH"])
@authenticated_required
def cancel_booking(booking_id: int):
    """Cancel a pending or confirmed booking with an optional cancellation_reason."""
    current_user = get_current_user()
    initial_booking, err = _load_authorized_booking(booking_id, current_user)
    if err is not None:
        return err

    _, booking = _lock_room_and_reload_booking(booking_id, initial_booking.room_id)
    if booking is None:
        db.session.rollback()
        return json_error("not_found", "Booking was not found.", 404)

    if not _can_access_booking(booking, current_user):
        db.session.rollback()
        return json_error("forbidden", "You do not have access to this booking.", 403)

    if booking.status not in EDITABLE_BOOKING_STATUSES:
        db.session.rollback()
        return json_error(
            "invalid_transition",
            f"Cannot cancel booking in status {booking.status!r}.",
            409,
        )

    reason = None
    if request.data and request.data.strip():
        payload, body_err = get_json_body()
        if body_err is not None:
            db.session.rollback()
            return body_err
        raw_reason = payload.get("cancellation_reason")
        if raw_reason is not None and not isinstance(raw_reason, str):
            db.session.rollback()
            return json_error("validation_error", "cancellation_reason must be a string.", 400)
        reason = raw_reason.strip() if isinstance(raw_reason, str) and raw_reason.strip() else None

    booking.status = "cancelled"
    booking.cancellation_reason = reason

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not cancel booking due to a conflict.", 409)

    return (
        jsonify(
            {
                "message": "Booking cancelled successfully.",
                "booking": serialize_booking(booking),
            }
        ),
        200,
    )


@bookings_bp.route("/<int:booking_id>/no-show", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def mark_booking_no_show(booking_id: int):
    """Mark a confirmed booking as no_show."""
    current_user = get_current_user()
    initial_booking = db.session.get(Booking, booking_id)
    if initial_booking is None:
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(initial_booking.branch_id, current_user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    _, booking = _lock_room_and_reload_booking(booking_id, initial_booking.room_id)
    if booking is None:
        db.session.rollback()
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(booking.branch_id, current_user):
        db.session.rollback()
        return json_error("forbidden", "You do not have access to this branch.", 403)

    if booking.status != "confirmed":
        db.session.rollback()
        return json_error(
            "invalid_transition",
            f"Cannot mark booking as no_show from status {booking.status!r}.",
            409,
        )

    booking.status = "no_show"
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not update booking due to a conflict.", 409)

    refreshed, _ = _load_authorized_booking(booking.id, current_user)
    return (
        jsonify(
            {
                "message": "Booking marked as no_show.",
                "booking": serialize_booking(refreshed),
            }
        ),
        200,
    )
