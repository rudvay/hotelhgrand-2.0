from datetime import timedelta, timezone
from decimal import Decimal

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import selectinload

import app.services.availability as avail_svc
from app.auth.guest_tokens import create_guest_booking_token, verify_guest_booking_token
from app.auth.validators import parse_and_normalize_phone, validate_email
from app.extensions import db
from app.models import (
    MAX_FEEDBACK_COMMENT_LENGTH,
    MAX_FEEDBACK_RATING,
    MIN_FEEDBACK_RATING,
    Booking,
    Branch,
    CustomerFeedback,
    Room,
    RoomCategory,
)
from app.routes.helpers import (
    build_rate_limiter_unavailable_error,
    enforce_rate_limit_buckets,
    get_client_ip,
    get_json_body,
    json_error,
    parse_int,
    parse_optional_bool_query,
    parse_rate_limit_int,
    to_optional_money_float,
)
from app.services.availability import (
    SUPPORTED_CURRENCY,
    UNBOOKABLE_ROOM_STATUSES,
    ZERO_MONEY,
    compute_booking_balance,
    find_available_rooms,
    find_public_category_options,
    is_room_operationally_bookable,
    parse_utc_datetime,
    resolve_public_room_availability_pricing,
    sanitize_public_category_description,
    validate_booking_type,
)
from app.services.booking_service import (
    compute_public_booking_legacy_request_hash,
    compute_public_booking_request_hash,
    compute_public_category_booking_request_hash,
    execute_locked_booking_cancellation,
    execute_locked_booking_creation,
    execute_locked_category_booking_creation,
    parse_public_booking_schedule,
    resolve_booking_cancellation_audit,
    resolve_or_create_guest_customer,
    resolve_public_booking_idempotency_replay,
    sweep_expired_unpaid_bookings_safely,
    validate_guest_contact,
    validate_guest_contact_with_raw,
    validate_idempotency_key_header,
    validate_public_check_in_not_past,
    validate_special_requests,
)
from app.services.online_payment_service import (
    get_guest_payment_status,
    initiate_or_resume_guest_order,
    verify_guest_payment,
)

public_bp = Blueprint("public", __name__, url_prefix="/api/public")

CENT = Decimal("0.01")


def _to_money_float(value) -> float:
    """Convert a Numeric(10, 2) value via Decimal before JSON float serialization."""
    return float(Decimal(str(value)).quantize(CENT))


def _serialize_public_branch(branch: Branch) -> dict:
    """Serialize an active Branch with safe customer-facing fields only."""
    raw_address = branch.address.strip() if isinstance(branch.address, str) else ""
    safe_address = (
        None
        if not raw_address or raw_address.lower().startswith("temporary dev property")
        else raw_address
    )
    return {
        "id": branch.id,
        "name": branch.name,
        "code": branch.code,
        "address": safe_address,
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
        "is_operationally_bookable": bool(is_room_operationally_bookable(room)),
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
            "description": sanitize_public_category_description(room.category.description),
            "max_occupancy": room.category.max_occupancy,
            "min_booking_hours": room.category.min_booking_hours,
            "base_hourly_rate": to_optional_money_float(room.category.base_hourly_rate),
            "base_full_day_rate": to_optional_money_float(room.category.base_full_day_rate),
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
    pricing_result=None,
) -> dict:
    """Serialize a room confirmed available and priced by the shared availability service."""
    data = _serialize_public_room(room)
    if booking_type is not None and pricing_result is not None:
        data["booking_type"] = booking_type
        data["duration_units"] = pricing_result.duration_units
        data["unit_rate"] = float(pricing_result.unit_rate)
        data["estimated_total"] = float(pricing_result.total_amount)
        data["pricing_mode"] = pricing_result.pricing_mode
        data["base_package_price"] = (
            float(pricing_result.base_package_price)
            if pricing_result.base_package_price is not None
            else None
        )
        data["extra_person_count"] = pricing_result.extra_person_count
        data["extra_person_fee_total"] = float(pricing_result.extra_person_fee_total)
        data["pricing_snapshot"] = pricing_result.pricing_snapshot
    return data


@public_bp.route("/branches", methods=["GET"])
def list_public_branches():
    """List all active hotel branches for public customer discovery."""
    limit_err = _enforce_public_discovery_rate_limit()
    if limit_err is not None:
        return limit_err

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
    limit_err = _enforce_public_discovery_rate_limit()
    if limit_err is not None:
        return limit_err

    branch = db.session.execute(
        db.select(Branch).where(Branch.id == branch_id, Branch.is_active.is_(True))
    ).scalar_one_or_none()
    if branch is None:
        return json_error("not_found", "Branch was not found.", 404)
    return jsonify({"branch": _serialize_public_branch(branch)}), 200


