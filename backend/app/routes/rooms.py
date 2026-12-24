from datetime import timedelta
from decimal import Decimal

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import String, and_, cast, func, or_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import selectinload

from app.auth.decorators import (
    authenticated_required,
    authorize_branch_access,
    get_current_user,
    roles_required,
)
from app.extensions import db
from app.models import Booking, Branch, ROOM_STATUSES, Room, RoomCategory, User
from app.models.base import format_utc_iso, utcnow
from app.models.room import normalize_amenities
from app.routes.helpers import (
    enforce_operations_read_rate_limit,
    escape_like_pattern,
    get_json_body,
    json_error,
    paginate_select,
    parse_bool,
    parse_int,
    parse_optional_bool_query,
    parse_optional_non_negative_decimal,
    parse_pagination_params,
    resolve_authorized_branch,
    to_optional_money_float,
)
from app.services.availability import (
    compute_duration_and_pricing,
    find_available_rooms,
    lock_room_for_update,
    parse_utc_datetime,
    validate_booking_type,
    validate_room_booking_consistency,
)
from app.services.notification_service import notify_room_status_event

rooms_bp = Blueprint("rooms", __name__, url_prefix="/api/rooms")


def _database_error_response(operation: str):
    db.session.rollback()
    current_app.logger.exception("Database error during %s", operation)
    return json_error(
        "database_error",
        "A database error occurred while processing the room request.",
        503,
    )


def _to_optional_money_float(value) -> float | None:
    if value is None:
        return None
    return float(Decimal(str(value)).quantize(Decimal("0.01")))


def _build_empty_reservation_snapshot() -> dict:
    return {
        "is_reserved": False,
        "reserved_bookings_count": 0,
        "next_confirmed_booking": None,
        "active_checked_in_booking": None,
    }


def _load_room_reservation_snapshots(room_ids: list[int]) -> dict[int, dict]:
    """Compute central active/upcoming reservation snapshots for physical rooms."""
    if not room_ids:
        return {}

    now_utc = utcnow()
    rows = (
        db.session.execute(
            db.select(Booking)
            .where(
                Booking.room_id.in_(room_ids),
                or_(
                    Booking.status == "checked_in",
                    and_(Booking.status == "confirmed", Booking.check_out_at > now_utc),
                ),
            )
            .order_by(Booking.check_in_at.asc(), Booking.id.asc())
        )
        .scalars()
        .all()
    )

    snapshots: dict[int, dict] = {rid: _build_empty_reservation_snapshot() for rid in room_ids}
    for booking in rows:
        snap = snapshots.get(booking.room_id)
        if snap is None:
            continue
        summary = {
            "id": booking.id,
            "booking_reference": booking.booking_reference,
            "status": booking.status,
            "check_in_at": format_utc_iso(booking.check_in_at),
            "check_out_at": format_utc_iso(booking.check_out_at),
        }
        if booking.status == "checked_in":
            if snap["active_checked_in_booking"] is None:
                snap["active_checked_in_booking"] = summary
        elif booking.status == "confirmed":
            snap["reserved_bookings_count"] += 1
            snap["is_reserved"] = True
            if snap["next_confirmed_booking"] is None:
                snap["next_confirmed_booking"] = summary
    return snapshots


def serialize_room(room: Room, *, reservation_snapshot: dict | None = None) -> dict:
    """Serialize a Room model into a JSON-safe dictionary."""
    snapshot = reservation_snapshot or _build_empty_reservation_snapshot()
    data = {
        "id": room.id,
        "branch_id": room.branch_id,
        "category_id": room.category_id,
        "room_number": room.room_number,
        "floor": room.floor,
        "status": room.status,
        "is_active": room.is_active,
        "is_ac": bool(room.is_ac),
        "is_reserved": bool(snapshot["is_reserved"]),
        "reserved_bookings_count": int(snapshot["reserved_bookings_count"]),
        "next_confirmed_booking": snapshot["next_confirmed_booking"],
        "active_checked_in_booking": snapshot["active_checked_in_booking"],
        "amenities": list(room.amenities) if room.amenities else [],
        "hourly_rate": _to_optional_money_float(room.hourly_rate),
        "full_day_rate": _to_optional_money_float(room.full_day_rate),
        "min_booking_hours": room.min_booking_hours,
        "max_occupancy": room.max_occupancy,
        "effective_hourly_rate": _to_optional_money_float(room.effective_hourly_rate),
        "effective_full_day_rate": _to_optional_money_float(room.effective_full_day_rate),
        "effective_min_booking_hours": room.effective_min_booking_hours,
        "effective_max_occupancy": room.effective_max_occupancy,
        "notes": room.notes,
        "created_at": format_utc_iso(room.created_at),
        "updated_at": format_utc_iso(room.updated_at),
    }
    if room.category is not None:
        data["category"] = {
            "id": room.category.id,
            "name": room.category.name,
            "description": room.category.description,
            "base_hourly_rate": to_optional_money_float(room.category.base_hourly_rate),
            "base_full_day_rate": to_optional_money_float(room.category.base_full_day_rate),
            "max_occupancy": room.category.max_occupancy,
            "min_booking_hours": room.category.min_booking_hours,
        }
    if room.branch is not None:
        data["branch"] = {
            "id": room.branch.id,
            "name": room.branch.name,
            "code": room.branch.code,
            "city": room.branch.city,
        }
    return data


