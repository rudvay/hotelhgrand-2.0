from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from urllib.parse import urlparse

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.auth.decorators import owner_required
from app.auth.validators import validate_email
from app.extensions import db
from app.models import Booking, Branch, Room, User
from app.routes.helpers import (
    escape_like_pattern,
    get_json_body,
    json_error,
    parse_bool,
    parse_optional_bool_query,
)

branches_bp = Blueprint("branches", __name__, url_prefix="/api/branches")

PROTECTED_CORE_BRANCH_IDS = frozenset({1, 2, 3, 4})
ACTIVE_BLOCKING_BOOKING_STATUSES = ("pending", "confirmed", "checked_in")
_PHONE_ALLOWED_CHARS = set("0123456789+-() ")


def _format_dt(dt) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        from datetime import timezone

        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _validate_required_text(raw_val, field_name: str, *, max_len: int) -> tuple[str | None, tuple | None]:
    if not isinstance(raw_val, str) or not raw_val.strip():
        return None, json_error("validation_error", f"{field_name} is required.", 400)
    cleaned = raw_val.strip()
    if len(cleaned) > max_len:
        return None, json_error(
            "validation_error",
            f"{field_name} must not exceed {max_len} characters.",
            400,
        )
    return cleaned, None


def _validate_optional_text(raw_val, field_name: str, *, max_len: int) -> tuple[str | None, tuple | None]:
    if raw_val is None:
        return None, None
    if not isinstance(raw_val, str):
        return None, json_error("validation_error", f"{field_name} must be a string.", 400)
    cleaned = raw_val.strip()
    if not cleaned:
        return None, None
    if len(cleaned) > max_len:
        return None, json_error(
            "validation_error",
            f"{field_name} must not exceed {max_len} characters.",
            400,
        )
    return cleaned, None


def _validate_branch_code(raw_val) -> tuple[str | None, tuple | None]:
    cleaned, err = _validate_required_text(raw_val, "code", max_len=20)
    if err is not None:
        return None, err
    normalized = cleaned.upper()
    if not all(ch.isalnum() or ch in ("-", "_") for ch in normalized):
        return None, json_error(
            "validation_error",
            "code may contain only letters, digits, hyphens, and underscores.",
            400,
        )
    return normalized, None


def _validate_branch_phone(raw_val, field_name: str, *, required: bool) -> tuple[str | None, tuple | None]:
    if required:
        cleaned, err = _validate_required_text(raw_val, field_name, max_len=20)
    else:
        cleaned, err = _validate_optional_text(raw_val, field_name, max_len=20)
    if err is not None or cleaned is None:
        return cleaned, err
    if any(ch not in _PHONE_ALLOWED_CHARS for ch in cleaned):
        return None, json_error(
            "validation_error",
            f"{field_name} contains unsupported characters.",
            400,
        )
    digit_count = sum(1 for ch in cleaned if ch.isdigit())
    if digit_count < 7 or digit_count > 15:
        return None, json_error(
            "validation_error",
            f"{field_name} must contain between 7 and 15 digits.",
            400,
        )
    return cleaned, None


def _validate_google_maps_url(raw_val) -> tuple[str | None, tuple | None]:
    cleaned, err = _validate_optional_text(raw_val, "google_maps_url", max_len=500)
    if err is not None or cleaned is None:
        return cleaned, err
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() not in ("https", "http") or not parsed.netloc:
        return None, json_error(
            "validation_error",
            "google_maps_url must be a valid http:// or https:// URL.",
            400,
        )
    return cleaned, None


def _validate_coordinate(
    raw_val,
    field_name: str,
    *,
    min_value: float,
    max_value: float,
) -> tuple[Decimal | None, tuple | None]:
    if raw_val is None or (isinstance(raw_val, str) and not raw_val.strip()):
        return None, None
    if isinstance(raw_val, bool):
        return None, json_error("validation_error", f"{field_name} must be a valid number.", 400)
    try:
        dec = Decimal(str(raw_val).strip())
    except (InvalidOperation, ValueError):
        return None, json_error("validation_error", f"{field_name} must be a valid number.", 400)
    if not dec.is_finite():
        return None, json_error("validation_error", f"{field_name} must be a finite number.", 400)
    if dec < Decimal(str(min_value)) or dec > Decimal(str(max_value)):
        return None, json_error(
            "validation_error",
            f"{field_name} must be between {min_value} and {max_value}.",
            400,
        )
    return dec.quantize(Decimal("0.0000001"), rounding=ROUND_HALF_UP), None