def _parse_category_query_filters(*, allow_branch_filter: bool):
    """Parse shared query filters for public category discovery and availability checks."""
    scoped_branch_id = None
    if allow_branch_filter:
        raw_branch_id = request.args.get("branch_id")
        if raw_branch_id is not None and raw_branch_id != "":
            parsed_bid, b_err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
            if b_err is not None:
                return None, b_err
            branch = db.session.get(Branch, parsed_bid)
            if branch is None:
                return None, json_error("branch_not_found", "Target branch was not found.", 404)
            if not branch.is_active:
                return None, json_error("branch_inactive", "Target branch is inactive.", 400)
            scoped_branch_id = branch.id

    is_ac_filter, ac_err = parse_optional_bool_query(request.args.get("is_ac"), "is_ac")
    if ac_err is not None:
        return None, ac_err

    raw_type = request.args.get("booking_type")
    if raw_type is not None and raw_type != "":
        booking_type, type_err = validate_booking_type(raw_type)
        if type_err is not None:
            return None, type_err
    else:
        booking_type = "hourly"

    guest_count, gc_err = parse_int(
        request.args.get("guest_count"),
        "guest_count",
        required=False,
        minimum=1,
    )
    if gc_err is not None:
        return None, gc_err

    raw_ci = request.args.get("check_in_at")
    raw_co = request.args.get("check_out_at")
    check_in_at = None
    check_out_at = None
    if (raw_ci is not None and raw_ci != "") or (raw_co is not None and raw_co != ""):
        check_in_at, ci_err = parse_utc_datetime(raw_ci, "check_in_at")
        if ci_err is not None:
            return None, ci_err
        check_out_at, co_err = parse_utc_datetime(raw_co, "check_out_at")
        if co_err is not None:
            return None, co_err
        if check_out_at <= check_in_at:
            return None, json_error(
                "validation_error",
                "check_out_at must be strictly after check_in_at.",
                400,
            )
        past_err = validate_public_check_in_not_past(check_in_at)
        if past_err is not None:
            return None, past_err

    return (
        {
            "branch_id": scoped_branch_id,
            "is_ac": is_ac_filter,
            "booking_type": booking_type,
            "guest_count": guest_count,
            "check_in_at": check_in_at,
            "check_out_at": check_out_at,
        },
        None,
    )


@public_bp.route("/categories", methods=["GET"])
def list_public_categories():
    """List branch-scoped room categories and AC/Non-AC options without exposing room numbers."""
    has_window_query = bool(
        (request.args.get("check_in_at") or "").strip()
        or (request.args.get("check_out_at") or "").strip()
    )
    limit_err = _enforce_public_discovery_rate_limit(heavy_availability=has_window_query)
    if limit_err is not None:
        return limit_err

    parsed, err = _parse_category_query_filters(allow_branch_filter=True)
    if err is not None:
        return err

    if has_window_query:
        sweep_expired_unpaid_bookings_safely()

    category_id, cat_err = parse_int(
        request.args.get("category_id"),
        "category_id",
        required=False,
        minimum=1,
    )
    if cat_err is not None:
        return cat_err

    options, opt_err = find_public_category_options(
        branch_id=parsed["branch_id"],
        category_id=category_id,
        is_ac=parsed["is_ac"],
        booking_type=parsed["booking_type"],
        check_in_at=parsed["check_in_at"],
        check_out_at=parsed["check_out_at"],
        guest_count=parsed["guest_count"],
    )
    if opt_err is not None:
        return opt_err

    return (
        jsonify(
            {
                "branch_id": parsed["branch_id"],
                "booking_type": parsed["booking_type"],
                "check_in_at": (
                    parsed["check_in_at"].isoformat() if parsed["check_in_at"] else None
                ),
                "check_out_at": (
                    parsed["check_out_at"].isoformat() if parsed["check_out_at"] else None
                ),
                "availability_checked": bool(
                    parsed["check_in_at"] and parsed["check_out_at"]
                ),
                "categories": options,
            }
        ),
        200,
    )


@public_bp.route("/categories/<int:category_id>", methods=["GET"])
def get_public_category(category_id: int):
    """Fetch a single active room category and its live AC/Non-AC variant availability."""
    has_window_query = bool(
        (request.args.get("check_in_at") or "").strip()
        or (request.args.get("check_out_at") or "").strip()
    )
    limit_err = _enforce_public_discovery_rate_limit(heavy_availability=has_window_query)
    if limit_err is not None:
        return limit_err

    category = db.session.execute(
        db.select(RoomCategory)
        .join(Branch, RoomCategory.branch_id == Branch.id)
        .options(selectinload(RoomCategory.branch))
        .where(
            RoomCategory.id == category_id,
            RoomCategory.is_active.is_(True),
            Branch.is_active.is_(True),
        )
    ).scalar_one_or_none()
    if category is None:
        return json_error("not_found", "Room category was not found.", 404)

    parsed, err = _parse_category_query_filters(allow_branch_filter=False)
    if err is not None:
        return err

    if has_window_query:
        sweep_expired_unpaid_bookings_safely()

    variants, opt_err = find_public_category_options(
        branch_id=category.branch_id,
        category_id=category.id,
        is_ac=parsed["is_ac"],
        booking_type=parsed["booking_type"],
        check_in_at=parsed["check_in_at"],
        check_out_at=parsed["check_out_at"],
        guest_count=parsed["guest_count"],
    )
    if opt_err is not None:
        return opt_err

    return (
        jsonify(
            {
                "category": {
                    "id": category.id,
                    "branch_id": category.branch_id,
                    "name": category.name,
                    "description": sanitize_public_category_description(category.description),
                    "max_occupancy": category.max_occupancy,
                    "min_booking_hours": category.min_booking_hours,
                    "base_hourly_rate": to_optional_money_float(category.base_hourly_rate),
                    "base_full_day_rate": to_optional_money_float(
                        category.base_full_day_rate
                    ),
                    "branch": (
                        _serialize_public_branch(category.branch)
                        if category.branch is not None
                        else None
                    ),
                },
                "booking_type": parsed["booking_type"],
                "check_in_at": (
                    parsed["check_in_at"].isoformat() if parsed["check_in_at"] else None
                ),
                "check_out_at": (
                    parsed["check_out_at"].isoformat() if parsed["check_out_at"] else None
                ),
                "availability_checked": bool(
                    parsed["check_in_at"] and parsed["check_out_at"]
                ),
                "variants": variants,
            }
        ),
        200,
    )


