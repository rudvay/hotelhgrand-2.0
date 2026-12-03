import uuid
from datetime import datetime, timedelta, timezone

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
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
    Booking,
    Room,
    User,
)
from app.models.base import utcnow
from app.routes.helpers import (
    INT32_MAX,
    escape_like_pattern,
    get_json_body,
    json_error,
    paginate_select,
    parse_date_range,
    parse_int,
    parse_pagination_params,
    resolve_authorized_branch,
)
from app.services.availability import (
    BLOCKING_BOOKING_STATUSES,
    SUPPORTED_CURRENCY,
    compute_booking_balance,
    compute_duration_and_pricing,
    has_overlapping_blocking_booking,
    is_room_available,
    lock_booking_payments_for_update,
    lock_room_and_booking,
    lock_room_for_update,
    parse_utc_datetime,
    to_money_decimal,
    validate_booking_source,
    validate_booking_type,
    validate_room_and_category_bookable,
)

bookings_bp = Blueprint("bookings", __name__, url_prefix="/api/bookings")

EDITABLE_BOOKING_STATUSES = ("pending", "confirmed")
HISTORY_BOOKING_STATUSES = ("checked_out", "cancelled", "no_show")


def _database_error_response(operation: str):
    db.session.rollback()
    current_app.logger.exception("Database error during %s", operation)
    return json_error(
        "database_error",
        "A database error occurred while processing the booking request.",
        503,
    )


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
        "booking_source": booking.booking_source,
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
            "is_ac": bool(booking.room.is_ac),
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


def _validate_booking_status(value, allowed=BOOKING_STATUSES) -> tuple[str | None, tuple | None]:
    if not isinstance(value, str) or value.strip() not in allowed:
        return None, json_error(
            "validation_error",
            f"status must be one of: {', '.join(allowed)}.",
            400,
        )
    return value.strip(), None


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


@bookings_bp.route("", methods=["POST"])
@authenticated_required
def create_booking():
    """Create a pending hourly or full-day booking with Room -> Booking row locking."""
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
        target_customer_id = current_user.id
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
        target_customer_id = target_customer.id
    else:
        return json_error("forbidden", "You do not have permission to create bookings.", 403)

    room_id, room_err = parse_int(payload.get("room_id"), "room_id", required=True, minimum=1)
    if room_err is not None:
        return room_err

    supplied_branch_id = None
    if payload.get("branch_id") is not None:
        supplied_branch_id, b_err = parse_int(
            payload.get("branch_id"),
            "branch_id",
            required=True,
            minimum=1,
        )
        if b_err is not None:
            return b_err
        if current_user.role == "branch_manager" and supplied_branch_id != current_user.branch_id:
            return json_error("forbidden", "You do not have access to this branch.", 403)

    booking_type, type_err = validate_booking_type(payload.get("booking_type"))
    if type_err is not None:
        return type_err

    if "booking_source" in payload and payload.get("booking_source") is not None:
        booking_source, src_err = validate_booking_source(payload.get("booking_source"))
        if src_err is not None:
            return src_err
    else:
        booking_source = "online"

    if current_user.role == "customer" and booking_source != "online":
        return json_error(
            "forbidden",
            "Customers can only create online bookings.",
            403,
        )

    check_in_at, ci_err = parse_utc_datetime(payload.get("check_in_at"), "check_in_at")
    if ci_err is not None:
        return ci_err

    check_out_at, co_err = parse_utc_datetime(payload.get("check_out_at"), "check_out_at")
    if co_err is not None:
        return co_err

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

    special_requests = payload.get("special_requests")
    if special_requests is not None and not isinstance(special_requests, str):
        return json_error("validation_error", "special_requests must be a string.", 400)

    try:
        # Lock Room row first (Room -> Booking order) before availability/bookability checks
        room = lock_room_for_update(room_id)
        if room is None:
            db.session.rollback()
            return json_error("room_not_found", "Room was not found.", 404)

        if current_user.role == "branch_manager" and room.branch_id != current_user.branch_id:
            db.session.rollback()
            return json_error("forbidden", "You do not have access to this branch.", 403)

        if supplied_branch_id is not None and supplied_branch_id != room.branch_id:
            db.session.rollback()
            return json_error(
                "branch_mismatch",
                "Supplied branch_id does not match the selected room's branch.",
                400,
            )

        bookable_err = validate_room_and_category_bookable(room)
        if bookable_err is not None:
            db.session.rollback()
            return bookable_err

        duration_units, unit_rate, total_amount, pricing_err = compute_duration_and_pricing(
            booking_type,
            check_in_at,
            check_out_at,
            room,
        )
        if pricing_err is not None:
            db.session.rollback()
            return pricing_err

        effective_max_occ = room.effective_max_occupancy
        if effective_max_occ is not None and guest_count > effective_max_occ:
            db.session.rollback()
            return json_error(
                "validation_error",
                f"guest_count cannot exceed room max_occupancy ({effective_max_occ}).",
                400,
            )

        available, avail_err = is_room_available(
            room,
            check_in_at,
            check_out_at,
            lock_rows=True,
        )
        if not available:
            db.session.rollback()
            return avail_err

        booking = Booking(
            booking_reference=_generate_booking_reference(),
            branch_id=room.branch_id,
            room_id=room.id,
            user_id=target_customer_id,
            booking_type=booking_type,
            booking_source=booking_source,
            status="pending",
            check_in_at=check_in_at,
            check_out_at=check_out_at,
            guest_count=guest_count,
            duration_units=duration_units,
            unit_rate=unit_rate,
            total_amount=total_amount,
            special_requests=special_requests.strip() if isinstance(special_requests, str) else None,
        )

        db.session.add(booking)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not create booking due to a conflict.", 409)
    except SQLAlchemyError:
        return _database_error_response("create_booking")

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