def _branch_dependency_counts(branch_ids: list[int]) -> dict[int, dict[str, int]]:
    if not branch_ids:
        return {}
    counts: dict[int, dict[str, int]] = {
        bid: {
            "active_rooms_count": 0,
            "total_rooms_count": 0,
            "active_managers_count": 0,
            "active_bookings_count": 0,
            "total_bookings_count": 0,
        }
        for bid in branch_ids
    }

    for bid, total in db.session.execute(
        db.select(Room.branch_id, func.count(Room.id))
        .where(Room.branch_id.in_(branch_ids))
        .group_by(Room.branch_id)
    ).all():
        counts[bid]["total_rooms_count"] = int(total or 0)

    for bid, total in db.session.execute(
        db.select(Room.branch_id, func.count(Room.id))
        .where(Room.branch_id.in_(branch_ids), Room.is_active.is_(True))
        .group_by(Room.branch_id)
    ).all():
        counts[bid]["active_rooms_count"] = int(total or 0)

    for bid, total in db.session.execute(
        db.select(User.branch_id, func.count(User.id))
        .where(
            User.branch_id.in_(branch_ids),
            User.role == "branch_manager",
            User.is_active.is_(True),
        )
        .group_by(User.branch_id)
    ).all():
        counts[bid]["active_managers_count"] = int(total or 0)

    for bid, total in db.session.execute(
        db.select(Booking.branch_id, func.count(Booking.id))
        .where(Booking.branch_id.in_(branch_ids))
        .group_by(Booking.branch_id)
    ).all():
        counts[bid]["total_bookings_count"] = int(total or 0)

    for bid, total in db.session.execute(
        db.select(Booking.branch_id, func.count(Booking.id))
        .where(
            Booking.branch_id.in_(branch_ids),
            Booking.status.in_(ACTIVE_BLOCKING_BOOKING_STATUSES),
        )
        .group_by(Booking.branch_id)
    ).all():
        counts[bid]["active_bookings_count"] = int(total or 0)

    return counts


def _serialize_branch_admin(branch: Branch, metrics: dict[str, int] | None = None) -> dict:
    if metrics is None:
        metrics = _branch_dependency_counts([branch.id]).get(
            branch.id,
            {
                "active_rooms_count": 0,
                "total_rooms_count": 0,
                "active_managers_count": 0,
                "active_bookings_count": 0,
                "total_bookings_count": 0,
            },
        )
    identity_locked = bool(
        branch.id in PROTECTED_CORE_BRANCH_IDS or metrics["total_bookings_count"] > 0
    )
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
        "whatsapp": branch.whatsapp,
        "email": branch.email,
        "google_maps_url": branch.google_maps_url,
        "latitude": float(branch.latitude) if branch.latitude is not None else None,
        "longitude": float(branch.longitude) if branch.longitude is not None else None,
        "is_active": bool(branch.is_active),
        "identity_locked": identity_locked,
        "active_rooms_count": metrics["active_rooms_count"],
        "total_rooms_count": metrics["total_rooms_count"],
        "active_managers_count": metrics["active_managers_count"],
        "active_bookings_count": metrics["active_bookings_count"],
        "total_bookings_count": metrics["total_bookings_count"],
        "created_at": _format_dt(branch.created_at),
        "updated_at": _format_dt(branch.updated_at),
    }


def _check_duplicate_branch(*, code: str, name: str, city: str, exclude_id: int | None = None):
    code_stmt = db.select(Branch.id).where(func.upper(Branch.code) == code.upper())
    if exclude_id is not None:
        code_stmt = code_stmt.where(Branch.id != exclude_id)
    if db.session.execute(code_stmt).scalar_one_or_none() is not None:
        return json_error("duplicate_branch", f"A branch with code {code!r} already exists.", 409)

    name_city_stmt = db.select(Branch.id).where(
        func.lower(Branch.name) == name.lower(),
        func.lower(Branch.city) == city.lower(),
    )
    if exclude_id is not None:
        name_city_stmt = name_city_stmt.where(Branch.id != exclude_id)
    if db.session.execute(name_city_stmt).scalar_one_or_none() is not None:
        return json_error(
            "duplicate_branch",
            f"A branch named {name!r} in {city!r} already exists.",
            409,
        )
    return None