@public_bp.route("/rooms", methods=["GET"])
def list_public_rooms():
    """List active, operationally bookable rooms under active branches and active categories."""
    limit_err = _enforce_public_discovery_rate_limit()
    if limit_err is not None:
        return limit_err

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
            Room.status.notin_(UNBOOKABLE_ROOM_STATUSES),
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
    limit_err = _enforce_public_discovery_rate_limit()
    if limit_err is not None:
        return limit_err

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
    limit_err = _enforce_public_discovery_rate_limit(heavy_availability=True)
    if limit_err is not None:
        return limit_err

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

    sweep_expired_unpaid_bookings_safely()

    past_err = validate_public_check_in_not_past(check_in_at)
    if past_err is not None:
        return past_err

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

    candidate_rooms = find_available_rooms(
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

    available_rooms_payload: list[dict] = []
    for room in candidate_rooms:
        is_bookable, pricing_result = resolve_public_room_availability_pricing(
            room,
            check_in_at,
            check_out_at,
            booking_type=booking_type,
            guest_count=guest_count,
        )
        if not is_bookable:
            continue
        available_rooms_payload.append(
            _serialize_public_available_room(
                room,
                booking_type=booking_type,
                pricing_result=pricing_result,
            )
        )

    return (
        jsonify(
            {
                "check_in_at": check_in_at.isoformat(),
                "check_out_at": check_out_at.isoformat(),
                "branch_id": scoped_branch_id,
                "booking_type": booking_type,
                "available_count": len(available_rooms_payload),
                "available_rooms": available_rooms_payload,
            }
        ),
        200,
    )


def _format_guest_dt(dt) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _serialize_guest_booking(booking: Booking) -> dict:
    """Serialize a single booking safely for guest confirmation without user IDs or secrets."""
    payments_list = list(booking.payments or [])
    booking_total, paid_amount, refunded_amount, outstanding_balance = compute_booking_balance(
        booking, payments_list
    )
    if booking_total <= ZERO_MONEY or paid_amount <= ZERO_MONEY:
        payment_status = "unpaid"
    elif outstanding_balance <= ZERO_MONEY:
        payment_status = "paid"
    else:
        payment_status = "partially_paid"

    late_payment_review = any(
        bool(getattr(p, "post_cancellation", False))
        and bool(getattr(p, "requires_investigation", False))
        and getattr(p, "investigation_status", None) == "late_payment_review"
        for p in payments_list
    )

    guest_name = booking.guest_name or (booking.customer.full_name if booking.customer else None)
    guest_email = booking.guest_email or (booking.customer.email if booking.customer else None)
    guest_phone = booking.guest_phone or (booking.customer.phone if booking.customer else None)

    audit = resolve_booking_cancellation_audit(booking)
    data = {
        "id": booking.id,
        "booking_reference": booking.booking_reference,
        "branch_id": booking.branch_id,
        "room_id": booking.room_id,
        "booking_type": booking.booking_type,
        "booking_source": booking.booking_source,
        "status": booking.status,
        "check_in_at": _format_guest_dt(booking.check_in_at),
        "check_out_at": _format_guest_dt(booking.check_out_at),
        "actual_check_in_at": _format_guest_dt(booking.actual_check_in_at),
        "actual_check_out_at": _format_guest_dt(booking.actual_check_out_at),
        "guest_count": booking.guest_count,
        "duration_units": booking.duration_units,
        "unit_rate": float(booking.unit_rate),
        "total_amount": float(booking.total_amount),
        "pricing_mode": booking.pricing_mode or booking.booking_type,
        "base_package_price": (
            float(booking.base_package_price)
            if booking.base_package_price is not None
            else None
        ),
        "extra_person_count": booking.extra_person_count or 0,
        "extra_person_fee_total": float(booking.extra_person_fee_total or 0),
        "pricing_snapshot": booking.pricing_snapshot,
        "currency": SUPPORTED_CURRENCY,
        "payment_status": payment_status,
        "late_payment_review": late_payment_review,
        "paid_amount": float(paid_amount),
        "refunded_amount": float(refunded_amount),
        "outstanding_balance": float(outstanding_balance),
        "special_requests": booking.special_requests,
        "cancellation_reason": audit["cancellation_reason"],
        "cancelled_at": audit["cancelled_at"],
        "cancelled_at_ist": audit["cancelled_at_ist"],
        "cancellation_initiator": audit["initiated_by"],
        "cancellation_source": audit["cancellation_source"],
        "created_at": _format_guest_dt(booking.created_at),
        "updated_at": _format_guest_dt(booking.updated_at),
        "guest": {
            "full_name": guest_name,
            "email": guest_email,
            "phone": guest_phone,
        },
    }
    if booking.branch is not None:
        data["branch"] = _serialize_public_branch(booking.branch)
    if booking.room is not None:
        data["room"] = {
            "id": booking.room.id,
            "room_number": booking.room.room_number,
            "floor": booking.room.floor,
            "is_ac": bool(booking.room.is_ac),
            "amenities": list(booking.room.amenities) if booking.room.amenities else [],
            "category_id": booking.room.category_id,
            "category_name": booking.room.category.name if booking.room.category else None,
        }
    return data


def _extract_guest_token_from_header() -> tuple[str | None, tuple | None]:
    if "guest_token" in request.args or "token" in request.args:
        return None, json_error(
            "validation_error",
            "Guest access token must not be passed in URL query parameters; use the X-Guest-Token header.",
            400,
        )
    raw_token = request.headers.get("X-Guest-Token")
    return raw_token, None


def _load_authorized_guest_booking(
    booking_reference: str,
) -> tuple[Booking | None, dict | None, tuple | None]:
    raw_token, header_err = _extract_guest_token_from_header()
    if header_err is not None:
        return None, None, header_err

    claims, token_err = verify_guest_booking_token(raw_token, booking_reference)
    if token_err is not None:
        return None, None, token_err

    booking = db.session.execute(
        db.select(Booking)
        .options(
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.branch),
            selectinload(Booking.customer),
            selectinload(Booking.payments),
        )
        .where(
            Booking.id == claims["booking_id"],
            Booking.booking_reference == claims["booking_reference"],
        )
    ).scalar_one_or_none()
    if booking is None:
        return None, None, json_error("not_found", "Booking was not found.", 404)

    return booking, claims, None