MAX_BOOKING_SEARCH_LENGTH = 120


def _apply_date_range_filter(
    stmt,
    column,
    raw_from: str | None,
    raw_to: str | None,
    from_field: str,
    to_field: str,
):
    """Apply validated UTC date/datetime lower and upper bounds to a query column."""
    start_dt, end_dt, end_exclusive, range_err = parse_date_range(
        raw_from,
        raw_to,
        from_field,
        to_field,
    )
    if range_err is not None:
        return None, range_err
    if start_dt is not None:
        stmt = stmt.where(column >= start_dt)
    if end_dt is not None:
        stmt = stmt.where(column < end_dt if end_exclusive else column <= end_dt)
    return stmt, None


def _query_bookings_for_user(
    current_user: User,
    *,
    allowed_statuses: tuple[str, ...] = BOOKING_STATUSES,
    enforce_statuses: tuple[str, ...] | None = None,
):
    """Shared list/history query builder enforcing role, branch isolation, filters, and pagination."""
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
            return None, None, b_err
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
            return None, None, b_err
        stmt = stmt.where(Booking.branch_id == branch.id)
    elif current_user.role == "customer":
        stmt = stmt.where(Booking.user_id == current_user.id)
        if raw_branch_id is not None and raw_branch_id != "":
            branch_id, b_err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
            if b_err is not None:
                return None, None, b_err
            stmt = stmt.where(Booking.branch_id == branch_id)
    else:
        return None, None, json_error("forbidden", "You do not have permission to view bookings.", 403)

    room_id, room_err = parse_int(request.args.get("room_id"), "room_id", required=False, minimum=1)
    if room_err is not None:
        return None, None, room_err
    if room_id is not None:
        stmt = stmt.where(Booking.room_id == room_id)

    raw_user_id = request.args.get("user_id")
    if raw_user_id is not None and raw_user_id != "":
        filter_user_id, uid_err = parse_int(raw_user_id, "user_id", required=True, minimum=1)
        if uid_err is not None:
            return None, None, uid_err
        if current_user.role == "customer" and filter_user_id != current_user.id:
            return (
                None,
                None,
                json_error("forbidden", "Customers can only view their own bookings.", 403),
            )
        stmt = stmt.where(Booking.user_id == filter_user_id)

    booking_id, bkid_err = parse_int(
        request.args.get("booking_id"),
        "booking_id",
        required=False,
        minimum=1,
    )
    if bkid_err is not None:
        return None, None, bkid_err
    if booking_id is not None:
        stmt = stmt.where(Booking.id == booking_id)

    raw_ref = request.args.get("booking_reference")
    if raw_ref is not None and raw_ref.strip() != "":
        cleaned_ref = raw_ref.strip()
        if len(cleaned_ref) > 32:
            return (
                None,
                None,
                json_error(
                    "validation_error",
                    "booking_reference must not exceed 32 characters.",
                    400,
                ),
            )
        stmt = stmt.where(
            Booking.booking_reference.ilike(
                f"%{escape_like_pattern(cleaned_ref)}%", escape="\\"
            )
        )

    raw_status = request.args.get("status")
    if raw_status is not None and raw_status != "":
        status_filter, status_err = _validate_booking_status(raw_status, allowed=allowed_statuses)
        if status_err is not None:
            return None, None, status_err
        stmt = stmt.where(Booking.status == status_filter)

    raw_type = request.args.get("booking_type")
    if raw_type is not None and raw_type != "":
        type_filter, type_err = validate_booking_type(raw_type)
        if type_err is not None:
            return None, None, type_err
        stmt = stmt.where(Booking.booking_type == type_filter)

    raw_source = request.args.get("booking_source")
    if raw_source is not None and raw_source != "":
        source_filter, src_err = validate_booking_source(raw_source)
        if src_err is not None:
            return None, None, src_err
        stmt = stmt.where(Booking.booking_source == source_filter)

    raw_q = request.args.get("q")
    if raw_q is not None and raw_q.strip() != "":
        search_term = raw_q.strip()
        if len(search_term) > MAX_BOOKING_SEARCH_LENGTH:
            return (
                None,
                None,
                json_error(
                    "validation_error",
                    f"q must not exceed {MAX_BOOKING_SEARCH_LENGTH} characters.",
                    400,
                ),
            )
        pattern = f"%{escape_like_pattern(search_term)}%"
        stmt = stmt.join(User, Booking.user_id == User.id)
        search_clauses = [
            Booking.booking_reference.ilike(pattern, escape="\\"),
            User.full_name.ilike(pattern, escape="\\"),
            User.email.ilike(pattern, escape="\\"),
            User.phone.ilike(pattern, escape="\\"),
        ]
        if search_term.isdigit():
            numeric_id = int(search_term)
            if 1 <= numeric_id <= INT32_MAX:
                search_clauses.append(Booking.id == numeric_id)
        stmt = stmt.where(or_(*search_clauses))

    stmt, ci_range_err = _apply_date_range_filter(
        stmt,
        Booking.check_in_at,
        request.args.get("check_in_from"),
        request.args.get("check_in_to"),
        "check_in_from",
        "check_in_to",
    )
    if ci_range_err is not None:
        return None, None, ci_range_err

    stmt, co_range_err = _apply_date_range_filter(
        stmt,
        Booking.check_out_at,
        request.args.get("check_out_from"),
        request.args.get("check_out_to"),
        "check_out_from",
        "check_out_to",
    )
    if co_range_err is not None:
        return None, None, co_range_err

    page, limit, page_err = parse_pagination_params(default_limit=50, max_limit=100)
    if page_err is not None:
        return None, None, page_err

    bookings, pagination = paginate_select(stmt, page, limit)
    return bookings, pagination, None