def _parse_amenities_field(raw_amenities) -> tuple[list[str] | None, tuple | None]:
    try:
        return normalize_amenities(raw_amenities), None
    except ValueError:
        return None, json_error(
            "validation_error",
            "amenities must be a list of short text labels.",
            400,
        )


def _parse_room_inventory_overrides(
    payload: dict, *, is_create: bool
) -> tuple[dict | None, tuple | None]:
    """Parse is_ac, amenities, and optional pricing/occupancy/duration overrides."""
    parsed: dict = {}

    if "is_ac" in payload:
        is_ac, ac_err = parse_bool(payload.get("is_ac"), "is_ac", allow_null=False)
        if ac_err is not None:
            return None, ac_err
        parsed["is_ac"] = is_ac
    elif is_create:
        parsed["is_ac"] = True

    if "amenities" in payload:
        amenities, amen_err = _parse_amenities_field(payload.get("amenities"))
        if amen_err is not None:
            return None, amen_err
        parsed["amenities"] = amenities
    elif is_create:
        parsed["amenities"] = []

    for rate_field in ("hourly_rate", "full_day_rate"):
        if rate_field in payload:
            rate_val, rate_err = parse_optional_non_negative_decimal(
                payload.get(rate_field), rate_field
            )
            if rate_err is not None:
                return None, rate_err
            parsed[rate_field] = rate_val

    for int_field in ("min_booking_hours", "max_occupancy"):
        if int_field in payload:
            int_val, int_err = parse_int(
                payload.get(int_field), int_field, required=False, minimum=1
            )
            if int_err is not None:
                return None, int_err
            parsed[int_field] = int_val

    return parsed, None


def _validate_room_number(raw_room_number) -> tuple[str | None, tuple | None]:
    if not isinstance(raw_room_number, str) or not raw_room_number.strip():
        return None, json_error("validation_error", "room_number is required.", 400)
    cleaned = raw_room_number.strip()
    if len(cleaned) > 20:
        return None, json_error(
            "validation_error",
            "room_number must not exceed 20 characters.",
            400,
        )
    return cleaned, None


def _validate_room_status(raw_status) -> tuple[str | None, tuple | None]:
    if not isinstance(raw_status, str) or raw_status.strip() not in ROOM_STATUSES:
        return None, json_error(
            "validation_error",
            f"status must be one of: {', '.join(ROOM_STATUSES)}.",
            400,
        )
    return raw_status.strip(), None


def _resolve_branch_category(raw_category_id, target_branch_id: int):
    category_id, err = parse_int(raw_category_id, "category_id", required=True, minimum=1)
    if err is not None:
        return None, err

    category = db.session.get(RoomCategory, category_id)
    if category is None:
        return None, json_error("category_not_found", "Room category was not found.", 404)
    if category.branch_id != target_branch_id:
        return None, json_error(
            "branch_mismatch",
            "Room category must belong to the same branch as the room.",
            400,
        )
    if not category.is_active:
        return None, json_error(
            "category_inactive",
            "Target room category is inactive.",
            400,
        )
    return category, None