_PUBLIC_RATE_LIMIT_EXTENSION = "public_booking_rate_limiter"


def _enforce_public_booking_rate_limit(
    *,
    email: str | None = None,
    phone: str | None = None,
):
    if not current_app.config.get("PUBLIC_BOOKING_RATE_LIMIT_ENABLED", True):
        return None

    try:
        window_seconds = parse_rate_limit_int("PUBLIC_BOOKING_RATE_LIMIT_WINDOW_SECONDS", 300)
        ip_limit = parse_rate_limit_int("PUBLIC_BOOKING_RATE_LIMIT_IP_MAX_REQUESTS", 20)
        contact_limit = parse_rate_limit_int("PUBLIC_BOOKING_RATE_LIMIT_CONTACT_MAX_REQUESTS", 5)
    except Exception:
        current_app.logger.exception("Invalid public booking rate-limit configuration; failing closed.")
        return build_rate_limiter_unavailable_error()

    remote_ip = get_client_ip()
    buckets: list[tuple[str, int, int]] = []
    if email is None and phone is None:
        buckets.append((f"ip:{remote_ip}", ip_limit, window_seconds))
    else:
        # Scope contact buckets per client IP so one caller cannot lock out another client's booking.
        if email:
            buckets.append((f"booking_contact_email:{remote_ip}:{email}", contact_limit, window_seconds))
        if phone:
            buckets.append((f"booking_contact_phone:{remote_ip}:{phone}", contact_limit, window_seconds))

    return enforce_rate_limit_buckets(
        _PUBLIC_RATE_LIMIT_EXTENSION,
        buckets,
        message="Too many booking attempts. Please wait a moment and try again.",
    )


def _enforce_public_discovery_rate_limit(*, heavy_availability: bool = False):
    if not current_app.config.get("PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED", True):
        return None

    try:
        window_seconds = parse_rate_limit_int("PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_SECONDS", 60)
        discovery_ip_limit = parse_rate_limit_int(
            "PUBLIC_DISCOVERY_RATE_LIMIT_IP_MAX_REQUESTS", 120
        )
        availability_ip_limit = parse_rate_limit_int(
            "PUBLIC_AVAILABILITY_RATE_LIMIT_IP_MAX_REQUESTS", 60
        )
    except Exception:
        current_app.logger.exception(
            "Invalid public discovery rate-limit configuration; failing closed."
        )
        return build_rate_limiter_unavailable_error()

    remote_ip = get_client_ip()
    buckets: list[tuple[str, int, int]] = [
        (f"pub_disc_ip:{remote_ip}", discovery_ip_limit, window_seconds),
    ]
    if heavy_availability:
        buckets.append((f"pub_avail_ip:{remote_ip}", availability_ip_limit, window_seconds))

    return enforce_rate_limit_buckets(
        _PUBLIC_RATE_LIMIT_EXTENSION,
        buckets,
        message="Too many discovery and availability requests. Please wait a moment and try again.",
    )


def _enforce_public_guest_read_rate_limit(*, booking_reference: str | None = None):
    if not current_app.config.get("PUBLIC_GUEST_READ_RATE_LIMIT_ENABLED", True):
        return None

    try:
        window_seconds = parse_rate_limit_int("PUBLIC_GUEST_READ_RATE_LIMIT_WINDOW_SECONDS", 60)
        ip_limit = parse_rate_limit_int("PUBLIC_GUEST_READ_RATE_LIMIT_IP_MAX_REQUESTS", 60)
        booking_limit = parse_rate_limit_int(
            "PUBLIC_GUEST_READ_RATE_LIMIT_BOOKING_MAX_REQUESTS", 40
        )
    except Exception:
        current_app.logger.exception(
            "Invalid public guest-read rate-limit configuration; failing closed."
        )
        return build_rate_limiter_unavailable_error()

    if booking_reference is None:
        buckets = [(f"guest_read_ip:{get_client_ip()}", ip_limit, window_seconds)]
    else:
        buckets = [(f"guest_read_ref:{booking_reference.strip().upper()}", booking_limit, window_seconds)]

    return enforce_rate_limit_buckets(
        _PUBLIC_RATE_LIMIT_EXTENSION,
        buckets,
        message="Too many booking lookup requests. Please wait a moment and try again.",
    )


def _enforce_public_guest_cancel_rate_limit(*, booking_reference: str | None = None):
    if not current_app.config.get("PUBLIC_GUEST_CANCEL_RATE_LIMIT_ENABLED", True):
        return None

    try:
        window_seconds = parse_rate_limit_int("PUBLIC_GUEST_CANCEL_RATE_LIMIT_WINDOW_SECONDS", 300)
        ip_limit = parse_rate_limit_int("PUBLIC_GUEST_CANCEL_RATE_LIMIT_IP_MAX_REQUESTS", 20)
        booking_limit = parse_rate_limit_int(
            "PUBLIC_GUEST_CANCEL_RATE_LIMIT_BOOKING_MAX_REQUESTS", 10
        )
    except Exception:
        current_app.logger.exception(
            "Invalid public guest-cancel rate-limit configuration; failing closed."
        )
        return build_rate_limiter_unavailable_error()

    if booking_reference is None:
        buckets = [(f"guest_cancel_ip:{get_client_ip()}", ip_limit, window_seconds)]
    else:
        buckets = [(f"guest_cancel_ref:{booking_reference.strip().upper()}", booking_limit, window_seconds)]

    return enforce_rate_limit_buckets(
        _PUBLIC_RATE_LIMIT_EXTENSION,
        buckets,
        message="Too many cancellation requests. Please wait a moment and try again.",
    )