@bookings_bp.route("", methods=["GET"])
@authenticated_required
def list_bookings():
    """List bookings scoped by caller role and optional filters."""
    current_user = get_current_user()
    bookings, pagination, err = _query_bookings_for_user(current_user)
    if err is not None:
        return err
    return (
        jsonify(
            {
                "bookings": [serialize_booking(b) for b in bookings],
                "pagination": pagination,
            }
        ),
        200,
    )


@bookings_bp.route("/history", methods=["GET"])
@authenticated_required
def list_booking_history():
    """List terminal booking history (checked_out, cancelled, no_show) scoped by role."""
    current_user = get_current_user()
    bookings, pagination, err = _query_bookings_for_user(
        current_user,
        allowed_statuses=HISTORY_BOOKING_STATUSES,
        enforce_statuses=HISTORY_BOOKING_STATUSES,
    )
    if err is not None:
        return err
    return (
        jsonify(
            {
                "bookings": [serialize_booking(b) for b in bookings],
                "pagination": pagination,
            }
        ),
        200,
    )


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

    payload, body_err = get_json_body()
    if body_err is not None:
        db.session.rollback()
        return body_err

    try:
        room, booking = lock_room_and_booking(booking_id, initial_booking.room_id)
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

        if "branch_id" in payload and payload.get("branch_id") is not None:
            supplied_branch_id, b_err = parse_int(
                payload.get("branch_id"), "branch_id", required=True, minimum=1
            )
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
            supplied_room_id, r_err = parse_int(
                payload.get("room_id"), "room_id", required=True, minimum=1
            )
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
            supplied_uid, u_err = parse_int(
                payload.get("user_id"), "user_id", required=True, minimum=1
            )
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

        if "booking_source" in payload and payload.get("booking_source") != booking.booking_source:
            db.session.rollback()
            return json_error(
                "invalid_update",
                "Cannot change booking_source on an existing booking.",
                400,
            )

        schedule_or_type_changed = False
        target_type = booking.booking_type
        if "booking_type" in payload:
            target_type, type_err = validate_booking_type(payload.get("booking_type"))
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
            target_check_in, ci_err = parse_utc_datetime(
                payload.get("check_in_at"), "check_in_at"
            )
            if ci_err is not None:
                db.session.rollback()
                return ci_err
            if target_check_in != current_check_in:
                schedule_or_type_changed = True

        target_check_out = current_check_out
        if "check_out_at" in payload:
            target_check_out, co_err = parse_utc_datetime(
                payload.get("check_out_at"), "check_out_at"
            )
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
            effective_max_occ = room.effective_max_occupancy
            if effective_max_occ is not None and guest_count > effective_max_occ:
                db.session.rollback()
                return json_error(
                    "validation_error",
                    f"guest_count cannot exceed room max_occupancy ({effective_max_occ}).",
                    400,
                )
            booking.guest_count = guest_count

        if "special_requests" in payload:
            special_requests = payload.get("special_requests")
            if special_requests is not None and not isinstance(special_requests, str):
                db.session.rollback()
                return json_error("validation_error", "special_requests must be a string.", 400)
            booking.special_requests = (
                special_requests.strip() if isinstance(special_requests, str) else None
            )

        if schedule_or_type_changed:
            bookable_err = validate_room_and_category_bookable(room)
            if bookable_err is not None:
                db.session.rollback()
                return bookable_err

            duration_units, unit_rate, total_amount, pricing_err = compute_duration_and_pricing(
                target_type,
                target_check_in,
                target_check_out,
                room,
            )
            if pricing_err is not None:
                db.session.rollback()
                return pricing_err

            available, avail_err = is_room_available(
                room,
                target_check_in,
                target_check_out,
                exclude_booking_id=booking.id,
                lock_rows=True,
            )
            if not available:
                db.session.rollback()
                return avail_err

            booking.booking_type = target_type
            booking.check_in_at = target_check_in
            booking.check_out_at = target_check_out
            booking.duration_units = duration_units
            booking.unit_rate = unit_rate
            booking.total_amount = total_amount

        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not update booking due to a conflict.", 409)
    except SQLAlchemyError:
        return _database_error_response("update_booking")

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
    """Confirm a pending booking after locking Room -> Booking and rechecking availability."""
    current_user = get_current_user()
    initial_booking = db.session.get(Booking, booking_id)
    if initial_booking is None:
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(initial_booking.branch_id, current_user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    try:
        room, booking = lock_room_and_booking(booking_id, initial_booking.room_id)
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

        available, avail_err = is_room_available(
            room,
            booking.check_in_at,
            booking.check_out_at,
            exclude_booking_id=booking.id,
            lock_rows=True,
        )
        if not available:
            db.session.rollback()
            return avail_err

        booking.status = "confirmed"
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("booking_conflict", "Could not confirm booking due to a conflict.", 409)
    except SQLAlchemyError:
        return _database_error_response("confirm_booking")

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

    try:
        room, booking = lock_room_and_booking(booking_id, initial_booking.room_id)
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

        bookable_err = validate_room_and_category_bookable(room)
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

        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("booking_conflict", "Could not check in booking due to a conflict.", 409)
    except SQLAlchemyError:
        return _database_error_response("check_in_booking")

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
    """Check out a checked_in booking and transition its room status to cleaning."""
    current_user = get_current_user()
    initial_booking = db.session.get(Booking, booking_id)
    if initial_booking is None:
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(initial_booking.branch_id, current_user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    try:
        room, booking = lock_room_and_booking(booking_id, initial_booking.room_id)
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
            room.status = "cleaning"

        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("booking_conflict", "Could not check out booking due to a conflict.", 409)
    except SQLAlchemyError:
        return _database_error_response("check_out_booking")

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


def _parse_extend_request(payload: dict):
    """Validate and extract either an explicit new checkout datetime or extension duration."""
    has_check_out = "check_out_at" in payload and payload.get("check_out_at") is not None
    has_new_check_out = "new_check_out_at" in payload and payload.get("new_check_out_at") is not None
    has_extend_hours = "extend_hours" in payload and payload.get("extend_hours") is not None
    has_extend_days = "extend_days" in payload and payload.get("extend_days") is not None

    has_dt = has_check_out or has_new_check_out
    has_duration = has_extend_hours or has_extend_days

    if has_dt and has_duration:
        return None, None, json_error(
            "validation_error",
            "Provide either a new checkout datetime or an extension duration, not both.",
            400,
        )
    if not has_dt and not has_duration:
        return None, None, json_error(
            "validation_error",
            "A new check_out_at (or new_check_out_at), extend_hours, or extend_days is required.",
            400,
        )

    if has_dt:
        parsed_dt = None
        if has_check_out:
            parsed_dt, ci_err = parse_utc_datetime(payload.get("check_out_at"), "check_out_at")
            if ci_err is not None:
                return None, None, ci_err
        if has_new_check_out:
            parsed_new_dt, nco_err = parse_utc_datetime(
                payload.get("new_check_out_at"), "new_check_out_at"
            )
            if nco_err is not None:
                return None, None, nco_err
            if parsed_dt is not None and parsed_new_dt != parsed_dt:
                return None, None, json_error(
                    "validation_error",
                    "Conflicting check_out_at and new_check_out_at values provided.",
                    400,
                )
            parsed_dt = parsed_new_dt
        return ("datetime", parsed_dt), None, None

    if has_extend_hours and has_extend_days:
        return None, None, json_error(
            "validation_error",
            "Provide either extend_hours or extend_days, not both.",
            400,
        )

    if has_extend_hours:
        hours, h_err = parse_int(payload.get("extend_hours"), "extend_hours", required=True, minimum=1)
        if h_err is not None:
            return None, None, h_err
        return None, ("hours", hours), None

    days, d_err = parse_int(payload.get("extend_days"), "extend_days", required=True, minimum=1)
    if d_err is not None:
        return None, None, d_err
    return None, ("days", days), None


@bookings_bp.route("/<int:booking_id>/extend", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def extend_booking(booking_id: int):
    """Extend a checked-in booking with Room -> Booking -> Payment locking and balance recalculation."""
    current_user = get_current_user()
    initial_booking = db.session.get(Booking, booking_id)
    if initial_booking is None:
        return json_error("not_found", "Booking was not found.", 404)

    if not authorize_branch_access(initial_booking.branch_id, current_user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    payload, body_err = get_json_body()
    if body_err is not None:
        return body_err

    dt_spec, duration_spec, req_err = _parse_extend_request(payload)
    if req_err is not None:
        return req_err

    try:
        # Strict lock ordering: Room -> Booking -> Payment
        room, booking = lock_room_and_booking(booking_id, initial_booking.room_id)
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
                f"Only checked_in bookings can be extended (current status: {booking.status!r}).",
                409,
            )

        bookable_err = validate_room_and_category_bookable(room)
        if bookable_err is not None:
            db.session.rollback()
            return bookable_err

        current_check_in = booking.check_in_at
        if current_check_in.tzinfo is None:
            current_check_in = current_check_in.replace(tzinfo=timezone.utc)
        current_check_out = booking.check_out_at
        if current_check_out.tzinfo is None:
            current_check_out = current_check_out.replace(tzinfo=timezone.utc)

        if dt_spec is not None:
            target_check_out = dt_spec[1]
        else:
            unit_kind, ext_units = duration_spec
            if unit_kind == "hours" and booking.booking_type != "hourly":
                db.session.rollback()
                return json_error(
                    "validation_error",
                    "extend_hours can only be used for hourly bookings.",
                    400,
                )
            if unit_kind == "days" and booking.booking_type != "full_day":
                db.session.rollback()
                return json_error(
                    "validation_error",
                    "extend_days can only be used for full_day bookings.",
                    400,
                )
            delta = timedelta(hours=ext_units) if unit_kind == "hours" else timedelta(days=ext_units)
            target_check_out = current_check_out + delta

        if target_check_out <= current_check_out:
            db.session.rollback()
            return json_error(
                "validation_error",
                "New check_out_at must be strictly after the booking's current check_out_at.",
                400,
            )

        original_unit_rate = to_money_decimal(booking.unit_rate)
        duration_units, _, total_amount, pricing_err = compute_duration_and_pricing(
            booking.booking_type,
            current_check_in,
            target_check_out,
            room,
            unit_rate_override=original_unit_rate,
        )
        if pricing_err is not None:
            db.session.rollback()
            return pricing_err

        if has_overlapping_blocking_booking(
            room.id,
            current_check_in,
            target_check_out,
            exclude_booking_id=booking.id,
            lock_rows=True,
        ):
            db.session.rollback()
            return json_error(
                "booking_conflict",
                "Room is not available for the requested stay extension.",
                409,
            )

        existing_payments = lock_booking_payments_for_update(booking.id)

        booking.check_in_at = current_check_in
        booking.check_out_at = target_check_out
        booking.duration_units = duration_units
        booking.total_amount = total_amount

        booking_total, paid_amount, refunded_amount, outstanding_balance = compute_booking_balance(
            booking, existing_payments
        )

        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error("booking_conflict", "Could not extend booking due to a conflict.", 409)
    except SQLAlchemyError:
        return _database_error_response("extend_booking")

    refreshed, _ = _load_authorized_booking(booking.id, current_user)
    return (
        jsonify(
            {
                "message": "Booking stay extended successfully.",
                "booking": serialize_booking(refreshed),
                "financial_summary": {
                    "booking_id": booking.id,
                    "booking_reference": booking.booking_reference,
                    "booking_status": booking.status,
                    "currency": SUPPORTED_CURRENCY,
                    "booking_total": float(booking_total),
                    "paid_amount": float(paid_amount),
                    "refunded_amount": float(refunded_amount),
                    "outstanding_balance": float(outstanding_balance),
                },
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

    try:
        _, booking = lock_room_and_booking(booking_id, initial_booking.room_id)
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

        booking.status = "cancelled"
        booking.cancellation_reason = reason

        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not cancel booking due to a conflict.", 409)
    except SQLAlchemyError:
        return _database_error_response("cancel_booking")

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

    try:
        _, booking = lock_room_and_booking(booking_id, initial_booking.room_id)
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
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not update booking due to a conflict.", 409)
    except SQLAlchemyError:
        return _database_error_response("mark_booking_no_show")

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
