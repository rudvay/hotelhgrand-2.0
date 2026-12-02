from datetime import timedelta
from decimal import Decimal

from flask import Blueprint, jsonify, request
from sqlalchemy.orm import selectinload

from app.extensions import db
from app.models import Branch, Room, RoomCategory
from app.routes.helpers import json_error, parse_int, parse_optional_bool_query
from app.services.availability import (
    compute_duration_and_pricing,
    find_available_rooms,
    parse_utc_datetime,
    validate_booking_type,
)

public_bp = Blueprint("public", __name__, url_prefix="/api/public")

CENT = Decimal("0.01")


def _to_money_float(value) -> float:
    """Convert a Numeric(10, 2) value via Decimal before JSON float serialization."""
    return float(Decimal(str(value)).quantize(CENT))


def _serialize_public_branch(branch: Branch) -> dict:
    """Serialize an active Branch with safe customer-facing fields only."""
    return {
        "id": branch.id,
        "name": branch.name,
        "code": branch.code,
        "address": branch.address,
        "city": branch.city,
        "state": branch.state,
        "country": branch.country,
        "postal_code": branch.postal_code,
        "phone": branch.phone,
        "email": branch.email,
    }


def _serialize_public_room(room: Room) -> dict:
    """Serialize an eligible Room with safe category, inventory, and branch summaries only."""
    data = {
        "id": room.id,
        "branch_id": room.branch_id,
        "category_id": room.category_id,
        "room_number": room.room_number,
        "floor": room.floor,
        "is_ac": bool(room.is_ac),
        "amenities": list(room.amenities) if room.amenities else [],
        "effective_hourly_rate": (
            _to_money_float(room.effective_hourly_rate)
            if room.effective_hourly_rate is not None
            else None
        ),
        "effective_full_day_rate": (
            _to_money_float(room.effective_full_day_rate)
            if room.effective_full_day_rate is not None
            else None
        ),
        "effective_min_booking_hours": room.effective_min_booking_hours,
        "effective_max_occupancy": room.effective_max_occupancy,
    }
    if room.category is not None:
        data["category"] = {
            "id": room.category.id,
            "name": room.category.name,
            "description": room.category.description,
            "max_occupancy": room.category.max_occupancy,
            "min_booking_hours": room.category.min_booking_hours,
            "base_hourly_rate": _to_money_float(room.category.base_hourly_rate),
            "base_full_day_rate": _to_money_float(room.category.base_full_day_rate),
        }
    if room.branch is not None:
        data["branch"] = {
            "id": room.branch.id,
            "name": room.branch.name,
            "city": room.branch.city,
        }
    return data


def _serialize_public_available_room(
    room: Room,
    *,
    booking_type: str | None = None,
    check_in_at=None,
    check_out_at=None,
) -> dict:
    """Serialize a room confirmed available by the shared availability service."""
    data = _serialize_public_room(room)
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


@public_bp.route("/branches", methods=["GET"])
def list_public_branches():
    """List all active hotel branches for public customer discovery."""
    branches = (
        db.session.execute(
            db.select(Branch)
            .where(Branch.is_active.is_(True))
            .order_by(Branch.id.asc())
        )
        .scalars()
        .all()
    )
    return jsonify({"branches": [_serialize_public_branch(b) for b in branches]}), 200


@public_bp.route("/branches/<int:branch_id>", methods=["GET"])
def get_public_branch(branch_id: int):
    """Fetch a single active hotel branch by ID for public customer discovery."""
    branch = db.session.execute(
        db.select(Branch).where(Branch.id == branch_id, Branch.is_active.is_(True))
    ).scalar_one_or_none()
    if branch is None:
        return json_error("not_found", "Branch was not found.", 404)
    return jsonify({"branch": _serialize_public_branch(branch)}), 200


@public_bp.route("/rooms", methods=["GET"])
def list_public_rooms():
    """List active rooms under active branches and active categories."""
    branch_id, branch_err = parse_int(
        request.args.get("branch_id"),
        "branch_id",
        required=False,
        minimum=1,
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

    is_ac_filter, ac_err = parse_optional_bool_query(request.args.get("is_ac"), "is_ac")
    if ac_err is not None:
        return ac_err

    stmt = (
        db.select(Room)
        .join(Branch, Room.branch_id == Branch.id)
        .join(RoomCategory, Room.category_id == RoomCategory.id)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .where(
            Room.is_active.is_(True),
            Branch.is_active.is_(True),
            RoomCategory.is_active.is_(True),
            RoomCategory.branch_id == Room.branch_id,
        )
        .order_by(Room.branch_id.asc(), Room.room_number.asc(), Room.id.asc())
    )

    if branch_id is not None:
        stmt = stmt.where(Room.branch_id == branch_id)
    if category_id is not None:
        stmt = stmt.where(Room.category_id == category_id)
    if is_ac_filter is not None:
        stmt = stmt.where(Room.is_ac == is_ac_filter)

    rooms = db.session.execute(stmt).scalars().all()
    return jsonify({"rooms": [_serialize_public_room(r) for r in rooms]}), 200


@public_bp.route("/rooms/<int:room_id>", methods=["GET"])
def get_public_room(room_id: int):
    """Fetch a single active room under an active branch and active category."""
    room = db.session.execute(
        db.select(Room)
        .join(Branch, Room.branch_id == Branch.id)
        .join(RoomCategory, Room.category_id == RoomCategory.id)
        .options(selectinload(Room.category), selectinload(Room.branch))
        .where(
            Room.id == room_id,
            Room.is_active.is_(True),
            Branch.is_active.is_(True),
            RoomCategory.is_active.is_(True),
            RoomCategory.branch_id == Room.branch_id,
        )
    ).scalar_one_or_none()
    if room is None:
        return json_error("not_found", "Room was not found.", 404)
    return jsonify({"room": _serialize_public_room(room)}), 200


@public_bp.route("/availability", methods=["GET"])
def get_public_availability():
    """Search available bookable rooms for a requested UTC/offset time window."""
    raw_branch_id = request.args.get("branch_id")
    scoped_branch_id = None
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
                    _serialize_public_available_room(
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