def _serialize_available_room(
    room: Room,
    *,
    booking_type: str | None = None,
    check_in_at=None,
    check_out_at=None,
) -> dict:
    """Serialize a bookable available room without exposing internal staff notes."""
    data = {
        "id": room.id,
        "branch_id": room.branch_id,
        "category_id": room.category_id,
        "room_number": room.room_number,
        "floor": room.floor,
        "status": room.status,
        "is_active": room.is_active,
        "is_ac": bool(room.is_ac),
        "amenities": list(room.amenities) if room.amenities else [],
        "effective_hourly_rate": _to_optional_money_float(room.effective_hourly_rate),
        "effective_full_day_rate": _to_optional_money_float(room.effective_full_day_rate),
        "effective_min_booking_hours": room.effective_min_booking_hours,
        "effective_max_occupancy": room.effective_max_occupancy,
    }
    if room.category is not None:
        data["category"] = {
            "id": room.category.id,
            "name": room.category.name,
            "base_hourly_rate": to_optional_money_float(room.category.base_hourly_rate),
            "base_full_day_rate": to_optional_money_float(room.category.base_full_day_rate),
            "max_occupancy": room.category.max_occupancy,
            "min_booking_hours": room.category.min_booking_hours,
        }
    if booking_type is not None and check_in_at is not None and check_out_at is not None:
        duration_units, unit_rate, estimated_total, pricing_err = compute_duration_and_pricing(
            booking_type,
            check_in_at,
            check_out_at,
            room,
        )
        if pricing_err is None:
            data["booking_type"] = booking_type
            data["duration_units"] = duration_units
            data["unit_rate"] = float(unit_rate)
            data["estimated_total"] = float(estimated_total)
    return data


