from flask import Blueprint, jsonify, request
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError

from app.auth.decorators import authorize_branch_access, get_current_user, roles_required
from app.extensions import db
from app.models import Room, RoomCategory
from app.routes.helpers import (
    get_json_body,
    json_error,
    parse_bool,
    parse_int,
    parse_optional_non_negative_decimal,
    resolve_authorized_branch,
    to_optional_money_float,
)

room_categories_bp = Blueprint("room_categories", __name__, url_prefix="/api/room-categories")


def serialize_room_category(category: RoomCategory) -> dict:
    """Serialize a RoomCategory model into a JSON-safe dictionary."""
    return {
        "id": category.id,
        "branch_id": category.branch_id,
        "name": category.name,
        "description": category.description,
        "base_hourly_rate": to_optional_money_float(category.base_hourly_rate),
        "base_full_day_rate": to_optional_money_float(category.base_full_day_rate),
        "max_occupancy": category.max_occupancy,
        "min_booking_hours": category.min_booking_hours,
        "is_active": category.is_active,
        "created_at": category.created_at.isoformat() if category.created_at else None,
        "updated_at": category.updated_at.isoformat() if category.updated_at else None,
    }


def _validate_category_name(raw_name) -> tuple[str | None, tuple | None]:
    if not isinstance(raw_name, str) or not raw_name.strip():
        return None, json_error("validation_error", "Room category name is required.", 400)
    cleaned = raw_name.strip()
    if len(cleaned) > 100:
        return None, json_error(
            "validation_error",
            "Room category name must not exceed 100 characters.",
            400,
        )
    return cleaned, None


