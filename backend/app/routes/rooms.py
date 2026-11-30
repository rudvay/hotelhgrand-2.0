from flask import Blueprint, jsonify, request
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.auth.decorators import authorize_branch_access, get_current_user, roles_required
from app.extensions import db
from app.models import Booking, ROOM_STATUSES, Room, RoomCategory
from app.models.base import utcnow
from app.routes.helpers import (
    get_json_body,
    json_error,
    parse_bool,
    parse_int,
    resolve_authorized_branch,
)

rooms_bp = Blueprint("rooms", __name__, url_prefix="/api/rooms")


def serialize_room(room: Room) -> dict:
    """Serialize a Room model into a JSON-safe dictionary."""
    data = {
        "id": room.id,
        "branch_id": room.branch_id,
        "category_id": room.category_id,
        "room_number": room.room_number,
        "floor": room.floor,
        "status": room.status,
        "is_active": room.is_active,
        "notes": room.notes,
        "created_at": room.created_at.isoformat() if room.created_at else None,
        "updated_at": room.updated_at.isoformat() if room.updated_at else None,
    }
    if room.category is not None:
        data["category"] = {
            "id": room.category.id,
            "name": room.category.name,
            "base_hourly_rate": float(room.category.base_hourly_rate),
            "base_full_day_rate": float(room.category.base_full_day_rate),
            "max_occupancy": room.category.max_occupancy,
        }
    return data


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


def _validate_room_booking_consistency(
    room_id: int,
    target_status: str,
    target_is_active: bool,
):
    """Ensure room status and active flag do not conflict with room bookings."""
    has_checked_in = (
        db.session.execute(
            db.select(Booking.id)
            .where(Booking.room_id == room_id, Booking.status == "checked_in")
            .limit(1)
        ).scalar_one_or_none()
        is not None
    )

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

    has_upcoming_confirmed = (
        db.session.execute(
            db.select(Booking.id)
            .where(
                Booking.room_id == room_id,
                Booking.status == "confirmed",
                Booking.check_out_at > utcnow(),
            )
            .limit(1)
        ).scalar_one_or_none()
        is not None
    )

    if not target_is_active and (has_checked_in or has_upcoming_confirmed):
        return json_error(
            "booking_conflict",
            "Cannot deactivate room while checked-in or upcoming confirmed bookings exist.",
            409,
        )

    if target_status == "out_of_service" and (has_checked_in or has_upcoming_confirmed):
        return json_error(
            "booking_conflict",
            "Cannot set room to 'out_of_service' while checked-in or upcoming confirmed bookings exist.",
            409,
        )

    return None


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

    stmt = (
        db.select(Room)
        .options(selectinload(Room.category))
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

    rooms = db.session.execute(stmt).scalars().all()
    return jsonify({"rooms": [serialize_room(r) for r in rooms]}), 200


@rooms_bp.route("/<int:room_id>", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_room(room_id: int):
    """Fetch a single room if authorized for its branch."""
    user = get_current_user()
    room = db.session.get(Room, room_id)
    if room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    return jsonify({"room": serialize_room(room)}), 200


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
    )

    try:
        db.session.add(room)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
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
    """Update room details within an authorized branch."""
    user = get_current_user()
    room = db.session.get(Room, room_id)
    if room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    payload, err = get_json_body()
    if err is not None:
        return err

    if "branch_id" in payload and payload.get("branch_id") is not None:
        supplied_branch_id, b_err = parse_int(
            payload.get("branch_id"),
            "branch_id",
            required=True,
            minimum=1,
        )
        if b_err is not None:
            return b_err
        if supplied_branch_id != room.branch_id:
            if user.role == "branch_manager":
                return json_error("forbidden", "You do not have access to this branch.", 403)
            return json_error(
                "invalid_branch_change",
                "Cannot reassign an existing room to a different branch.",
                400,
            )

    if "category_id" in payload:
        category, cat_err = _resolve_branch_category(payload.get("category_id"), room.branch_id)
        if cat_err is not None:
            return cat_err
        room.category_id = category.id
        room.category = category

    if "room_number" in payload:
        room_number, num_err = _validate_room_number(payload.get("room_number"))
        if num_err is not None:
            return num_err
        duplicate = db.session.execute(
            db.select(Room.id).where(
                Room.branch_id == room.branch_id,
                func.lower(Room.room_number) == room_number.lower(),
                Room.id != room.id,
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            return json_error(
                "duplicate_room",
                "A room with this room_number already exists in this branch.",
                409,
            )
        room.room_number = room_number

    if "floor" in payload:
        floor, floor_err = parse_int(payload.get("floor"), "floor", required=False)
        if floor_err is not None:
            return floor_err
        room.floor = floor

    target_status = room.status
    if "status" in payload:
        target_status, status_err = _validate_room_status(payload.get("status"))
        if status_err is not None:
            return status_err

    target_is_active = room.is_active
    if "is_active" in payload:
        target_is_active, active_err = parse_bool(
            payload.get("is_active"),
            "is_active",
            allow_null=False,
        )
        if active_err is not None:
            return active_err

    conflict_err = _validate_room_booking_consistency(
        room.id,
        target_status,
        target_is_active,
    )
    if conflict_err is not None:
        return conflict_err

    room.status = target_status
    room.is_active = target_is_active

    if "notes" in payload:
        notes = payload.get("notes")
        if notes is not None and not isinstance(notes, str):
            return json_error("validation_error", "notes must be a string.", 400)
        room.notes = notes.strip() if isinstance(notes, str) else None

    try:
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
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
                "message": "Room updated successfully.",
                "room": serialize_room(room),
            }
        ),
        200,
    )


@rooms_bp.route("/<int:room_id>/status", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def update_room_status(room_id: int):
    """Update only a room's operational status (and optional notes)."""
    user = get_current_user()
    room = db.session.get(Room, room_id)
    if room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    payload, err = get_json_body()
    if err is not None:
        return err

    status, status_err = _validate_room_status(payload.get("status"))
    if status_err is not None:
        return status_err

    conflict_err = _validate_room_booking_consistency(
        room.id,
        status,
        room.is_active,
    )
    if conflict_err is not None:
        return conflict_err

    room.status = status

    if "notes" in payload:
        notes = payload.get("notes")
        if notes is not None and not isinstance(notes, str):
            return json_error("validation_error", "notes must be a string.", 400)
        room.notes = notes.strip() if isinstance(notes, str) else None

    try:
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)

    return (
        jsonify(
            {
                "message": "Room status updated successfully.",
                "room": serialize_room(room),
            }
        ),
        200,
    )


@rooms_bp.route("/<int:room_id>", methods=["DELETE"])
@roles_required("owner", "branch_manager")
def delete_room(room_id: int):
    """Delete a room only if no bookings reference it."""
    user = get_current_user()
    room = db.session.get(Room, room_id)
    if room is None:
        return json_error("not_found", "Room was not found.", 404)

    if not authorize_branch_access(room.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    linked_booking = db.session.execute(
        db.select(Booking.id).where(Booking.room_id == room.id).limit(1)
    ).scalar_one_or_none()
    if linked_booking is not None:
        return json_error(
            "room_in_use",
            "Cannot delete room because bookings reference it.",
            409,
        )

    try:
        db.session.delete(room)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "room_in_use",
            "Cannot delete room because it is referenced by existing records.",
            409,
        )

    return jsonify({"message": "Room deleted successfully."}), 200