@rooms_bp.route("/availability", methods=["GET"])
@authenticated_required
def get_room_availability():
    """Return bookable rooms free of overlapping confirmed/checked_in bookings in [check_in_at, check_out_at)."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("availability", user_id=user.id)
    if limit_err is not None:
        return limit_err
    raw_branch_id = request.args.get("branch_id")
    scoped_branch_id = None

    if user.role in ("owner", "branch_manager"):
        branch, branch_err = resolve_authorized_branch(
            raw_branch_id,
            user,
            required_for_owner=False,
            allow_inactive_for_owner=False,
        )
        if branch_err is not None:
            return branch_err
        scoped_branch_id = branch.id if branch is not None else None
    elif user.role == "customer":
        if raw_branch_id is not None and raw_branch_id != "":
            parsed_bid, b_err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
            if b_err is not None:
                return b_err
            branch = db.session.get(Branch, parsed_bid)
            if branch is None:
                return json_error("branch_not_found", "Target branch was not found.", 404)
            if not branch.is_active:
                return json_error("branch_inactive", "Target branch is inactive.", 400)
            scoped_branch_id = branch.id
    else:
        return json_error("forbidden", "You do not have permission to view room availability.", 403)

    check_in_at, ci_err = parse_utc_datetime(request.args.get("check_in_at"), "check_in_at")
    if ci_err is not None:
        return ci_err

    check_out_at, co_err = parse_utc_datetime(request.args.get("check_out_at"), "check_out_at")
    if co_err is not None:
        return co_err

    if check_out_at <= check_in_at:
        return json_error(
            "validation_error",
            "check_out_at must be strictly after check_in_at.",
            400,
        )

    booking_type = None
    duration_units = None
    raw_type = request.args.get("booking_type")
    if raw_type is not None and raw_type != "":
        booking_type, type_err = validate_booking_type(raw_type)
        if type_err is not None:
            return type_err
        delta = check_out_at - check_in_at
        if booking_type == "hourly":
            if delta % timedelta(hours=1) != timedelta(0):
                return json_error(
                    "validation_error",
                    "Hourly bookings must have whole-hour durations.",
                    400,
                )
            duration_units = delta // timedelta(hours=1)
        else:
            if delta % timedelta(days=1) != timedelta(0):
                return json_error(
                    "validation_error",
                    "Full-day bookings must have durations in whole 24-hour days.",
                    400,
                )
            duration_units = delta // timedelta(days=1)

    category_id, cat_err = parse_int(
        request.args.get("category_id"),
        "category_id",
        required=False,
        minimum=1,
    )
    if cat_err is not None:
        return cat_err

    room_id, room_err = parse_int(
        request.args.get("room_id"),
        "room_id",
        required=False,
        minimum=1,
    )
    if room_err is not None:
        return room_err

    if room_id is not None and user.role == "branch_manager":
        target_room = db.session.get(Room, room_id)
        if target_room is not None and target_room.branch_id != user.branch_id:
            return json_error("forbidden", "You do not have access to this branch.", 403)

    guest_count, gc_err = parse_int(
        request.args.get("guest_count"),
        "guest_count",
        required=False,
        minimum=1,
    )
    if gc_err is not None:
        return gc_err

    is_ac_filter, ac_err = parse_optional_bool_query(request.args.get("is_ac"), "is_ac")
    if ac_err is not None:
        return ac_err

    exclude_booking_id, ex_err = parse_int(
        request.args.get("exclude_booking_id"),
        "exclude_booking_id",
        required=False,
        minimum=1,
    )
    if ex_err is not None:
        return ex_err

    if exclude_booking_id is not None:
        excluded_booking = db.session.get(Booking, exclude_booking_id)
        if excluded_booking is None:
            return json_error("not_found", "Booking to exclude was not found.", 404)
        if user.role == "branch_manager" and excluded_booking.branch_id != user.branch_id:
            return json_error("forbidden", "You do not have access to this branch.", 403)
        if user.role == "customer" and excluded_booking.user_id != user.id:
            return json_error("forbidden", "You do not have access to this booking.", 403)

    available_rooms = find_available_rooms(
        check_in_at,
        check_out_at,
        branch_id=scoped_branch_id,
        category_id=category_id,
        room_id=room_id,
        booking_type=booking_type,
        duration_units=duration_units,
        guest_count=guest_count,
        is_ac=is_ac_filter,
        exclude_booking_id=exclude_booking_id,
    )

    return (
        jsonify(
            {
                "check_in_at": check_in_at.isoformat(),
                "check_out_at": check_out_at.isoformat(),
                "branch_id": scoped_branch_id,
                "booking_type": booking_type,
                "available_count": len(available_rooms),
                "available_rooms": [
                    _serialize_available_room(
                        r,
                        booking_type=booking_type,
                        check_in_at=check_in_at,
                        check_out_at=check_out_at,
                    )
                    for r in available_rooms
                ],
            }
        ),
        200,
    )


@rooms_bp.route("/inventory-summary", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_room_inventory_summary():
    """Return dynamic per-branch and per-category AC / Non-AC room inventory counts."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("inventory_summary", user_id=user.id)
    if limit_err is not None:
        return limit_err
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    cat_stmt = (
        db.select(RoomCategory)
        .join(Branch, RoomCategory.branch_id == Branch.id)
        .options(selectinload(RoomCategory.branch))
        .order_by(Branch.id.asc(), RoomCategory.id.asc())
    )
    room_stmt = (
        db.select(Room)
        .options(selectinload(Room.branch), selectinload(Room.category))
        .order_by(Room.branch_id.asc(), Room.category_id.asc(), Room.id.asc())
    )
    if branch is not None:
        cat_stmt = cat_stmt.where(RoomCategory.branch_id == branch.id)
        room_stmt = room_stmt.where(Room.branch_id == branch.id)

    categories = db.session.execute(cat_stmt).scalars().all()
    rooms = db.session.execute(room_stmt).scalars().all()

    buckets: dict[tuple[int, int], dict] = {}
    for cat in categories:
        buckets[(cat.branch_id, cat.id)] = {
            "branch_id": cat.branch_id,
            "branch_name": cat.branch.name if cat.branch else None,
            "category_id": cat.id,
            "category_name": cat.name,
            "is_category_active": bool(cat.is_active),
            "active_rooms_total": 0,
            "inactive_rooms_total": 0,
            "active_ac_rooms": 0,
            "active_non_ac_rooms": 0,
            "available_ac_rooms": 0,
            "available_non_ac_rooms": 0,
            "reserved_ac_rooms": 0,
            "reserved_non_ac_rooms": 0,
            "occupied_ac_rooms": 0,
            "occupied_non_ac_rooms": 0,
            "cleaning_ac_rooms": 0,
            "cleaning_non_ac_rooms": 0,
            "maintenance_ac_rooms": 0,
            "maintenance_non_ac_rooms": 0,
            "out_of_service_ac_rooms": 0,
            "out_of_service_non_ac_rooms": 0,
        }

    now_utc = utcnow()
    reserved_stmt = db.select(Booking.room_id).where(
        Booking.status == "confirmed",
        Booking.check_out_at > now_utc,
    )
    if branch is not None:
        reserved_stmt = reserved_stmt.where(Booking.branch_id == branch.id)
    reserved_room_ids = set(db.session.execute(reserved_stmt).scalars().all())

    for room in rooms:
        key = (room.branch_id, room.category_id)
        if key not in buckets:
            buckets[key] = {
                "branch_id": room.branch_id,
                "branch_name": room.branch.name if room.branch else None,
                "category_id": room.category_id,
                "category_name": room.category.name if room.category else None,
                "is_category_active": bool(room.category.is_active) if room.category else True,
                "active_rooms_total": 0,
                "inactive_rooms_total": 0,
                "active_ac_rooms": 0,
                "active_non_ac_rooms": 0,
                "available_ac_rooms": 0,
                "available_non_ac_rooms": 0,
                "reserved_ac_rooms": 0,
                "reserved_non_ac_rooms": 0,
                "occupied_ac_rooms": 0,
                "occupied_non_ac_rooms": 0,
                "cleaning_ac_rooms": 0,
                "cleaning_non_ac_rooms": 0,
                "maintenance_ac_rooms": 0,
                "maintenance_non_ac_rooms": 0,
                "out_of_service_ac_rooms": 0,
                "out_of_service_non_ac_rooms": 0,
            }
        bucket = buckets[key]
        if not room.is_active:
            bucket["inactive_rooms_total"] += 1
            continue

        bucket["active_rooms_total"] += 1
        ac_suffix = "ac_rooms" if room.is_ac else "non_ac_rooms"
        bucket[f"active_{ac_suffix}"] += 1
        status_key = f"{room.status}_{ac_suffix}"
        if status_key in bucket:
            bucket[status_key] += 1
        if room.status == "available" and room.id in reserved_room_ids:
            bucket[f"reserved_{ac_suffix}"] += 1

    items = list(buckets.values())
    totals = {
        "active_rooms": sum(i["active_rooms_total"] for i in items),
        "inactive_rooms": sum(i["inactive_rooms_total"] for i in items),
        "active_ac_rooms": sum(i["active_ac_rooms"] for i in items),
        "active_non_ac_rooms": sum(i["active_non_ac_rooms"] for i in items),
        "available_ac_rooms": sum(i["available_ac_rooms"] for i in items),
        "available_non_ac_rooms": sum(i["available_non_ac_rooms"] for i in items),
        "reserved_ac_rooms": sum(i["reserved_ac_rooms"] for i in items),
        "reserved_non_ac_rooms": sum(i["reserved_non_ac_rooms"] for i in items),
    }
    return jsonify({"summary": items, "totals": totals}), 200