def _enforce_public_guest_feedback_rate_limit(*, booking_reference: str | None = None):
    if not current_app.config.get("PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_ENABLED", True):
        return None

    try:
        window_seconds = parse_rate_limit_int("PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_WINDOW_SECONDS", 300)
        ip_limit = parse_rate_limit_int("PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_IP_MAX_REQUESTS", 20)
        booking_limit = parse_rate_limit_int(
            "PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_BOOKING_MAX_REQUESTS", 5
        )
    except Exception:
        current_app.logger.exception(
            "Invalid public guest-feedback rate-limit configuration; failing closed."
        )
        return build_rate_limiter_unavailable_error()

    if booking_reference is None:
        buckets = [(f"guest_feedback_ip:{get_client_ip()}", ip_limit, window_seconds)]
    else:
        buckets = [
            (f"guest_feedback_ref:{booking_reference.strip().upper()}", booking_limit, window_seconds)
        ]

    return enforce_rate_limit_buckets(
        _PUBLIC_RATE_LIMIT_EXTENSION,
        buckets,
        message="Too many feedback requests. Please wait a moment and try again.",
    )


def _serialize_public_feedback(item: CustomerFeedback, *, booking_reference: str) -> dict:
    """Serialize booking-linked guest feedback without exposing any guest contact details."""
    return {
        "id": item.id,
        "booking_reference": booking_reference,
        "branch_id": item.branch_id,
        "rating": item.rating,
        "comment": item.comment,
        "created_at": _format_guest_dt(item.created_at),
    }


def _enforce_public_payment_rate_limit(booking_reference: str | None = None):
    if not current_app.config.get("PUBLIC_PAYMENT_RATE_LIMIT_ENABLED", True):
        return None

    try:
        window_seconds = parse_rate_limit_int("PUBLIC_PAYMENT_RATE_LIMIT_WINDOW_SECONDS", 60)
        ip_limit = parse_rate_limit_int("PUBLIC_PAYMENT_RATE_LIMIT_IP_MAX_REQUESTS", 30)
        booking_limit = parse_rate_limit_int("PUBLIC_PAYMENT_RATE_LIMIT_BOOKING_MAX_REQUESTS", 20)
    except Exception:
        current_app.logger.exception(
            "Invalid public payment rate-limit configuration; failing closed."
        )
        return build_rate_limiter_unavailable_error()

    remote_ip = get_client_ip()
    buckets: list[tuple[str, int, int]] = [(f"pay_ip:{remote_ip}", ip_limit, window_seconds)]
    if booking_reference:
        buckets.append(
            (f"pay_ref:{booking_reference.strip().upper()}", booking_limit, window_seconds)
        )

    return enforce_rate_limit_buckets(
        _PUBLIC_RATE_LIMIT_EXTENSION,
        buckets,
        message="Too many payment requests. Please wait a moment and try again.",
    )


