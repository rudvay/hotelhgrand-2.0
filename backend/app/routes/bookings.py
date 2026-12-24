import uuid
from datetime import datetime, timezone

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
    CANCELLATION_INITIATORS,
    Booking,
    Payment,
    Room,
    User,
)
from app.models.base import utcnow
from app.routes.helpers import (
    INT32_MAX,
    build_user_phone_search_clauses,
    enforce_operations_read_rate_limit,
    escape_like_pattern,
    get_json_body,
    json_error,
    paginate_select,
    parse_bool,
    parse_date_range,
    parse_int,
    parse_pagination_params,
    resolve_authorized_branch,
)
from app.services.availability import (
    BLOCKING_BOOKING_STATUSES,
    SUPPORTED_CURRENCY,
    ZERO_MONEY,
    compute_booking_balance,
    is_room_available,
    lock_booking_payments_for_update,
    lock_room_and_booking,
    lock_room_for_update,
    parse_utc_datetime,
    resolve_room_booking_pricing,
    to_money_decimal,
    validate_booking_source,
    validate_booking_type,
    validate_room_and_category_bookable,
)

from app.services.booking_service import (
    EDITABLE_BOOKING_STATUSES as _SHARED_EDITABLE_BOOKING_STATUSES,
    MAX_SPECIAL_REQUESTS_LENGTH as _SHARED_MAX_SPECIAL_REQUESTS_LENGTH,
    compute_public_booking_request_hash,
    compute_public_category_booking_request_hash,
    execute_locked_booking_cancellation,
    execute_locked_booking_creation,
    execute_locked_category_booking_creation,
    resolve_booking_cancellation_audit,
    resolve_or_create_guest_customer,
    sweep_expired_unpaid_bookings_safely,
    validate_guest_contact,
    validate_idempotency_key_header,
    validate_special_requests as _validate_special_requests,
)
from app.services.notification_service import (
    notify_booking_checked_in,
    notify_booking_checked_out,
    notify_payment_succeeded,
)

bookings_bp = Blueprint("bookings", __name__, url_prefix="/api/bookings")

EDITABLE_BOOKING_STATUSES = _SHARED_EDITABLE_BOOKING_STATUSES
HISTORY_BOOKING_STATUSES = ("checked_out", "cancelled", "no_show")
MAX_SPECIAL_REQUESTS_LENGTH = _SHARED_MAX_SPECIAL_REQUESTS_LENGTH
PROHIBITED_BOOKING_UPDATE_FIELDS = (
    "booking_type",
    "check_in_at",
    "check_out_at",
    "duration_units",
    "duration_hours",
    "duration",
    "extend_hours",
    "extend_days",
)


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
    payments_list = list(booking.payments or [])
    booking_total, paid_amount, refunded_amount, outstanding_balance = compute_booking_balance(
        booking, payments_list
    )
    if paid_amount <= ZERO_MONEY and refunded_amount > ZERO_MONEY:
        payment_status = "refunded"
    elif booking_total <= ZERO_MONEY or paid_amount <= ZERO_MONEY:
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

    cancellation_audit = resolve_booking_cancellation_audit(booking)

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
        "cancellation_reason": cancellation_audit["cancellation_reason"],
        "cancelled_by": cancellation_audit["cancelled_by_user_id"],
        "cancelled_at": cancellation_audit["cancelled_at"],
        "cancelled_at_ist": cancellation_audit["cancelled_at_ist"],
        "cancellation_initiator": cancellation_audit["initiated_by"],
        "cancellation_source": cancellation_audit["cancellation_source"],
        "cancellation_audit": cancellation_audit,
        "cancelled_by_user": cancellation_audit["cancelled_by_user"],
        "created_at": _format_dt(booking.created_at),
        "updated_at": _format_dt(booking.updated_at),
        "guest": {
            "full_name": guest_name,
            "email": guest_email,
            "phone": guest_phone,
        },
    }
    if booking.branch is not None:
        data["branch"] = {
            "id": booking.branch.id,
            "name": booking.branch.name,
            "code": booking.branch.code,
            "city": booking.branch.city,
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
            "full_name": guest_name or booking.customer.full_name,
            "email": guest_email or booking.customer.email,
            "phone": guest_phone or booking.customer.phone,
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
            selectinload(Booking.branch),
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.customer),
            selectinload(Booking.cancelled_by_user),
            selectinload(Booking.payments),
        )
        .where(Booking.id == booking_id)
    ).scalar_one_or_none()
    if booking is None:
        return None, json_error("not_found", "Booking was not found.", 404)

    if not _can_access_booking(booking, user):
        return None, json_error("forbidden", "You do not have access to this booking.", 403)

    return booking, None


