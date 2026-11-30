import re
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.auth.decorators import (
    authenticated_required,
    authorize_branch_access,
    get_current_user,
    roles_required,
)
from app.extensions import db
from app.models import (
    PAYMENT_METHODS,
    PAYMENT_STATUSES,
    Booking,
    Payment,
    User,
)
from app.models.base import utcnow
from app.routes.helpers import (
    get_json_body,
    json_error,
    parse_int,
    parse_positive_decimal,
    resolve_authorized_branch,
)

payments_bp = Blueprint("payments", __name__, url_prefix="/api")

ZERO_MONEY = Decimal("0.00")
CENT = Decimal("0.01")
SUPPORTED_CURRENCY = "INR"
SUCCESSFUL_PAYMENT_STATUSES = ("completed", "partially_refunded", "refunded")
REFUNDABLE_PAYMENT_STATUSES = ("completed", "partially_refunded")
TERMINAL_PAYMENT_STATUSES = ("failed", "refunded")
DISALLOWED_BOOKING_PAYMENT_STATUSES = ("cancelled", "no_show")

ALLOWED_PAYMENT_TRANSITIONS = {
    "pending": ("completed", "failed"),
    "completed": ("partially_refunded", "refunded"),
    "partially_refunded": ("partially_refunded", "refunded"),
    "failed": (),
    "refunded": (),
}


def _to_decimal(value) -> Decimal:
    """Convert a numeric column or scalar to a 2-decimal-place Decimal."""
    if value is None:
        return ZERO_MONEY
    if isinstance(value, Decimal):
        return value.quantize(CENT)
    return Decimal(str(value)).quantize(CENT)