@public_bp.route("/bookings", methods=["POST"])
def create_public_guest_booking():
    """Create and auto-confirm an online guest booking without requiring customer login."""
    ip_limit_err = _enforce_public_booking_rate_limit()
    if ip_limit_err is not None:
        return ip_limit_err

    if "idempotency_key" in request.args or "Idempotency-Key" in request.args:
        return json_error(
            "validation_error",
            "Idempotency key must not be passed in URL query parameters; use the Idempotency-Key header.",
            400,
        )

    idempotency_key = None
    if "Idempotency-Key" in request.headers:
        idempotency_key, idem_hdr_err = validate_idempotency_key_header(
            request.headers.get("Idempotency-Key")
        )
        if idem_hdr_err is not None:
            return idem_hdr_err

    payload, err = get_json_body()
    if err is not None:
        return err

    contact, contact_err = validate_guest_contact_with_raw(payload)
    if contact_err is not None:
        return contact_err
    full_name, email, phone, raw_trimmed_phone = contact

    branch_id, branch_err = parse_int(payload.get("branch_id"), "branch_id", required=True, minimum=1)
    if branch_err is not None:
        return branch_err

    has_room_id = "room_id" in payload and payload.get("room_id") is not None
    has_category_id = "category_id" in payload and payload.get("category_id") is not None

    if has_room_id and has_category_id:
        return json_error(
            "validation_error",
            "Specify either category_id or room_id, not both.",
            400,
        )
    if not has_room_id and not has_category_id:
        return json_error(
            "validation_error",
            "category_id is required.",
            400,
        )

    room_id = None
    category_id = None
    is_ac_filter = None
    if has_category_id:
        category_id, cat_err = parse_int(
            payload.get("category_id"),
            "category_id",
            required=True,
            minimum=1,
        )
        if cat_err is not None:
            return cat_err
        if "is_ac" in payload and payload.get("is_ac") is not None:
            raw_is_ac = payload.get("is_ac")
            if not isinstance(raw_is_ac, bool):
                return json_error(
                    "validation_error",
                    "is_ac must be a boolean.",
                    400,
                )
            is_ac_filter = raw_is_ac
    else:
        room_id, room_err = parse_int(payload.get("room_id"), "room_id", required=True, minimum=1)
        if room_err is not None:
            return room_err

    booking_type, type_err = validate_booking_type(payload.get("booking_type"))
    if type_err is not None:
        return type_err

    if "booking_source" in payload and payload.get("booking_source") is not None:
        raw_source = str(payload.get("booking_source")).strip()
        if raw_source != "online":
            return json_error(
                "forbidden",
                "Public guest bookings must use booking_source 'online'.",
                403,
            )

    check_in_at, check_out_at, sched_err = parse_public_booking_schedule(
        payload,
        booking_type,
        validate_not_past=(idempotency_key is None),
    )
    if sched_err is not None:
        return sched_err

    if "guest_count" in payload and payload.get("guest_count") is not None:
        guest_count, gc_err = parse_int(payload.get("guest_count"), "guest_count", required=True, minimum=1)
        if gc_err is not None:
            return gc_err
    else:
        guest_count = 1

    special_requests, sr_err = validate_special_requests(payload.get("special_requests"))
    if sr_err is not None:
        return sr_err

    request_hash = None
    compatible_request_hashes: tuple[str, ...] = ()
    if idempotency_key is not None:
        if category_id is not None:
            request_hash = compute_public_category_booking_request_hash(
                branch_id=branch_id,
                category_id=category_id,
                is_ac=is_ac_filter,
                booking_type=booking_type,
                booking_source="online",
                check_in_at=check_in_at,
                check_out_at=check_out_at,
                guest_count=guest_count,
                full_name=full_name,
                email=email,
                phone=phone,
                special_requests=special_requests,
            )
        else:
            request_hash = compute_public_booking_request_hash(
                branch_id=branch_id,
                room_id=room_id,
                booking_type=booking_type,
                booking_source="online",
                check_in_at=check_in_at,
                check_out_at=check_out_at,
                guest_count=guest_count,
                full_name=full_name,
                email=email,
                phone=phone,
                special_requests=special_requests,
            )
            if raw_trimmed_phone != phone:
                legacy_hash = compute_public_booking_legacy_request_hash(
                    branch_id=branch_id,
                    room_id=room_id,
                    booking_type=booking_type,
                    booking_source="online",
                    check_in_at=check_in_at,
                    check_out_at=check_out_at,
                    guest_count=guest_count,
                    full_name=full_name,
                    email=email,
                    phone=raw_trimmed_phone,
                    special_requests=special_requests,
                )
                if legacy_hash != request_hash:
                    compatible_request_hashes = (legacy_hash,)
        replay_booking, replay_exp, replay_err = resolve_public_booking_idempotency_replay(
            idempotency_key,
            request_hash,
            compatible_request_hashes=compatible_request_hashes,
        )
        if replay_err is not None:
            db.session.rollback()
            return replay_err
        if replay_booking is not None:
            guest_token, expires_at = create_guest_booking_token(
                replay_booking,
                expires_at_override=replay_exp,
            )
            serialized_replay = _serialize_guest_booking(replay_booking)
            db.session.rollback()
            return (
                jsonify(
                    {
                        "message": "Booking confirmed successfully.",
                        "booking": serialized_replay,
                        "guest_token": guest_token,
                        "guest_token_expires_at": expires_at.isoformat(),
                        "idempotent_replay": True,
                    }
                ),
                200,
            )

        # End fast-path unlocked read transaction cleanly before past-check-in/booking lock.
        db.session.rollback()

        past_err = validate_public_check_in_not_past(check_in_at)
        if past_err is not None:
            return past_err

    contact_limit_err = _enforce_public_booking_rate_limit(email=email, phone=phone)
    if contact_limit_err is not None:
        return contact_limit_err

    sweep_expired_unpaid_bookings_safely()

    def _resolve_guest_id():
        guest_user, g_err = resolve_or_create_guest_customer(
            full_name,
            email,
            phone,
            branch_id=branch_id,
            room_id=room_id,
        )
        if g_err is not None:
            return None, g_err
        return guest_user.id, None

    idempotency_meta: dict = {}
    if category_id is not None:
        created_booking, create_err = execute_locked_category_booking_creation(
            branch_id=branch_id,
            category_id=category_id,
            is_ac=is_ac_filter,
            booking_type=booking_type,
            booking_source="online",
            check_in_at=check_in_at,
            check_out_at=check_out_at,
            guest_count=guest_count,
            special_requests=special_requests,
            status="confirmed",
            resolve_customer_fn=_resolve_guest_id,
            guest_snapshot=(full_name, email, phone),
            create_notification=True,
            lock_room_fn=avail_svc.lock_room_for_update,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            compatible_request_hashes=compatible_request_hashes,
            idempotency_meta=idempotency_meta,
        )
    else:
        created_booking, create_err = execute_locked_booking_creation(
            room_id=room_id,
            supplied_branch_id=branch_id,
            require_branch_match=True,
            booking_type=booking_type,
            booking_source="online",
            check_in_at=check_in_at,
            check_out_at=check_out_at,
            guest_count=guest_count,
            special_requests=special_requests,
            status="confirmed",
            resolve_customer_fn=_resolve_guest_id,
            guest_snapshot=(full_name, email, phone),
            create_notification=True,
            lock_room_fn=avail_svc.lock_room_for_update,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            compatible_request_hashes=compatible_request_hashes,
            idempotency_meta=idempotency_meta,
        )
    if create_err is not None:
        return create_err

    is_replay = bool(idempotency_meta.get("idempotent_replay", False))
    token_expires_override = idempotency_meta.get("token_expires_at")
    guest_token, expires_at = create_guest_booking_token(
        created_booking,
        expires_at_override=token_expires_override,
    )
    response_body = {
        "message": "Booking confirmed successfully.",
        "booking": _serialize_guest_booking(created_booking),
        "guest_token": guest_token,
        "guest_token_expires_at": expires_at.isoformat(),
    }
    if is_replay:
        response_body["idempotent_replay"] = True
        return jsonify(response_body), 200
    return jsonify(response_body), 201


@public_bp.route("/bookings/<string:booking_reference>", methods=["GET"])
def get_public_guest_booking(booking_reference: str):
    """Retrieve a single guest booking confirmation scoped strictly by X-Guest-Token."""
    ip_limit_err = _enforce_public_guest_read_rate_limit()
    if ip_limit_err is not None:
        return ip_limit_err

    sweep_expired_unpaid_bookings_safely()

    booking, claims, err = _load_authorized_guest_booking(booking_reference)
    if err is not None:
        return err

    ref_limit_err = _enforce_public_guest_read_rate_limit(
        booking_reference=claims["booking_reference"]
    )
    if ref_limit_err is not None:
        return ref_limit_err

    return jsonify({"booking": _serialize_guest_booking(booking)}), 200