@branches_bp.route("", methods=["GET"])
@owner_required
def list_admin_branches():
    """Owner-only listing of all active and inactive branches with operational dependency counts."""
    is_active, active_err = parse_optional_bool_query(request.args.get("is_active"), "is_active")
    if active_err is not None:
        return active_err

    raw_q = request.args.get("q")
    search_term = ""
    if raw_q is not None:
        if not isinstance(raw_q, str):
            return json_error("validation_error", "q must be a string.", 400)
        search_term = raw_q.strip()
        if len(search_term) > 120:
            return json_error("validation_error", "q must not exceed 120 characters.", 400)

    stmt = db.select(Branch).order_by(Branch.id.asc())
    if is_active is not None:
        stmt = stmt.where(Branch.is_active.is_(is_active))
    if search_term:
        pattern = f"%{escape_like_pattern(search_term)}%"
        stmt = stmt.where(
            or_(
                Branch.name.ilike(pattern, escape="\\"),
                Branch.code.ilike(pattern, escape="\\"),
                Branch.city.ilike(pattern, escape="\\"),
                Branch.phone.ilike(pattern, escape="\\"),
            )
        )

    branches = db.session.execute(stmt).scalars().all()
    metrics_map = _branch_dependency_counts([b.id for b in branches])
    return (
        jsonify(
            {
                "branches": [_serialize_branch_admin(b, metrics_map.get(b.id)) for b in branches],
            }
        ),
        200,
    )


@branches_bp.route("/<int:branch_id>", methods=["GET"])
@owner_required
def get_admin_branch(branch_id: int):
    """Owner-only detail fetch for a single branch."""
    branch = db.session.get(Branch, branch_id)
    if branch is None:
        return json_error("not_found", "Branch was not found.", 404)
    return jsonify({"branch": _serialize_branch_admin(branch)}), 200


@branches_bp.route("", methods=["POST"])
@owner_required
def create_admin_branch():
    """Owner-only creation of a new expansion branch."""
    payload, err = get_json_body()
    if err is not None:
        return err

    if "id" in payload and payload.get("id") is not None:
        return json_error("validation_error", "Branch ID is managed automatically.", 400)

    name, name_err = _validate_required_text(payload.get("name"), "name", max_len=120)
    if name_err is not None:
        return name_err

    code, code_err = _validate_branch_code(payload.get("code"))
    if code_err is not None:
        return code_err

    city, city_err = _validate_required_text(payload.get("city"), "city", max_len=100)
    if city_err is not None:
        return city_err

    country, country_err = _validate_required_text(payload.get("country"), "country", max_len=100)
    if country_err is not None:
        return country_err

    phone, phone_err = _validate_branch_phone(payload.get("phone"), "phone", required=True)
    if phone_err is not None:
        return phone_err

    address, addr_err = _validate_optional_text(payload.get("address"), "address", max_len=255)
    if addr_err is not None:
        return addr_err

    state, state_err = _validate_optional_text(payload.get("state"), "state", max_len=100)
    if state_err is not None:
        return state_err

    postal_code, postal_err = _validate_optional_text(
        payload.get("postal_code"), "postal_code", max_len=20
    )
    if postal_err is not None:
        return postal_err

    whatsapp, wa_err = _validate_branch_phone(payload.get("whatsapp"), "whatsapp", required=False)
    if wa_err is not None:
        return wa_err

    email = None
    if payload.get("email") is not None and str(payload.get("email")).strip() != "":
        email, email_err = validate_email(payload.get("email"))
        if email_err is not None:
            return json_error("validation_error", email_err, 400)

    google_maps_url, maps_err = _validate_google_maps_url(payload.get("google_maps_url"))
    if maps_err is not None:
        return maps_err

    latitude, lat_err = _validate_coordinate(
        payload.get("latitude"), "latitude", min_value=-90, max_value=90
    )
    if lat_err is not None:
        return lat_err

    longitude, lng_err = _validate_coordinate(
        payload.get("longitude"), "longitude", min_value=-180, max_value=180
    )
    if lng_err is not None:
        return lng_err

    is_active = True
    if "is_active" in payload and payload.get("is_active") is not None:
        is_active, active_err = parse_bool(payload.get("is_active"), "is_active")
        if active_err is not None:
            return active_err

    dup_err = _check_duplicate_branch(code=code, name=name, city=city)
    if dup_err is not None:
        return dup_err

    branch = Branch(
        name=name,
        code=code,
        address=address,
        city=city,
        state=state,
        country=country,
        postal_code=postal_code,
        phone=phone,
        whatsapp=whatsapp,
        email=email,
        google_maps_url=google_maps_url,
        latitude=latitude,
        longitude=longitude,
        is_active=bool(is_active),
    )

    try:
        db.session.add(branch)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("duplicate_branch", "A branch with this code already exists.", 409)
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error creating branch")
        return json_error("validation_error", "Provided branch details are invalid.", 400)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error creating branch")
        return json_error("database_error", "Unable to create branch.", 503)

    return (
        jsonify(
            {
                "message": "Branch created successfully.",
                "branch": _serialize_branch_admin(branch),
            }
        ),
        201,
    )