OFFLINE_BOOKING_PAYMENT_METHODS = ("cash", "upi", "card", "bank_transfer", "wallet")


@bookings_bp.route("", methods=["POST"])
@authenticated_required
def create_booking():
    """Create a pending or staff-confirmed hourly/full-day booking with optional offline payment."""
    current_user = get_current_user()
    idempotency_key = None
    if "Idempotency-Key" in request.headers:
        idempotency_key, idem_err = validate_idempotency_key_header(
            request.headers.get("Idempotency-Key")
        )
        if idem_err is not None:
            return idem_err

    payload, err = get_json_body()
    if err is not None:
        return err

    inline_guest_contact: tuple[str, str, str] | None = None
    target_customer_id: int | None = None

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
        if payload.get("user_id") is not None:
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
        elif isinstance(payload.get("guest"), dict):
            parsed_guest, g_err = validate_guest_contact(payload["guest"])
            if g_err is not None:
                return g_err
            inline_guest_contact = parsed_guest
        else:
            return json_error(
                "validation_error",
                "user_id is required when creating a booking.",
                400,
            )
    else:
        return json_error("forbidden", "You do not have permission to create bookings.", 403)

    room_id: int | None = None
    category_id: int | None = None
    is_ac_filter: bool | None = None

    if payload.get("room_id") is not None:
        room_id, room_err = parse_int(payload.get("room_id"), "room_id", required=True, minimum=1)
        if room_err is not None:
            return room_err
    elif current_user.role in ("owner", "branch_manager") and payload.get("category_id") is not None:
        category_id, cat_err = parse_int(
            payload.get("category_id"),
            "category_id",
            required=True,
            minimum=1,
        )
        if cat_err is not None:
            return cat_err
        if "is_ac" in payload and payload.get("is_ac") is not None:
            is_ac_filter, ac_err = parse_bool(payload.get("is_ac"), "is_ac", allow_null=False)
            if ac_err is not None:
                return ac_err
    else:
        return json_error("validation_error", "room_id is required.", 400)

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
    elif category_id is not None:
        if current_user.role == "branch_manager":
            supplied_branch_id = current_user.branch_id
        else:
            return json_error(
                "validation_error",
                "branch_id is required when booking by category_id.",
                400,
            )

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

    confirm_immediately = False
    if "confirm" in payload and payload.get("confirm") is not None:
        if current_user.role not in ("owner", "branch_manager"):
            return json_error(
                "forbidden",
                "Only authorized staff can confirm bookings on creation.",
                403,
            )
        confirm_immediately, conf_err = parse_bool(payload.get("confirm"), "confirm", allow_null=False)
        if conf_err is not None:
            return conf_err

    initial_payment_spec: dict | None = None
    if "initial_payment" in payload and payload.get("initial_payment") is not None:
        if current_user.role not in ("owner", "branch_manager"):
            return json_error(
                "forbidden",
                "Only authorized staff can record initial offline payments.",
                403,
            )
        if booking_source not in ("offline", "walk_in"):
            return json_error(
                "validation_error",
                "initial_payment is only allowed for offline or walk_in bookings.",
                400,
            )
        raw_ip = payload.get("initial_payment")
        if not isinstance(raw_ip, dict):
            return json_error("validation_error", "initial_payment must be a JSON object.", 400)
        raw_amt = raw_ip.get("amount_paid", 0)
        try:
            parsed_amt = to_money_decimal(raw_amt)
        except Exception:
            return json_error("validation_error", "amount_paid must be a valid non-negative amount.", 400)
        if parsed_amt < ZERO_MONEY:
            return json_error("validation_error", "amount_paid cannot be negative.", 400)
        if parsed_amt > ZERO_MONEY:
            raw_method = raw_ip.get("payment_method")
            cleaned_method = (
                raw_method.strip().lower() if isinstance(raw_method, str) else ""
            )
            if cleaned_method not in OFFLINE_BOOKING_PAYMENT_METHODS:
                return json_error(
                    "validation_error",
                    f"payment_method must be one of: {', '.join(OFFLINE_PAYMENT_METHODS)}.",
                    400,
                )
            tx_ref = None
            if raw_ip.get("transaction_reference") is not None:
                if not isinstance(raw_ip.get("transaction_reference"), str):
                    return json_error("validation_error", "transaction_reference must be a string.", 400)
                tx_ref = raw_ip["transaction_reference"].strip() or None
                if tx_ref and len(tx_ref) > 100:
                    return json_error("validation_error", "transaction_reference max 100 characters.", 400)
            notes = None
            if raw_ip.get("notes") is not None:
                if not isinstance(raw_ip.get("notes"), str):
                    return json_error("validation_error", "initial_payment notes must be a string.", 400)
                notes = raw_ip["notes"].strip()[:500] or None
            initial_payment_spec = {
                "amount": parsed_amt,
                "payment_method": cleaned_method,
                "transaction_reference": tx_ref,
                "notes": notes,
            }
            confirm_immediately = True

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

    special_requests, sr_err = _validate_special_requests(payload.get("special_requests"))
    if sr_err is not None:
        return sr_err

    target_status = "confirmed" if confirm_immediately else "pending"

    def _resolve_customer():
        if target_customer_id is not None:
            return target_customer_id, None
        guest_u, resolve_err = resolve_or_create_guest_customer(
            inline_guest_contact[0],
            inline_guest_contact[1],
            inline_guest_contact[2],
            branch_id=supplied_branch_id,
            room_id=room_id,
        )
        if resolve_err is not None:
            return None, resolve_err
        return guest_u.id, None

    created_payment_holder: dict[str, Payment | None] = {"payment": None}

    def _attach_initial_payment(booking: Booking, room: Room):
        if initial_payment_spec is None:
            return None
        amt = initial_payment_spec["amount"]
        total_dec = to_money_decimal(booking.total_amount)
        if amt > total_dec:
            return json_error(
                "overpayment",
                f"Initial payment {amt} exceeds booking total amount {total_dec}.",
                409,
            )
        tx_ref = initial_payment_spec["transaction_reference"]
        if tx_ref is not None:
            existing_tx = db.session.execute(
                db.select(Payment.id).where(Payment.transaction_reference == tx_ref)
            ).scalar_one_or_none()
            if existing_tx is not None:
                return json_error(
                    "duplicate_transaction_reference",
                    "A payment with this transaction_reference already exists.",
                    409,
                )
        pay = Payment(
            booking_id=booking.id,
            branch_id=booking.branch_id,
            user_id=booking.user_id,
            amount=amt,
            currency=SUPPORTED_CURRENCY,
            payment_method=initial_payment_spec["payment_method"],
            status="completed",
            transaction_reference=tx_ref,
            paid_at=utcnow(),
            notes=initial_payment_spec["notes"],
            refunded_amount=ZERO_MONEY,
        )
        db.session.add(pay)
        db.session.flush()
        notify_payment_succeeded(booking, pay)
        created_payment_holder["payment"] = pay
        return None

    request_hash = None
    idempotency_meta: dict = {}
    if idempotency_key is not None:
        hash_contact = (
            inline_guest_contact
            if inline_guest_contact is not None
            else ("staff-booking", f"user-{target_customer_id}@internal.local", f"+91{target_customer_id:010d}")
        )
        if category_id is not None:
            request_hash = compute_public_category_booking_request_hash(
                branch_id=supplied_branch_id,
                category_id=category_id,
                is_ac=is_ac_filter,
                booking_type=booking_type,
                booking_source=booking_source,
                check_in_at=check_in_at,
                check_out_at=check_out_at,
                guest_count=guest_count,
                special_requests=special_requests,
                full_name=hash_contact[0],
                email=hash_contact[1],
                phone=hash_contact[2],
            )
        else:
            request_hash = compute_public_booking_request_hash(
                room_id=room_id,
                branch_id=supplied_branch_id,
                booking_type=booking_type,
                booking_source=booking_source,
                check_in_at=check_in_at,
                check_out_at=check_out_at,
                guest_count=guest_count,
                special_requests=special_requests,
                full_name=hash_contact[0],
                email=hash_contact[1],
                phone=hash_contact[2],
            )

    if category_id is not None:
        created_booking, create_err = execute_locked_category_booking_creation(
            branch_id=supplied_branch_id,
            category_id=category_id,
            is_ac=is_ac_filter,
            booking_type=booking_type,
            booking_source=booking_source,
            check_in_at=check_in_at,
            check_out_at=check_out_at,
            guest_count=guest_count,
            special_requests=special_requests,
            status=target_status,
            resolve_customer_fn=_resolve_customer,
            guest_snapshot=inline_guest_contact,
            create_notification=True,
            lock_room_fn=lock_room_for_update,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            idempotency_meta=idempotency_meta,
            post_flush_fn=_attach_initial_payment if initial_payment_spec else None,
        )
    else:
        created_booking, create_err = execute_locked_booking_creation(
            room_id=room_id,
            supplied_branch_id=supplied_branch_id,
            require_branch_match=False,
            booking_type=booking_type,
            booking_source=booking_source,
            check_in_at=check_in_at,
            check_out_at=check_out_at,
            guest_count=guest_count,
            special_requests=special_requests,
            status=target_status,
            resolve_customer_fn=_resolve_customer,
            guest_snapshot=inline_guest_contact,
            create_notification=True,
            caller_branch_manager_branch_id=(
                current_user.branch_id if current_user.role == "branch_manager" else None
            ),
            lock_room_fn=lock_room_for_update,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            idempotency_meta=idempotency_meta,
            post_flush_fn=_attach_initial_payment if initial_payment_spec else None,
        )
    if create_err is not None:
        return create_err

    is_replay = bool(idempotency_meta.get("idempotent_replay", False))
    created_payment = created_payment_holder.get("payment")
    if created_payment is None and created_booking.payments:
        completed_payments = [p for p in created_booking.payments if p.status == "completed"]
        if completed_payments:
            created_payment = completed_payments[-1]

    response_payload = {
        "message": "Booking created successfully.",
        "booking": serialize_booking(created_booking),
        "idempotent_replay": is_replay,
    }
    if created_payment is not None:
        from app.routes.payments import serialize_payment

        response_payload["payment"] = serialize_payment(created_payment)

    return (
        jsonify(response_payload),
        200 if is_replay else 201,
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
            selectinload(Booking.branch),
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.customer),
            selectinload(Booking.cancelled_by_user),
            selectinload(Booking.payments),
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

    raw_initiator = request.args.get("cancellation_initiator")
    if raw_initiator is not None and raw_initiator.strip() != "":
        cleaned_initiator = raw_initiator.strip().lower()
        if cleaned_initiator not in CANCELLATION_INITIATORS:
            return (
                None,
                None,
                json_error(
                    "validation_error",
                    f"cancellation_initiator must be one of: {', '.join(CANCELLATION_INITIATORS)}.",
                    400,
                ),
            )
        stmt = stmt.where(Booking.cancellation_initiator == cleaned_initiator)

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
            *build_user_phone_search_clauses(User, search_term, pattern),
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

    stmt, cancelled_range_err = _apply_date_range_filter(
        stmt,
        Booking.cancelled_at,
        request.args.get("cancelled_from"),
        request.args.get("cancelled_to"),
        "cancelled_from",
        "cancelled_to",
    )
    if cancelled_range_err is not None:
        return None, None, cancelled_range_err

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
    if current_user.role in ("owner", "branch_manager"):
        sweep_expired_unpaid_bookings_safely()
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
    limit_err = enforce_operations_read_rate_limit("booking_history", user_id=current_user.id)
    if limit_err is not None:
        return limit_err
    if current_user.role in ("owner", "branch_manager"):
        sweep_expired_unpaid_bookings_safely()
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
    if current_user.role in ("owner", "branch_manager"):
        sweep_expired_unpaid_bookings_safely()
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

    target_room_id = initial_booking.room_id
    try:
        db.session.rollback()
        room, booking = lock_room_and_booking(booking_id, target_room_id)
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

        prohibited_fields = [f for f in PROHIBITED_BOOKING_UPDATE_FIELDS if f in payload]
        if prohibited_fields:
            db.session.rollback()
            return json_error(
                "operation_not_supported",
                "Changing booking stay option, check-in/check-out times, or stay duration is not supported. Staff must handle stay modifications offline at the branch.",
                400,
            )

        current_check_in = booking.check_in_at
        if current_check_in.tzinfo is None:
            current_check_in = current_check_in.replace(tzinfo=timezone.utc)
        current_check_out = booking.check_out_at
        if current_check_out.tzinfo is None:
            current_check_out = current_check_out.replace(tzinfo=timezone.utc)

        if room is None or room.category is None:
            db.session.rollback()
            return json_error("room_not_found", "Associated room or category was not found.", 404)

        guest_count_changed = False
        target_guest_count = booking.guest_count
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
            target_guest_count = guest_count
            guest_count_changed = target_guest_count != booking.guest_count

        if "special_requests" in payload:
            special_requests, sr_err = _validate_special_requests(payload.get("special_requests"))
            if sr_err is not None:
                db.session.rollback()
                return sr_err
            booking.special_requests = special_requests

        if guest_count_changed:
            pricing_result, pricing_err = resolve_room_booking_pricing(
                booking.booking_type,
                current_check_in,
                current_check_out,
                room,
                guest_count=target_guest_count,
            )
            if pricing_err is not None:
                db.session.rollback()
                return pricing_err

            existing_payments = lock_booking_payments_for_update(booking.id)
            _, collected_amount, _, _ = compute_booking_balance(booking, existing_payments)
            if pricing_result.total_amount < collected_amount:
                db.session.rollback()
                return json_error(
                    "total_below_paid_amount",
                    (
                        f"Revised booking total ({pricing_result.total_amount:.2f}) cannot be less than "
                        f"net collected payments ({collected_amount:.2f})."
                    ),
                    409,
                )

            booking.guest_count = target_guest_count
            booking.duration_units = pricing_result.duration_units
            booking.unit_rate = pricing_result.unit_rate
            booking.total_amount = pricing_result.total_amount
            booking.pricing_rule_id = pricing_result.pricing_rule_id
            booking.pricing_mode = pricing_result.pricing_mode
            booking.base_package_price = pricing_result.base_package_price
            booking.extra_person_count = pricing_result.extra_person_count
            booking.extra_person_fee_total = pricing_result.extra_person_fee_total
            booking.pricing_snapshot = pricing_result.pricing_snapshot
        elif "guest_count" in payload:
            effective_max_occ = room.effective_max_occupancy
            if effective_max_occ is not None and target_guest_count > effective_max_occ:
                db.session.rollback()
                return json_error(
                    "validation_error",
                    f"guest_count cannot exceed room max_occupancy ({effective_max_occ}).",
                    400,
                )

        db.session.commit()
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error updating booking %s", booking_id)
        return json_error("validation_error", "Provided booking details are invalid.", 400)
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

    target_room_id = initial_booking.room_id
    try:
        db.session.rollback()
        room, booking = lock_room_and_booking(booking_id, target_room_id)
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
            lock_rows=False,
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

    target_room_id = initial_booking.room_id
    try:
        db.session.rollback()
        room, booking = lock_room_and_booking(booking_id, target_room_id)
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
        notify_booking_checked_in(booking, room)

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

    target_room_id = initial_booking.room_id
    try:
        db.session.rollback()
        room, booking = lock_room_and_booking(booking_id, target_room_id)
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
        notify_booking_checked_out(booking, room)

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