@public_bp.route("/bookings/retrieve", methods=["POST"])
def retrieve_public_guest_booking():
    """Verify booking reference + guest email + phone together before issuing a scoped guest token."""
    ip_limit_err = _enforce_public_guest_read_rate_limit()
    if ip_limit_err is not None:
        return ip_limit_err

    payload, err = get_json_body()
    if err is not None:
        return err

    raw_ref = payload.get("booking_reference")
    if not isinstance(raw_ref, str) or not raw_ref.strip():
        return json_error("validation_error", "booking_reference is required.", 400)
    normalized_ref = raw_ref.strip().upper()
    if len(normalized_ref) > 40:
        return json_error("validation_error", "booking_reference is invalid.", 400)

    ref_limit_err = _enforce_public_guest_read_rate_limit(booking_reference=normalized_ref)
    if ref_limit_err is not None:
        return ref_limit_err

    email, email_err = validate_email(payload.get("email"))
    if email_err is not None:
        return json_error("validation_error", email_err, 400)

    canonical_phone, phone_err = parse_and_normalize_phone(
        payload.get("phone"),
        phone_country=payload.get("phone_country"),
        required=True,
    )
    if phone_err is not None or canonical_phone is None:
        return json_error(
            "validation_error",
            phone_err or "Please provide a valid phone number.",
            400,
        )

    booking = db.session.execute(
        db.select(Booking)
        .options(
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.branch),
            selectinload(Booking.customer),
            selectinload(Booking.payments),
        )
        .where(func.upper(Booking.booking_reference) == normalized_ref)
    ).scalar_one_or_none()

    not_found_msg = (
        "No reservation matched the provided booking reference, email address, and phone number."
    )
    if booking is None:
        return json_error("not_found", not_found_msg, 404)

    stored_emails = {
        val.strip().lower()
        for val in (
            booking.guest_email,
            booking.customer.email if booking.customer is not None else None,
        )
        if isinstance(val, str) and val.strip()
    }
    stored_phones: set[str] = set()
    for raw_p in (
        booking.guest_phone,
        booking.customer.phone_e164 if booking.customer is not None else None,
        booking.customer.phone if booking.customer is not None else None,
    ):
        if isinstance(raw_p, str) and raw_p.strip():
            norm_p, norm_err = parse_and_normalize_phone(raw_p, required=False)
            if norm_err is None and norm_p:
                stored_phones.add(norm_p)
            else:
                stored_phones.add(raw_p.strip())

    if email.lower() not in stored_emails or canonical_phone not in stored_phones:
        return json_error("not_found", not_found_msg, 404)

    guest_token, expires_at = create_guest_booking_token(booking)
    return (
        jsonify(
            {
                "booking": _serialize_guest_booking(booking),
                "guest_token": guest_token,
                "guest_token_expires_at": expires_at.isoformat(),
            }
        ),
        200,
    )


@public_bp.route("/bookings/<string:booking_reference>/cancel", methods=["PATCH"])
def cancel_public_guest_booking(booking_reference: str):
    """Cancel an unpaid pending/confirmed guest booking authorized by X-Guest-Token."""
    ip_limit_err = _enforce_public_guest_cancel_rate_limit()
    if ip_limit_err is not None:
        return ip_limit_err

    initial_booking, claims, err = _load_authorized_guest_booking(booking_reference)
    if err is not None:
        return err

    ref_limit_err = _enforce_public_guest_cancel_rate_limit(
        booking_reference=claims["booking_reference"]
    )
    if ref_limit_err is not None:
        return ref_limit_err

    reason = None
    if request.data and request.data.strip():
        payload, body_err = get_json_body()
        if body_err is not None:
            return body_err
        raw_reason = payload.get("cancellation_reason")
        if raw_reason is not None and not isinstance(raw_reason, str):
            return json_error("validation_error", "cancellation_reason must be a string.", 400)
        reason = raw_reason.strip() if isinstance(raw_reason, str) and raw_reason.strip() else None

    _, cancel_err = execute_locked_booking_cancellation(
        booking_id=initial_booking.id,
        room_id=initial_booking.room_id,
        cancellation_reason=reason,
        cancelled_by_user_id=initial_booking.user_id,
        cancellation_initiator="customer",
        cancellation_source="guest_self_service",
        authorize_fn=lambda b: (
            b.id == claims["booking_id"] and b.booking_reference == claims["booking_reference"]
        ),
        block_if_paid=True,
    )
    if cancel_err is not None:
        return cancel_err

    refreshed = db.session.execute(
        db.select(Booking)
        .options(
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.branch),
            selectinload(Booking.customer),
            selectinload(Booking.payments),
        )
        .where(Booking.id == initial_booking.id)
    ).scalar_one()

    return (
        jsonify(
            {
                "message": "Booking cancelled successfully.",
                "booking": _serialize_guest_booking(refreshed),
            }
        ),
        200,
    )


@public_bp.route("/bookings/<string:booking_reference>/feedback", methods=["GET"])
def get_public_guest_feedback(booking_reference: str):
    """Retrieve feedback status/record for a booking authorized by X-Guest-Token."""
    ip_limit_err = _enforce_public_guest_read_rate_limit()
    if ip_limit_err is not None:
        return ip_limit_err

    booking, claims, err = _load_authorized_guest_booking(booking_reference)
    if err is not None:
        return err

    ref_limit_err = _enforce_public_guest_read_rate_limit(
        booking_reference=claims["booking_reference"]
    )
    if ref_limit_err is not None:
        return ref_limit_err

    existing = db.session.execute(
        db.select(CustomerFeedback).where(CustomerFeedback.booking_id == booking.id)
    ).scalar_one_or_none()

    return (
        jsonify(
            {
                "eligible": booking.status == "checked_out",
                "booking_status": booking.status,
                "feedback": (
                    _serialize_public_feedback(
                        existing, booking_reference=claims["booking_reference"]
                    )
                    if existing is not None
                    else None
                ),
            }
        ),
        200,
    )