@room_categories_bp.route("", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_room_categories():
    """List room categories scoped by user role and optional filters."""
    user = get_current_user()
    raw_branch_id = request.args.get("branch_id")
    branch, err = resolve_authorized_branch(
        raw_branch_id,
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if err is not None:
        return err

    is_active_filter, bool_err = parse_bool(
        request.args.get("is_active"),
        "is_active",
        allow_null=True,
    )
    if bool_err is not None:
        return bool_err

    stmt = db.select(RoomCategory).order_by(RoomCategory.branch_id, RoomCategory.id)
    if branch is not None:
        stmt = stmt.where(RoomCategory.branch_id == branch.id)
    if is_active_filter is not None:
        stmt = stmt.where(RoomCategory.is_active == is_active_filter)

    categories = db.session.execute(stmt).scalars().all()
    return jsonify({"room_categories": [serialize_room_category(c) for c in categories]}), 200


@room_categories_bp.route("/<int:category_id>", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_room_category(category_id: int):
    """Fetch a single room category if authorized for its branch."""
    user = get_current_user()
    category = db.session.get(RoomCategory, category_id)
    if category is None:
        return json_error("not_found", "Room category was not found.", 404)

    if not authorize_branch_access(category.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    return jsonify({"room_category": serialize_room_category(category)}), 200


@room_categories_bp.route("", methods=["POST"])
@roles_required("owner", "branch_manager")
def create_room_category():
    """Create a branch-scoped room category."""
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

    name, name_err = _validate_category_name(payload.get("name"))
    if name_err is not None:
        return name_err

    hourly_rate, hr_err = parse_optional_non_negative_decimal(
        payload.get("base_hourly_rate"),
        "base_hourly_rate",
    )
    if hr_err is not None:
        return hr_err

    full_day_rate, fd_err = parse_optional_non_negative_decimal(
        payload.get("base_full_day_rate"),
        "base_full_day_rate",
    )
    if fd_err is not None:
        return fd_err

    max_occupancy, occ_err = parse_int(
        payload.get("max_occupancy", 2),
        "max_occupancy",
        required=True,
        minimum=1,
    )
    if occ_err is not None:
        return occ_err

    min_booking_hours, min_hrs_err = parse_int(
        payload.get("min_booking_hours", 1),
        "min_booking_hours",
        required=True,
        minimum=1,
    )
    if min_hrs_err is not None:
        return min_hrs_err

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

    description = payload.get("description")
    if description is not None and not isinstance(description, str):
        return json_error("validation_error", "description must be a string.", 400)

    duplicate = db.session.execute(
        db.select(RoomCategory.id).where(
            RoomCategory.branch_id == branch.id,
            func.lower(RoomCategory.name) == name.lower(),
        )
    ).scalar_one_or_none()
    if duplicate is not None:
        return json_error(
            "duplicate_room_category",
            "A room category with this name already exists in this branch.",
            409,
        )

    category = RoomCategory(
        branch_id=branch.id,
        name=name,
        description=description.strip() if isinstance(description, str) else None,
        base_hourly_rate=hourly_rate,
        base_full_day_rate=full_day_rate,
        max_occupancy=max_occupancy,
        min_booking_hours=min_booking_hours,
        is_active=is_active,
    )

    try:
        db.session.add(category)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_room_category",
            "A room category with this name already exists in this branch.",
            409,
        )

    return (
        jsonify(
            {
                "message": "Room category created successfully.",
                "room_category": serialize_room_category(category),
            }
        ),
        201,
    )


@room_categories_bp.route("/<int:category_id>", methods=["PUT"])
@roles_required("owner", "branch_manager")
def update_room_category(category_id: int):
    """Update an existing room category within an authorized branch."""
    user = get_current_user()
    category = db.session.get(RoomCategory, category_id)
    if category is None:
        return json_error("not_found", "Room category was not found.", 404)

    if not authorize_branch_access(category.branch_id, user):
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
        if supplied_branch_id != category.branch_id:
            if user.role == "branch_manager":
                return json_error("forbidden", "You do not have access to this branch.", 403)
            return json_error(
                "invalid_branch_change",
                "Cannot reassign an existing room category to a different branch.",
                400,
            )

    if "name" in payload:
        name, name_err = _validate_category_name(payload.get("name"))
        if name_err is not None:
            return name_err
        duplicate = db.session.execute(
            db.select(RoomCategory.id).where(
                RoomCategory.branch_id == category.branch_id,
                func.lower(RoomCategory.name) == name.lower(),
                RoomCategory.id != category.id,
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            return json_error(
                "duplicate_room_category",
                "A room category with this name already exists in this branch.",
                409,
            )
        category.name = name

    if "description" in payload:
        desc = payload.get("description")
        if desc is not None and not isinstance(desc, str):
            return json_error("validation_error", "description must be a string.", 400)
        category.description = desc.strip() if isinstance(desc, str) else None

    if "base_hourly_rate" in payload:
        hourly_rate, hr_err = parse_optional_non_negative_decimal(
            payload.get("base_hourly_rate"),
            "base_hourly_rate",
        )
        if hr_err is not None:
            return hr_err
        category.base_hourly_rate = hourly_rate

    if "base_full_day_rate" in payload:
        full_day_rate, fd_err = parse_optional_non_negative_decimal(
            payload.get("base_full_day_rate"),
            "base_full_day_rate",
        )
        if fd_err is not None:
            return fd_err
        category.base_full_day_rate = full_day_rate

    if "max_occupancy" in payload:
        max_occupancy, occ_err = parse_int(
            payload.get("max_occupancy"),
            "max_occupancy",
            required=True,
            minimum=1,
        )
        if occ_err is not None:
            return occ_err
        category.max_occupancy = max_occupancy

    if "min_booking_hours" in payload:
        min_hours, min_err = parse_int(
            payload.get("min_booking_hours"),
            "min_booking_hours",
            required=True,
            minimum=1,
        )
        if min_err is not None:
            return min_err
        category.min_booking_hours = min_hours

    if "is_active" in payload:
        is_active, active_err = parse_bool(
            payload.get("is_active"),
            "is_active",
            allow_null=False,
        )
        if active_err is not None:
            return active_err
        category.is_active = is_active

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_room_category",
            "A room category with this name already exists in this branch.",
            409,
        )

    return (
        jsonify(
            {
                "message": "Room category updated successfully.",
                "room_category": serialize_room_category(category),
            }
        ),
        200,
    )


@room_categories_bp.route("/<int:category_id>", methods=["DELETE"])
@roles_required("owner", "branch_manager")
def delete_room_category(category_id: int):
    """Delete a room category only if no rooms reference it."""
    user = get_current_user()
    category = db.session.get(RoomCategory, category_id)
    if category is None:
        return json_error("not_found", "Room category was not found.", 404)

    if not authorize_branch_access(category.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    linked_room = db.session.execute(
        db.select(Room.id).where(Room.category_id == category.id).limit(1)
    ).scalar_one_or_none()
    if linked_room is not None:
        return json_error(
            "category_in_use",
            "Cannot delete room category because rooms are assigned to it.",
            409,
        )

    try:
        db.session.delete(category)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "category_in_use",
            "Cannot delete room category because it is referenced by existing records.",
            409,
        )

    return jsonify({"message": "Room category deleted successfully."}), 200