@rooms_bp.route("", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_rooms():
    """List rooms scoped by user role and optional query filters."""
    user = get_current_user()
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    category_id, cat_err = parse_int(
        request.args.get("category_id"),
        "category_id",
        required=False,
        minimum=1,
    )
    if cat_err is not None:
        return cat_err

    raw_status = request.args.get("status")
    status_filter = None
    if raw_status is not None and raw_status != "":
        status_filter, status_err = _validate_room_status(raw_status)
        if status_err is not None:
            return status_err

    is_active_filter, bool_err = parse_bool(
        request.args.get("is_active"),
        "is_active",
        allow_null=True,
    )
    if bool_err is not None:
        return bool_err

    is_ac_filter, ac_err = parse_optional_bool_query(
        request.args.get("is_ac"),
        "is_ac",
    )
    if ac_err is not None:
        return ac_err

    raw_q = request.args.get("q")
    search_term = ""
    if raw_q is not None:
        if not isinstance(raw_q, str):
            return json_error("validation_error", "q must be a string.", 400)
        search_term = raw_q.strip()
        if len(search_term) > 80:
            return json_error("validation_error", "q must not exceed 80 characters.", 400)

    stmt = (
        db.select(Room)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .order_by(Room.branch_id, Room.room_number)
    )
    if branch is not None:
        stmt = stmt.where(Room.branch_id == branch.id)
    if category_id is not None:
        stmt = stmt.where(Room.category_id == category_id)
    if status_filter is not None:
        stmt = stmt.where(Room.status == status_filter)
    if is_active_filter is not None:
        stmt = stmt.where(Room.is_active == is_active_filter)
    if is_ac_filter is not None:
        stmt = stmt.where(Room.is_ac == is_ac_filter)
    if search_term:
        pattern = f"%{escape_like_pattern(search_term)}%"
        stmt = stmt.where(
            or_(
                Room.room_number.ilike(pattern, escape="\\"),
                cast(Room.floor, String).ilike(pattern, escape="\\"),
                Room.notes.ilike(pattern, escape="\\"),
            )
        )

    rooms = db.session.execute(stmt).scalars().all()
    snapshots = _load_room_reservation_snapshots([r.id for r in rooms])
    return jsonify(
        {"rooms": [serialize_room(r, reservation_snapshot=snapshots.get(r.id)) for r in rooms]}
    ), 200


@rooms_bp.route("/<int:room_id>/bookings", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_room_booking_history(room_id: int):
    """Fetch booking history for a specific physical room within authorized branch scope."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("room_bookings", user_id=user.id)
    if limit_err is not None:
        return limit_err

    room = db.session.execute(
        db.select(Room)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .where(Room.id == room_id)
    ).scalar_one_or_none()
    if room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    page, limit, page_err = parse_pagination_params(default_limit=20, max_limit=100)
    if page_err is not None:
        return page_err

    stmt = (
        db.select(Booking)
        .options(selectinload(Booking.customer))
        .where(Booking.room_id == room.id)
        .order_by(Booking.check_in_at.desc(), Booking.id.desc())
    )
    items, pagination = paginate_select(stmt, page, limit)
    history_items = [
        {
            "id": b.id,
            "booking_reference": b.booking_reference,
            "booking_type": b.booking_type,
            "booking_source": b.booking_source,
            "status": b.status,
            "check_in_at": format_utc_iso(b.check_in_at),
            "check_out_at": format_utc_iso(b.check_out_at),
            "actual_check_in_at": format_utc_iso(b.actual_check_in_at),
            "actual_check_out_at": format_utc_iso(b.actual_check_out_at),
            "guest_count": b.guest_count,
            "total_amount": float(b.total_amount),
            "guest_name": b.guest_name or (b.customer.full_name if b.customer else None),
            "created_at": format_utc_iso(b.created_at),
        }
        for b in items
    ]
    return (
        jsonify(
            {
                "room": serialize_room(room),
                "bookings": history_items,
                "pagination": pagination,
            }
        ),
        200,
    )


@rooms_bp.route("/<int:room_id>", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_room(room_id: int):
    """Fetch a single room if authorized for its branch."""
    user = get_current_user()
    room = db.session.execute(
        db.select(Room)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .where(Room.id == room_id)
    ).scalar_one_or_none()
    if room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    snapshots = _load_room_reservation_snapshots([room.id])
    return jsonify({"room": serialize_room(room, reservation_snapshot=snapshots.get(room.id))}), 200


@rooms_bp.route("", methods=["POST"])
@roles_required("owner", "branch_manager")
def create_room():
    """Create a physical room within an authorized branch."""
    user = get_current_user()
    payload, err = get_json_body()
    if err is not None:
        return err

    branch, branch_err = resolve_authorized_branch(
        payload.get("branch_id"),
        user,
        required_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    category, cat_err = _resolve_branch_category(payload.get("category_id"), branch.id)
    if cat_err is not None:
        return cat_err

    room_number, num_err = _validate_room_number(payload.get("room_number"))
    if num_err is not None:
        return num_err

    floor, floor_err = parse_int(payload.get("floor"), "floor", required=False)
    if floor_err is not None:
        return floor_err

    status = "available"
    if "status" in payload:
        status, status_err = _validate_room_status(payload.get("status"))
        if status_err is not None:
            return status_err

    if status == "occupied":
        return json_error(
            "booking_conflict",
            "Room cannot be set to 'occupied' without an active checked-in booking.",
            409,
        )

    if "is_active" in payload:
        is_active, active_err = parse_bool(
            payload.get("is_active"),
            "is_active",
            allow_null=False,
        )
        if active_err is not None:
            return active_err
    else:
        is_active = True

    notes = payload.get("notes")
    if notes is not None and not isinstance(notes, str):
        return json_error("validation_error", "notes must be a string.", 400)

    inventory_fields, inv_err = _parse_room_inventory_overrides(payload, is_create=True)
    if inv_err is not None:
        return inv_err

    duplicate = db.session.execute(
        db.select(Room.id).where(
            Room.branch_id == branch.id,
            func.lower(Room.room_number) == room_number.lower(),
        )
    ).scalar_one_or_none()
    if duplicate is not None:
        return json_error(
            "duplicate_room",
            "A room with this room_number already exists in this branch.",
            409,
        )

    room = Room(
        branch_id=branch.id,
        category_id=category.id,
        room_number=room_number,
        floor=floor,
        status=status,
        is_active=is_active,
        notes=notes.strip() if isinstance(notes, str) else None,
        **inventory_fields,
    )
    room.branch = branch
    room.category = category

    try:
        db.session.add(room)
        db.session.commit()
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error saving room")
        return json_error("validation_error", "Provided room details are invalid.", 400)
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_room",
            "A room with this room_number already exists in this branch.",
            409,
        )

    return (
        jsonify(
            {
                "message": "Room created successfully.",
                "room": serialize_room(room),
            }
        ),
        201,
    )


@rooms_bp.route("/<int:room_id>", methods=["PUT"])
@roles_required("owner", "branch_manager")
def update_room(room_id: int):
    """Update room details within an authorized branch with Room -> Booking locking."""
    user = get_current_user()
    initial_room = db.session.get(Room, room_id)
    if initial_room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(initial_room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    payload, err = get_json_body()
    if err is not None:
        db.session.rollback()
        return err

    if "branch_id" in payload and payload.get("branch_id") is not None:
        supplied_branch_id, b_err = parse_int(
            payload.get("branch_id"),
            "branch_id",
            required=True,
            minimum=1,
        )
        if b_err is not None:
            db.session.rollback()
            return b_err
        if supplied_branch_id != initial_room.branch_id:
            db.session.rollback()
            if user.role == "branch_manager":
                return json_error("forbidden", "You do not have access to this branch.", 403)
            return json_error(
                "invalid_branch_change",
                "Cannot reassign an existing room to a different branch.",
                400,
            )

    category_supplied = "category_id" in payload
    raw_category_id = payload.get("category_id") if category_supplied else None

    room_number_supplied = "room_number" in payload
    parsed_room_number = None
    if room_number_supplied:
        parsed_room_number, num_err = _validate_room_number(payload.get("room_number"))
        if num_err is not None:
            db.session.rollback()
            return num_err

    floor_supplied = "floor" in payload
    parsed_floor = None
    if floor_supplied:
        parsed_floor, floor_err = parse_int(payload.get("floor"), "floor", required=False)
        if floor_err is not None:
            db.session.rollback()
            return floor_err

    status_supplied = "status" in payload
    parsed_status = None
    if status_supplied:
        parsed_status, status_err = _validate_room_status(payload.get("status"))
        if status_err is not None:
            db.session.rollback()
            return status_err

    is_active_supplied = "is_active" in payload
    parsed_is_active = None
    if is_active_supplied:
        parsed_is_active, active_err = parse_bool(
            payload.get("is_active"),
            "is_active",
            allow_null=False,
        )
        if active_err is not None:
            db.session.rollback()
            return active_err

    notes_supplied = "notes" in payload
    parsed_notes = None
    if notes_supplied:
        notes = payload.get("notes")
        if notes is not None and not isinstance(notes, str):
            db.session.rollback()
            return json_error("validation_error", "notes must be a string.", 400)
        parsed_notes = notes.strip() if isinstance(notes, str) else None

    inventory_fields, inv_err = _parse_room_inventory_overrides(payload, is_create=False)
    if inv_err is not None:
        db.session.rollback()
        return inv_err

    try:
        # End prior read snapshot and lock Room row first (Room -> Booking order)
        db.session.rollback()
        room = lock_room_for_update(room_id)
        if room is None:
            db.session.rollback()
            return json_error("not_found", "Room was not found.", 404)

        if not authorize_branch_access(room.branch_id, user):
            db.session.rollback()
            return json_error("forbidden", "You do not have access to this branch.", 403)

        if category_supplied:
            category, cat_err = _resolve_branch_category(raw_category_id, room.branch_id)
            if cat_err is not None:
                db.session.rollback()
                return cat_err
            room.category_id = category.id
            room.category = category

        if room_number_supplied:
            duplicate = db.session.execute(
                db.select(Room.id).where(
                    Room.branch_id == room.branch_id,
                    func.lower(Room.room_number) == parsed_room_number.lower(),
                    Room.id != room.id,
                )
            ).scalar_one_or_none()
            if duplicate is not None:
                db.session.rollback()
                return json_error(
                    "duplicate_room",
                    "A room with this room_number already exists in this branch.",
                    409,
                )
            room.room_number = parsed_room_number

        if floor_supplied:
            room.floor = parsed_floor

        target_status = parsed_status if status_supplied else room.status
        target_is_active = parsed_is_active if is_active_supplied else room.is_active

        conflict_err = validate_room_booking_consistency(
            room.id,
            target_status,
            target_is_active,
            lock_rows=False,
        )
        if conflict_err is not None:
            db.session.rollback()
            return conflict_err

        previous_status = room.status
        previous_is_active = bool(room.is_active)

        room.status = target_status
        room.is_active = target_is_active

        if notes_supplied:
            room.notes = parsed_notes

        for field_name, field_value in inventory_fields.items():
            setattr(room, field_name, field_value)

        notify_room_status_event(
            room,
            previous_status=previous_status,
            previous_is_active=previous_is_active,
        )
        db.session.commit()
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error saving room")
        return json_error("validation_error", "Provided room details are invalid.", 400)
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_room",
            "A room with this room_number already exists in this branch.",
            409,
        )
    except SQLAlchemyError:
        return _database_error_response("update_room")

    snapshots = _load_room_reservation_snapshots([room.id])
    return (
        jsonify(
            {
                "message": "Room updated successfully.",
                "room": serialize_room(room, reservation_snapshot=snapshots.get(room.id)),
            }
        ),
        200,
    )


@rooms_bp.route("/<int:room_id>/status", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def update_room_status(room_id: int):
    """Update only a room's operational status (and optional notes) with Room -> Booking locking."""
    user = get_current_user()
    initial_room = db.session.get(Room, room_id)
    if initial_room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(initial_room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    payload, err = get_json_body()
    if err is not None:
        db.session.rollback()
        return err

    status, status_err = _validate_room_status(payload.get("status"))
    if status_err is not None:
        db.session.rollback()
        return status_err

    notes_supplied = "notes" in payload
    parsed_notes = None
    if notes_supplied:
        notes = payload.get("notes")
        if notes is not None and not isinstance(notes, str):
            db.session.rollback()
            return json_error("validation_error", "notes must be a string.", 400)
        parsed_notes = notes.strip() if isinstance(notes, str) else None

    try:
        db.session.rollback()
        room = lock_room_for_update(room_id)
        if room is None:
            db.session.rollback()
            return json_error("not_found", "Room was not found.", 404)

        if not authorize_branch_access(room.branch_id, user):
            db.session.rollback()
            return json_error("forbidden", "You do not have access to this branch.", 403)

        conflict_err = validate_room_booking_consistency(
            room.id,
            status,
            room.is_active,
            lock_rows=False,
        )
        if conflict_err is not None:
            db.session.rollback()
            return conflict_err

        previous_status = room.status
        previous_is_active = bool(room.is_active)
        room.status = status
        if notes_supplied:
            room.notes = parsed_notes

        notify_room_status_event(
            room,
            previous_status=previous_status,
            previous_is_active=previous_is_active,
        )
        db.session.commit()
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error saving room")
        return json_error("validation_error", "Provided room details are invalid.", 400)
    except SQLAlchemyError:
        return _database_error_response("update_room_status")

    snapshots = _load_room_reservation_snapshots([room.id])
    return (
        jsonify(
            {
                "message": "Room status updated successfully.",
                "room": serialize_room(room, reservation_snapshot=snapshots.get(room.id)),
            }
        ),
        200,
    )


@rooms_bp.route("/<int:room_id>", methods=["DELETE"])
@roles_required("owner", "branch_manager")
def delete_room(room_id: int):
    """Delete a room only if no bookings reference it."""
    user = get_current_user()
    initial_room = db.session.get(Room, room_id)
    if initial_room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(initial_room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    try:
        db.session.rollback()
        room = lock_room_for_update(room_id)
        if room is None:
            db.session.rollback()
            return json_error("not_found", "Room was not found.", 404)

        if not authorize_branch_access(room.branch_id, user):
            db.session.rollback()
            return json_error("forbidden", "You do not have access to this branch.", 403)

        linked_booking = db.session.execute(
            db.select(Booking.id)
            .where(Booking.room_id == room.id)
            .limit(1)
        ).scalar_one_or_none()
        if linked_booking is not None:
            db.session.rollback()
            return json_error(
                "room_in_use",
                "Cannot delete room because bookings reference it.",
                409,
            )

        db.session.delete(room)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "room_in_use",
            "Cannot delete room because it is referenced by existing records.",
            409,
        )
    except SQLAlchemyError:
        return _database_error_response("delete_room")

    return jsonify({"message": "Room deleted successfully."}), 200