@public_bp.route("/bookings/<string:booking_reference>/feedback", methods=["POST"])
def submit_public_guest_feedback(booking_reference: str):
    """Submit single booking-linked guest feedback for a checked_out stay via X-Guest-Token."""
    ip_limit_err = _enforce_public_guest_feedback_rate_limit()
    if ip_limit_err is not None:
        return ip_limit_err

    booking, claims, err = _load_authorized_guest_booking(booking_reference)
    if err is not None:
        return err

    ref_limit_err = _enforce_public_guest_feedback_rate_limit(
        booking_reference=claims["booking_reference"]
    )
    if ref_limit_err is not None:
        return ref_limit_err

    if booking.status != "checked_out":
        return json_error(
            "feedback_not_allowed",
            "Feedback can only be submitted after your stay has been checked out.",
            409,
        )

    existing = db.session.execute(
        db.select(CustomerFeedback.id).where(CustomerFeedback.booking_id == booking.id)
    ).scalar_one_or_none()
    if existing is not None:
        return json_error(
            "duplicate_feedback",
            "Feedback has already been submitted for this booking.",
            409,
        )

    payload, body_err = get_json_body()
    if body_err is not None:
        return body_err

    rating, rating_err = parse_int(
        payload.get("rating"),
        "rating",
        required=True,
        minimum=MIN_FEEDBACK_RATING,
        maximum=MAX_FEEDBACK_RATING,
    )
    if rating_err is not None:
        return rating_err

    raw_comment = payload.get("comment")
    comment = None
    if raw_comment is not None:
        if not isinstance(raw_comment, str):
            return json_error("validation_error", "comment must be a string.", 400)
        cleaned_comment = raw_comment.strip()
        if len(cleaned_comment) > MAX_FEEDBACK_COMMENT_LENGTH:
            return json_error(
                "validation_error",
                f"comment must not exceed {MAX_FEEDBACK_COMMENT_LENGTH} characters.",
                400,
            )
        comment = cleaned_comment or None

    feedback = CustomerFeedback(
        booking_id=booking.id,
        branch_id=booking.branch_id,
        rating=rating,
        comment=comment,
    )
    try:
        db.session.add(feedback)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_feedback",
            "Feedback has already been submitted for this booking.",
            409,
        )
    except ValueError:
        db.session.rollback()
        return json_error("validation_error", "Provided feedback is invalid.", 400)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error saving guest feedback for booking_id=%s", booking.id)
        return json_error("database_error", "Unable to save feedback right now.", 503)

    return (
        jsonify(
            {
                "message": "Thank you for your feedback.",
                "feedback": _serialize_public_feedback(
                    feedback, booking_reference=claims["booking_reference"]
                ),
            }
        ),
        201,
    )


@public_bp.route("/bookings/<string:booking_reference>/payments/order", methods=["POST"])
def create_public_guest_payment_order(booking_reference: str):
    """Create or resume a 100%-INR Razorpay order for a confirmed unpaid guest booking."""
    booking, claims, err = _load_authorized_guest_booking(booking_reference)
    if err is not None:
        return err

    limit_err = _enforce_public_payment_rate_limit(booking_reference=claims["booking_reference"])
    if limit_err is not None:
        return limit_err

    payload = {}
    if request.data and request.data.strip():
        payload, body_err = get_json_body()
        if body_err is not None:
            return body_err
        if "guest_token" in payload or "token" in payload:
            return json_error(
                "validation_error",
                "Guest access token must not be passed in request payload; use the X-Guest-Token header.",
                400,
            )

    body, status_code, order_err = initiate_or_resume_guest_order(
        booking_id=booking.id,
        booking_reference=claims["booking_reference"],
        client_payload=payload,
    )
    if order_err is not None:
        return order_err
    return jsonify(body), status_code or 201


@public_bp.route("/bookings/<string:booking_reference>/payments/verify", methods=["POST"])
def verify_public_guest_payment(booking_reference: str):
    """Verify Razorpay Checkout signature and authoritatively confirm payment capture."""
    booking, claims, err = _load_authorized_guest_booking(booking_reference)
    if err is not None:
        return err

    limit_err = _enforce_public_payment_rate_limit(booking_reference=claims["booking_reference"])
    if limit_err is not None:
        return limit_err

    payload, body_err = get_json_body()
    if body_err is not None:
        return body_err
    if "guest_token" in payload or "token" in payload:
        return json_error(
            "validation_error",
            "Guest access token must not be passed in request payload; use the X-Guest-Token header.",
            400,
        )

    body, verify_err = verify_guest_payment(
        booking_id=booking.id,
        booking_reference=claims["booking_reference"],
        payload=payload,
    )
    if verify_err is not None:
        return verify_err
    return jsonify(body), 200


@public_bp.route("/bookings/<string:booking_reference>/payments/status", methods=["GET"])
def get_public_guest_payment_status(booking_reference: str):
    """Return authoritative booking payment status and attempt metadata for X-Guest-Token."""
    booking, claims, err = _load_authorized_guest_booking(booking_reference)
    if err is not None:
        return err

    reconcile_flag, rec_err = parse_optional_bool_query(
        request.args.get("reconcile"),
        "reconcile",
    )
    if rec_err is not None:
        return rec_err

    body, status_err = get_guest_payment_status(
        booking_id=booking.id,
        booking_reference=claims["booking_reference"],
        reconcile=bool(reconcile_flag),
    )
    if status_err is not None:
        return status_err
    return jsonify(body), 200