@bookings_bp.route("/<int:booking_id>/extend", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def extend_booking(booking_id: int):
    """Disabled endpoint: booking stay extensions must be handled offline by branch staff."""
    current_user = get_current_user()
    _, err = _load_authorized_booking(booking_id, current_user)
    if err is not None:
        return err

    db.session.rollback()
    return json_error(
        "operation_not_supported",
        "Booking stay extensions are disabled. Staff must handle stay extensions offline at the branch.",
        400,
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

    actor_initiator = (
        "owner"
        if current_user.role == "owner"
        else "manager"
        if current_user.role == "branch_manager"
        else "customer"
    )
    actor_source = (
        "owner_dashboard"
        if current_user.role == "owner"
        else "manager_dashboard"
        if current_user.role == "branch_manager"
        else "customer_portal"
    )

    booking, cancel_err = execute_locked_booking_cancellation(
        booking_id=booking_id,
        room_id=initial_booking.room_id,
        cancellation_reason=reason,
        cancelled_by_user_id=current_user.id,
        cancellation_initiator=actor_initiator,
        cancellation_source=actor_source,
        authorize_fn=lambda b: _can_access_booking(b, current_user),
        block_if_paid=False,
    )
    if cancel_err is not None:
        return cancel_err

    refreshed_booking, _ = _load_authorized_booking(booking.id, current_user)
    return (
        jsonify(
            {
                "message": "Booking cancelled successfully.",
                "booking": serialize_booking(refreshed_booking or booking),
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

    target_room_id = initial_booking.room_id
    try:
        db.session.rollback()
        _, booking = lock_room_and_booking(booking_id, target_room_id)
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