@branches_bp.route("/<int:branch_id>", methods=["PATCH", "PUT"])
@owner_required
def update_admin_branch(branch_id: int):
    """Owner-only update of branch details while protecting core branch identities and history."""
    branch = db.session.get(Branch, branch_id)
    if branch is None:
        return json_error("not_found", "Branch was not found.", 404)

    payload, err = get_json_body()
    if err is not None:
        return err

    if "id" in payload and payload.get("id") != branch.id:
        return json_error("forbidden", "Branch primary-key IDs cannot be changed.", 403)
    if "is_active" in payload:
        return json_error(
            "validation_error",
            "Use PATCH /api/branches/<id>/status to activate or deactivate a branch.",
            400,
        )

    metrics = _branch_dependency_counts([branch.id]).get(branch.id, {})
    identity_locked = bool(
        branch.id in PROTECTED_CORE_BRANCH_IDS or metrics.get("total_bookings_count", 0) > 0
    )

    next_name = branch.name
    if "name" in payload:
        parsed_name, name_err = _validate_required_text(payload.get("name"), "name", max_len=120)
        if name_err is not None:
            return name_err
        if parsed_name != branch.name and identity_locked:
            return json_error(
                "branch_identity_locked",
                "Core branch identities and branches with historical bookings cannot be renamed.",
                409,
            )
        next_name = parsed_name

    next_code = branch.code
    if "code" in payload:
        parsed_code, code_err = _validate_branch_code(payload.get("code"))
        if code_err is not None:
            return code_err
        if parsed_code != branch.code and identity_locked:
            return json_error(
                "branch_identity_locked",
                "Core branch codes and branches with historical bookings cannot be changed.",
                409,
            )
        next_code = parsed_code

    next_city = branch.city
    if "city" in payload:
        next_city, city_err = _validate_required_text(payload.get("city"), "city", max_len=100)
        if city_err is not None:
            return city_err

    next_country = branch.country
    if "country" in payload:
        next_country, country_err = _validate_required_text(
            payload.get("country"), "country", max_len=100
        )
        if country_err is not None:
            return country_err

    next_phone = branch.phone
    if "phone" in payload:
        next_phone, phone_err = _validate_branch_phone(
            payload.get("phone"), "phone", required=True
        )
        if phone_err is not None:
            return phone_err

    next_address = branch.address
    if "address" in payload:
        next_address, addr_err = _validate_optional_text(
            payload.get("address"), "address", max_len=255
        )
        if addr_err is not None:
            return addr_err

    next_state = branch.state
    if "state" in payload:
        next_state, state_err = _validate_optional_text(
            payload.get("state"), "state", max_len=100
        )
        if state_err is not None:
            return state_err

    next_postal = branch.postal_code
    if "postal_code" in payload:
        next_postal, postal_err = _validate_optional_text(
            payload.get("postal_code"), "postal_code", max_len=20
        )
        if postal_err is not None:
            return postal_err

    next_whatsapp = branch.whatsapp
    if "whatsapp" in payload:
        next_whatsapp, wa_err = _validate_branch_phone(
            payload.get("whatsapp"), "whatsapp", required=False
        )
        if wa_err is not None:
            return wa_err

    next_email = branch.email
    if "email" in payload:
        raw_email = payload.get("email")
        if raw_email is None or (isinstance(raw_email, str) and not raw_email.strip()):
            next_email = None
        else:
            next_email, email_err = validate_email(raw_email)
            if email_err is not None:
                return json_error("validation_error", email_err, 400)

    next_maps = branch.google_maps_url
    if "google_maps_url" in payload:
        next_maps, maps_err = _validate_google_maps_url(payload.get("google_maps_url"))
        if maps_err is not None:
            return maps_err

    next_lat = branch.latitude
    if "latitude" in payload:
        next_lat, lat_err = _validate_coordinate(
            payload.get("latitude"), "latitude", min_value=-90, max_value=90
        )
        if lat_err is not None:
            return lat_err

    next_lng = branch.longitude
    if "longitude" in payload:
        next_lng, lng_err = _validate_coordinate(
            payload.get("longitude"), "longitude", min_value=-180, max_value=180
        )
        if lng_err is not None:
            return lng_err

    dup_err = _check_duplicate_branch(
        code=next_code, name=next_name, city=next_city, exclude_id=branch.id
    )
    if dup_err is not None:
        return dup_err

    branch.name = next_name
    branch.code = next_code
    branch.city = next_city
    branch.country = next_country
    branch.phone = next_phone
    branch.address = next_address
    branch.state = next_state
    branch.postal_code = next_postal
    branch.whatsapp = next_whatsapp
    branch.email = next_email
    branch.google_maps_url = next_maps
    branch.latitude = next_lat
    branch.longitude = next_lng

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error("duplicate_branch", "Branch code already exists.", 409)
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error updating branch id=%s", branch.id)
        return json_error("validation_error", "Provided branch details are invalid.", 400)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error updating branch id=%s", branch.id)
        return json_error("database_error", "Unable to update branch.", 503)

    return (
        jsonify(
            {
                "message": "Branch updated successfully.",
                "branch": _serialize_branch_admin(branch),
            }
        ),
        200,
    )