def _format_dt(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def serialize_payment(payment: Payment) -> dict:
    """Serialize a Payment model into a JSON-safe dictionary."""
    amount = _to_decimal(payment.amount)
    refunded_amount = _to_decimal(payment.refunded_amount)
    net_paid = (
        (amount - refunded_amount).quantize(CENT)
        if payment.status in SUCCESSFUL_PAYMENT_STATUSES
        else ZERO_MONEY
    )
    refundable = (
        (amount - refunded_amount).quantize(CENT)
        if payment.status in REFUNDABLE_PAYMENT_STATUSES
        else ZERO_MONEY
    )
    return {
        "id": payment.id,
        "booking_id": payment.booking_id,
        "branch_id": payment.branch_id,
        "user_id": payment.user_id,
        "amount": float(amount),
        "currency": payment.currency,
        "payment_method": payment.payment_method,
        "status": payment.status,
        "transaction_reference": payment.transaction_reference,
        "paid_at": _format_dt(payment.paid_at),
        "notes": payment.notes,
        "refunded_amount": float(refunded_amount),
        "net_paid_amount": float(net_paid),
        "refundable_amount": float(refundable),
        "refunded_at": _format_dt(payment.refunded_at),
        "refund_reason": payment.refund_reason,
        "created_at": _format_dt(payment.created_at),
        "updated_at": _format_dt(payment.updated_at),
    }


def _can_access_booking(booking: Booking, user: User) -> bool:
    if user.role == "owner":
        return True
    if user.role == "branch_manager":
        return user.branch_id is not None and booking.branch_id == user.branch_id
    if user.role == "customer":
        return booking.user_id == user.id
    return False


def _can_access_payment(payment: Payment, user: User) -> bool:
    if user.role == "owner":
        return True
    if user.role == "branch_manager":
        return user.branch_id is not None and payment.branch_id == user.branch_id
    if user.role == "customer":
        return payment.user_id == user.id
    return False


def _lock_booking_for_update(booking_id: int) -> Booking | None:
    """Lock a Booking row with FOR UPDATE using a current read."""
    return db.session.execute(
        db.select(Booking)
        .where(Booking.id == booking_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()


def _lock_booking_payments_for_update(booking_id: int) -> list[Payment]:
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


def _compute_booking_balance(
    booking: Booking, payments: list[Payment]
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    """Return (booking_total, paid_amount, refunded_amount, outstanding_balance) in Decimal.

    Only completed, partially_refunded, and refunded payments count as successful.
    Net paid amount per successful payment is (amount - refunded_amount).
    Pending and failed payments do not reduce the outstanding balance.
    """
    booking_total = _to_decimal(booking.total_amount)
    paid_amount = ZERO_MONEY
    refunded_amount = ZERO_MONEY

    for payment in payments:
        if payment.status in SUCCESSFUL_PAYMENT_STATUSES:
            p_amount = _to_decimal(payment.amount)
            p_refunded = _to_decimal(payment.refunded_amount)
            paid_amount = (paid_amount + (p_amount - p_refunded)).quantize(CENT)
            refunded_amount = (refunded_amount + p_refunded).quantize(CENT)

    outstanding_balance = (booking_total - paid_amount).quantize(CENT)
    if outstanding_balance < ZERO_MONEY:
        outstanding_balance = ZERO_MONEY
    return booking_total, paid_amount, refunded_amount, outstanding_balance


def _validate_currency(raw_currency) -> tuple[str | None, tuple | None]:
    if raw_currency is None:
        return SUPPORTED_CURRENCY, None
    if not isinstance(raw_currency, str) or not raw_currency.strip():
        return None, json_error("validation_error", "Only INR currency is supported.", 400)
    normalized = raw_currency.strip().upper()
    if normalized != SUPPORTED_CURRENCY:
        return None, json_error("validation_error", "Only INR currency is supported.", 400)
    return normalized, None


def _validate_payment_method(raw_method) -> tuple[str | None, tuple | None]:
    if not isinstance(raw_method, str) or raw_method.strip() not in PAYMENT_METHODS:
        return None, json_error(
            "validation_error",
            f"payment_method must be one of: {', '.join(PAYMENT_METHODS)}.",
            400,
        )
    return raw_method.strip(), None


def _validate_payment_status(raw_status, allowed=PAYMENT_STATUSES) -> tuple[str | None, tuple | None]:
    if not isinstance(raw_status, str) or raw_status.strip() not in allowed:
        return None, json_error(
            "validation_error",
            f"status must be one of: {', '.join(allowed)}.",
            400,
        )
    return raw_status.strip(), None


def _validate_transaction_reference(raw_ref) -> tuple[str | None, tuple | None]:
    if raw_ref is None:
        return None, None
    if not isinstance(raw_ref, str):
        return None, json_error(
            "validation_error",
            "transaction_reference must be a string.",
            400,
        )
    cleaned = raw_ref.strip()
    if not cleaned:
        return None, None
    if len(cleaned) > 100:
        return None, json_error(
            "validation_error",
            "transaction_reference must not exceed 100 characters.",
            400,
        )
    return cleaned, None


def _validate_optional_notes(raw_notes) -> tuple[str | None, tuple | None]:
    if raw_notes is None:
        return None, None
    if not isinstance(raw_notes, str):
        return None, json_error("validation_error", "notes must be a string.", 400)
    cleaned = raw_notes.strip()
    return (cleaned if cleaned else None), None


def _transaction_reference_exists(ref: str, *, exclude_payment_id: int | None = None) -> bool:
    stmt = db.select(Payment.id).where(Payment.transaction_reference == ref)
    if exclude_payment_id is not None:
        stmt = stmt.where(Payment.id != exclude_payment_id)
    return db.session.execute(stmt.limit(1)).scalar_one_or_none() is not None


_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DATETIME_PREFIX_RE = re.compile(r"^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}")


def _database_error_response(operation: str):
    """Roll back the current session and return a safe 503 error response."""
    db.session.rollback()
    current_app.logger.exception("Database error during %s", operation)
    return json_error(
        "database_error",
        "A database error occurred while processing the payment request.",
        503,
    )


def _parse_date_bound(
    raw_value: str | None,
    field_name: str,
    *,
    is_end: bool,
) -> tuple[datetime | None, bool, tuple | None]:
    """Parse YYYY-MM-DD or timezone-aware ISO-8601 datetime into UTC boundary.

    Returns (utc_datetime, is_exclusive_upper, error_response).
    """
    if raw_value is None or raw_value == "":
        return None, False, None

    text_val = raw_value.strip()
    if _DATE_ONLY_RE.fullmatch(text_val):
        try:
            parsed_date = date.fromisoformat(text_val)
        except ValueError:
            return None, False, json_error(
                "validation_error",
                f"{field_name} must be a valid YYYY-MM-DD date or ISO-8601 datetime.",
                400,
            )
        base_dt = datetime(
            parsed_date.year,
            parsed_date.month,
            parsed_date.day,
            0,
            0,
            0,
            tzinfo=timezone.utc,
        )
        if is_end:
            return base_dt + timedelta(days=1), True, None
        return base_dt, False, None

    if not _DATETIME_PREFIX_RE.match(text_val):
        return None, False, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date or ISO-8601 datetime.",
            400,
        )

    try:
        parsed_dt = datetime.fromisoformat(text_val)
    except ValueError:
        return None, False, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date or ISO-8601 datetime.",
            400,
        )

    if parsed_dt.tzinfo is None or parsed_dt.utcoffset() is None:
        return None, False, json_error(
            "validation_error",
            f"{field_name} datetime must include a timezone offset (e.g. 'Z' or '+05:30').",
            400,
        )

    return parsed_dt.astimezone(timezone.utc), False, None


@payments_bp.route("/payments", methods=["POST"])
@authenticated_required
def create_payment():
    """Create a pending payment attempt or (for staff) a completed desk payment.

    Ownership (user_id and branch_id) is always derived from the locked Booking row,
    never from client-supplied ownership fields.
    """
    current_user = get_current_user()
    if current_user.role not in ("owner", "branch_manager", "customer"):
        return json_error("forbidden", "You do not have permission to create payments.", 403)

    payload, err = get_json_body()
    if err is not None:
        return err

    booking_id, b_err = parse_int(payload.get("booking_id"), "booking_id", required=True, minimum=1)
    if b_err is not None:
        return b_err

    amount, amt_err = parse_positive_decimal(payload.get("amount"), "amount")
    if amt_err is not None:
        return amt_err

    payment_method, method_err = _validate_payment_method(payload.get("payment_method"))
    if method_err is not None:
        return method_err

    currency, curr_err = _validate_currency(payload.get("currency"))
    if curr_err is not None:
        return curr_err

    raw_status = payload.get("status")
    if raw_status is None:
        target_status = "pending"
    else:
        target_status, status_err = _validate_payment_status(raw_status)
        if status_err is not None:
            return status_err

    if current_user.role == "customer" and target_status != "pending":
        return json_error(
            "forbidden",
            "Customers may only create pending payment attempts.",
            403,
        )

    if current_user.role in ("owner", "branch_manager") and target_status not in (
        "pending",
        "completed",
    ):
        return json_error(
            "validation_error",
            "Payments can only be created with status 'pending' or 'completed'.",
            400,
        )

    tx_ref, ref_err = _validate_transaction_reference(payload.get("transaction_reference"))
    if ref_err is not None:
        return ref_err

    notes, notes_err = _validate_optional_notes(payload.get("notes"))
    if notes_err is not None:
        return notes_err

    try:
        # Lock order: Booking -> Payment
        booking = _lock_booking_for_update(booking_id)
        if booking is None:
            db.session.rollback()
            return json_error("not_found", "Booking was not found.", 404)

        if not _can_access_booking(booking, current_user):
            db.session.rollback()
            return json_error("forbidden", "You do not have access to this booking.", 403)

        if booking.status in DISALLOWED_BOOKING_PAYMENT_STATUSES:
            db.session.rollback()
            return json_error(
                "invalid_booking_status",
                f"Cannot record payment for a {booking.status} booking.",
                409,
            )

        existing_payments = _lock_booking_payments_for_update(booking.id)
        _, _, _, outstanding_balance = _compute_booking_balance(booking, existing_payments)

        if amount > outstanding_balance:
            db.session.rollback()
            return json_error(
                "overpayment",
                f"Payment amount {amount} exceeds outstanding booking balance {outstanding_balance}.",
                409,
            )

        if tx_ref is not None and _transaction_reference_exists(tx_ref):
            db.session.rollback()
            return json_error(
                "duplicate_transaction_reference",
                "A payment with this transaction_reference already exists.",
                409,
            )

        payment = Payment(
            booking_id=booking.id,
            branch_id=booking.branch_id,
            user_id=booking.user_id,
            amount=amount,
            currency=currency,
            payment_method=payment_method,
            status=target_status,
            transaction_reference=tx_ref,
            paid_at=utcnow() if target_status == "completed" else None,
            notes=notes,
            refunded_amount=ZERO_MONEY,
        )

        db.session.add(payment)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_transaction_reference",
            "Could not create payment due to a duplicate transaction reference or integrity constraint.",
            409,
        )
    except SQLAlchemyError:
        return _database_error_response("create_payment")

    return (
        jsonify(
            {
                "message": "Payment created successfully.",
                "payment": serialize_payment(payment),
            }
        ),
        201,
    )


@payments_bp.route("/payments", methods=["GET"])
@authenticated_required
def list_payments():
    """List payments scoped by caller role and optional filters."""
    current_user = get_current_user()
    stmt = db.select(Payment).order_by(Payment.created_at.desc(), Payment.id.desc())

    raw_branch_id = request.args.get("branch_id")
    if current_user.role == "owner":
        branch, b_err = resolve_authorized_branch(
            raw_branch_id,
            current_user,
            required_for_owner=False,
            allow_inactive_for_owner=True,
        )
        if b_err is not None:
            return b_err
        if branch is not None:
            stmt = stmt.where(Payment.branch_id == branch.id)
    elif current_user.role == "branch_manager":
        branch, b_err = resolve_authorized_branch(
            raw_branch_id,
            current_user,
            required_for_owner=False,
            allow_inactive_for_owner=True,
        )
        if b_err is not None:
            return b_err
        stmt = stmt.where(Payment.branch_id == branch.id)
    elif current_user.role == "customer":
        stmt = stmt.where(Payment.user_id == current_user.id)
        if raw_branch_id is not None and raw_branch_id != "":
            branch_id, b_err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
            if b_err is not None:
                return b_err
            stmt = stmt.where(Payment.branch_id == branch_id)
    else:
        return json_error("forbidden", "You do not have permission to view payments.", 403)

    booking_id, bk_err = parse_int(
        request.args.get("booking_id"),
        "booking_id",
        required=False,
        minimum=1,
    )
    if bk_err is not None:
        return bk_err
    if booking_id is not None:
        stmt = stmt.where(Payment.booking_id == booking_id)

    raw_user_id = request.args.get("user_id")
    if raw_user_id is not None and raw_user_id != "":
        filter_user_id, uid_err = parse_int(raw_user_id, "user_id", required=True, minimum=1)
        if uid_err is not None:
            return uid_err
        if current_user.role == "customer" and filter_user_id != current_user.id:
            return json_error(
                "forbidden",
                "Customers can only view their own payments.",
                403,
            )
        stmt = stmt.where(Payment.user_id == filter_user_id)

    raw_status = request.args.get("status")
    if raw_status is not None and raw_status != "":
        status_filter, status_err = _validate_payment_status(raw_status)
        if status_err is not None:
            return status_err
        stmt = stmt.where(Payment.status == status_filter)

    raw_method = request.args.get("payment_method")
    if raw_method is not None and raw_method != "":
        method_filter, method_err = _validate_payment_method(raw_method)
        if method_err is not None:
            return method_err
        stmt = stmt.where(Payment.payment_method == method_filter)

    payments = db.session.execute(stmt).scalars().all()
    return jsonify({"payments": [serialize_payment(p) for p in payments]}), 200


@payments_bp.route("/payments/summary", methods=["GET"])
@roles_required("owner", "branch_manager")
def payment_summary():
    """Return payment analytics summary for owner (optional branch/date filters) or branch_manager.

    Monetary definitions (covering successful payment statuses: completed, partially_refunded, refunded):
    - gross_collected_amount: Sum of original payment ``amount`` across successful payments
      before any refunds.
    - total_refunded_amount: Sum of cumulative ``refunded_amount`` across successful payments.
    - net_collected_amount: ``gross_collected_amount - total_refunded_amount`` (i.e., sum of
      ``amount - refunded_amount`` across successful payments), representing retained revenue.
    Pending and failed payments are excluded from monetary collection totals, while included
    in ``counts_by_status`` and ``counts_by_method``.
    """
    current_user = get_current_user()
    raw_branch_id = request.args.get("branch_id")

    branch, b_err = resolve_authorized_branch(
        raw_branch_id,
        current_user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if b_err is not None:
        return b_err

    raw_start = request.args.get("start_date")
    raw_end = request.args.get("end_date")
    start_dt, _, start_err = _parse_date_bound(raw_start, "start_date", is_end=False)
    if start_err is not None:
        return start_err

    end_dt, end_exclusive, end_err = _parse_date_bound(raw_end, "end_date", is_end=True)
    if end_err is not None:
        return end_err

    if start_dt is not None and end_dt is not None:
        if (end_exclusive and start_dt >= end_dt) or (not end_exclusive and start_dt > end_dt):
            return json_error(
                "validation_error",
                "start_date must not be after end_date.",
                400,
            )

    stmt = db.select(Payment)
    scoped_branch_id = None
    if current_user.role == "branch_manager":
        scoped_branch_id = current_user.branch_id
        stmt = stmt.where(Payment.branch_id == scoped_branch_id)
    elif branch is not None:
        scoped_branch_id = branch.id
        stmt = stmt.where(Payment.branch_id == scoped_branch_id)

    if start_dt is not None:
        stmt = stmt.where(Payment.created_at >= start_dt)
    if end_dt is not None:
        if end_exclusive:
            stmt = stmt.where(Payment.created_at < end_dt)
        else:
            stmt = stmt.where(Payment.created_at <= end_dt)

    payments = db.session.execute(stmt).scalars().all()

    gross_collected = ZERO_MONEY
    total_refunded = ZERO_MONEY
    counts_by_status = {status: 0 for status in PAYMENT_STATUSES}
    counts_by_method = {method: 0 for method in PAYMENT_METHODS}

    for payment in payments:
        if payment.status in counts_by_status:
            counts_by_status[payment.status] += 1
        if payment.payment_method in counts_by_method:
            counts_by_method[payment.payment_method] += 1
        if payment.status in SUCCESSFUL_PAYMENT_STATUSES:
            gross_collected = (gross_collected + _to_decimal(payment.amount)).quantize(CENT)
            total_refunded = (total_refunded + _to_decimal(payment.refunded_amount)).quantize(CENT)

    net_collected = (gross_collected - total_refunded).quantize(CENT)

    return (
        jsonify(
            {
                "currency": SUPPORTED_CURRENCY,
                "branch_id": scoped_branch_id,
                "filters": {
                    "start_date": raw_start.strip() if isinstance(raw_start, str) and raw_start.strip() else None,
                    "end_date": raw_end.strip() if isinstance(raw_end, str) and raw_end.strip() else None,
                },
                "total_payments": len(payments),
                "gross_collected_amount": float(gross_collected),
                "total_refunded_amount": float(total_refunded),
                "net_collected_amount": float(net_collected),
                "counts_by_status": counts_by_status,
                "counts_by_method": counts_by_method,
                "definitions": {
                    "gross_collected_amount": (
                        "Sum of original payment amounts for completed, partially_refunded, "
                        "and refunded payments before refunds."
                    ),
                    "total_refunded_amount": (
                        "Sum of cumulative refunded amounts across successful payments."
                    ),
                    "net_collected_amount": (
                        "gross_collected_amount minus total_refunded_amount (retained revenue)."
                    ),
                },
            }
        ),
        200,
    )


@payments_bp.route("/payments/<int:payment_id>", methods=["GET"])
@authenticated_required
def get_payment(payment_id: int):
    """Fetch a single payment record if authorized."""
    current_user = get_current_user()
    payment = db.session.get(Payment, payment_id)
    if payment is None:
        return json_error("not_found", "Payment was not found.", 404)

    if not _can_access_payment(payment, current_user):
        return json_error("forbidden", "You do not have access to this payment.", 403)

    return jsonify({"payment": serialize_payment(payment)}), 200


@payments_bp.route("/payments/<int:payment_id>/status", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def update_payment_status(payment_id: int):
    """Transition a pending payment to completed or failed (owner/branch_manager only)."""
    current_user = get_current_user()

    try:
        initial_payment = db.session.get(Payment, payment_id)
    except SQLAlchemyError:
        return _database_error_response("update_payment_status")

    if initial_payment is None:
        db.session.rollback()
        return json_error("not_found", "Payment was not found.", 404)

    if not authorize_branch_access(initial_payment.branch_id, current_user):
        db.session.rollback()
        return json_error("forbidden", "You do not have access to this branch.", 403)

    payload, body_err = get_json_body()
    if body_err is not None:
        db.session.rollback()
        return body_err

    target_status, status_err = _validate_payment_status(payload.get("status"))
    if status_err is not None:
        db.session.rollback()
        return status_err

    tx_ref_supplied = "transaction_reference" in payload
    tx_ref = None
    if tx_ref_supplied:
        tx_ref, ref_err = _validate_transaction_reference(payload.get("transaction_reference"))
        if ref_err is not None:
            db.session.rollback()
            return ref_err

    notes_supplied = "notes" in payload
    notes = None
    if notes_supplied:
        notes, notes_err = _validate_optional_notes(payload.get("notes"))
        if notes_err is not None:
            db.session.rollback()
            return notes_err

    try:
        # Lock order: Booking -> Payment
        booking = _lock_booking_for_update(initial_payment.booking_id)
        if booking is None:
            db.session.rollback()
            return json_error("not_found", "Associated booking was not found.", 404)

        booking_payments = _lock_booking_payments_for_update(booking.id)
        payment = next((p for p in booking_payments if p.id == payment_id), None)
        if payment is None:
            db.session.rollback()
            return json_error("not_found", "Payment was not found.", 404)

        if not authorize_branch_access(payment.branch_id, current_user):
            db.session.rollback()
            return json_error("forbidden", "You do not have access to this branch.", 403)

        if payment.status in TERMINAL_PAYMENT_STATUSES:
            db.session.rollback()
            return json_error(
                "invalid_transition",
                f"Payments in terminal status {payment.status!r} cannot change status.",
                409,
            )

        allowed_targets = ALLOWED_PAYMENT_TRANSITIONS.get(payment.status, ())
        if target_status not in allowed_targets:
            db.session.rollback()
            return json_error(
                "invalid_transition",
                f"Cannot transition payment from {payment.status!r} to {target_status!r}.",
                409,
            )

        if target_status in REFUNDABLE_PAYMENT_STATUSES or target_status == "refunded":
            if payment.status in REFUNDABLE_PAYMENT_STATUSES:
                db.session.rollback()
                return json_error(
                    "validation_error",
                    "Use POST /api/payments/<payment_id>/refund to process refunds.",
                    400,
                )

        if target_status == "completed":
            if booking.status in DISALLOWED_BOOKING_PAYMENT_STATUSES:
                db.session.rollback()
                return json_error(
                    "invalid_booking_status",
                    f"Cannot complete payment for a {booking.status} booking.",
                    409,
                )

            _, _, _, outstanding_balance = _compute_booking_balance(booking, booking_payments)
            payment_amount = _to_decimal(payment.amount)
            if payment_amount > outstanding_balance:
                db.session.rollback()
                return json_error(
                    "overpayment",
                    f"Payment amount {payment_amount} exceeds outstanding booking balance {outstanding_balance}.",
                    409,
                )

            if tx_ref_supplied and tx_ref is not None:
                if _transaction_reference_exists(tx_ref, exclude_payment_id=payment.id):
                    db.session.rollback()
                    return json_error(
                        "duplicate_transaction_reference",
                        "A payment with this transaction_reference already exists.",
                        409,
                    )
                payment.transaction_reference = tx_ref

            payment.status = "completed"
            payment.paid_at = utcnow()
        elif target_status == "failed":
            payment.status = "failed"

        if notes_supplied:
            payment.notes = notes

        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_transaction_reference",
            "Could not update payment due to a duplicate transaction reference or integrity constraint.",
            409,
        )
    except SQLAlchemyError:
        return _database_error_response("update_payment_status")

    return (
        jsonify(
            {
                "message": "Payment status updated successfully.",
                "payment": serialize_payment(payment),
            }
        ),
        200,
    )


@payments_bp.route("/payments/<int:payment_id>/refund", methods=["POST"])
@roles_required("owner", "branch_manager")
def refund_payment(payment_id: int):
    """Process a partial or full refund on a completed/partially_refunded payment."""
    current_user = get_current_user()

    try:
        initial_payment = db.session.get(Payment, payment_id)
    except SQLAlchemyError:
        return _database_error_response("refund_payment")

    if initial_payment is None:
        db.session.rollback()
        return json_error("not_found", "Payment was not found.", 404)

    if not authorize_branch_access(initial_payment.branch_id, current_user):
        db.session.rollback()
        return json_error("forbidden", "You do not have access to this branch.", 403)

    payload, body_err = get_json_body()
    if body_err is not None:
        db.session.rollback()
        return body_err

    if "refund_amount" in payload:
        raw_refund_amount = payload.get("refund_amount")
        if "amount" in payload and payload.get("amount") != raw_refund_amount:
            db.session.rollback()
            return json_error(
                "validation_error",
                "Conflicting refund_amount and amount values provided.",
                400,
            )
    elif "amount" in payload:
        raw_refund_amount = payload.get("amount")
    else:
        db.session.rollback()
        return json_error("validation_error", "refund_amount is required.", 400)

    refund_amount, amt_err = parse_positive_decimal(raw_refund_amount, "refund_amount")
    if amt_err is not None:
        db.session.rollback()
        return amt_err

    reason_key = "refund_reason" if "refund_reason" in payload else ("reason" if "reason" in payload else None)
    cleaned_reason = None
    if reason_key is not None:
        raw_reason = payload.get(reason_key)
        if raw_reason is not None:
            if not isinstance(raw_reason, str):
                db.session.rollback()
                return json_error("validation_error", "refund_reason must be a string.", 400)
            cleaned_reason = raw_reason.strip()
            if not cleaned_reason:
                db.session.rollback()
                return json_error(
                    "validation_error",
                    "refund_reason must be nonempty when provided.",
                    400,
                )

    try:
        # Lock order: Booking -> Payment
        booking = _lock_booking_for_update(initial_payment.booking_id)
        if booking is None:
            db.session.rollback()
            return json_error("not_found", "Associated booking was not found.", 404)

        booking_payments = _lock_booking_payments_for_update(booking.id)
        payment = next((p for p in booking_payments if p.id == payment_id), None)
        if payment is None:
            db.session.rollback()
            return json_error("not_found", "Payment was not found.", 404)

        if not authorize_branch_access(payment.branch_id, current_user):
            db.session.rollback()
            return json_error("forbidden", "You do not have access to this branch.", 403)

        if payment.status not in REFUNDABLE_PAYMENT_STATUSES:
            db.session.rollback()
            return json_error(
                "invalid_transition",
                f"Cannot refund a payment in status {payment.status!r}.",
                409,
            )

        original_amount = _to_decimal(payment.amount)
        already_refunded = _to_decimal(payment.refunded_amount)
        remaining_refundable = (original_amount - already_refunded).quantize(CENT)

        if refund_amount > remaining_refundable:
            db.session.rollback()
            return json_error(
                "refund_exceeds_limit",
                f"Refund amount {refund_amount} exceeds remaining refundable amount {remaining_refundable}.",
                409,
            )

        new_refunded = (already_refunded + refund_amount).quantize(CENT)
        payment.refunded_amount = new_refunded
        payment.refunded_at = utcnow()
        if cleaned_reason is not None:
            payment.refund_reason = cleaned_reason

        if new_refunded == original_amount:
            payment.status = "refunded"
        else:
            payment.status = "partially_refunded"

        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error("conflict", "Could not process refund due to a database constraint.", 409)
    except SQLAlchemyError:
        return _database_error_response("refund_payment")

    return (
        jsonify(
            {
                "message": "Payment refunded successfully.",
                "payment": serialize_payment(payment),
            }
        ),
        200,
    )


@payments_bp.route("/bookings/<int:booking_id>/payments", methods=["GET"])
@authenticated_required
def list_booking_payments(booking_id: int):
    """Return payment history and calculated balance summary for a booking."""
    current_user = get_current_user()
    booking = db.session.get(Booking, booking_id)
    if booking is None:
        return json_error("not_found", "Booking was not found.", 404)

    if not _can_access_booking(booking, current_user):
        return json_error("forbidden", "You do not have access to this booking.", 403)

    payments = (
        db.session.execute(
            db.select(Payment)
            .where(Payment.booking_id == booking.id)
            .order_by(Payment.created_at.desc(), Payment.id.desc())
        )
        .scalars()
        .all()
    )

    booking_total, paid_amount, refunded_amount, outstanding_balance = _compute_booking_balance(
        booking, payments
    )

    return (
        jsonify(
            {
                "booking_id": booking.id,
                "booking_reference": booking.booking_reference,
                "booking_status": booking.status,
                "currency": SUPPORTED_CURRENCY,
                "booking_total": float(booking_total),
                "paid_amount": float(paid_amount),
                "refunded_amount": float(refunded_amount),
                "outstanding_balance": float(outstanding_balance),
                "payments": [serialize_payment(p) for p in payments],
            }
        ),
        200,
    )