@branches_bp.route("/<int:branch_id>/status", methods=["PATCH"])
@owner_required
def update_admin_branch_status(branch_id: int):
    """Owner-only activation/deactivation with strict active booking and manager safety guards."""
    branch = db.session.get(Branch, branch_id)
    if branch is None:
        return json_error("not_found", "Branch was not found.", 404)

    payload, err = get_json_body()
    if err is not None:
        return err

    if "is_active" not in payload:
        return json_error("validation_error", "is_active is required.", 400)

    is_active_val, active_err = parse_bool(payload.get("is_active"), "is_active")
    if active_err is not None:
        return active_err

    if not is_active_val:
        metrics = _branch_dependency_counts([branch.id]).get(branch.id, {})
        active_bookings = metrics.get("active_bookings_count", 0)
        active_managers = metrics.get("active_managers_count", 0)
        if active_bookings > 0 or active_managers > 0:
            reasons: list[str] = []
            if active_bookings > 0:
                reasons.append(f"{active_bookings} active/upcoming booking(s)")
            if active_managers > 0:
                reasons.append(f"{active_managers} active branch manager account(s)")
            return (
                jsonify(
                    {
                        "error": "branch_deactivation_blocked",
                        "message": (
                            f"Cannot deactivate {branch.name} while it still has "
                            + " and ".join(reasons)
                            + ". Complete or cancel active bookings and reassign or deactivate assigned managers first."
                        ),
                        "blockers": {
                            "active_bookings_count": active_bookings,
                            "active_managers_count": active_managers,
                        },
                    }
                ),
                409,
            )

    branch.is_active = bool(is_active_val)
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error updating branch status id=%s", branch.id)
        return json_error("database_error", "Unable to update branch status.", 503)

    status_label = "activated" if branch.is_active else "deactivated"
    return (
        jsonify(
            {
                "message": f"Branch {status_label} successfully.",
                "branch": _serialize_branch_admin(branch),
            }
        ),
        200,
    )
