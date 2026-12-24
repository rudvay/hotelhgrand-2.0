from datetime import datetime, timedelta, timezone
from decimal import Decimal
import uuid

from flask import current_app
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import selectinload

from app.auth.decorators import _error_response as json_error
from app.extensions import db
from app.models import (
    Booking,
    DashboardNotification,
    Payment,
    PaymentAttempt,
    PaymentWebhookEvent,
    Room,
)
from app.models.base import utcnow
from app.services.availability import (
    CENT,
    SUPPORTED_CURRENCY,
    ZERO_MONEY,
    compute_booking_balance,
    lock_booking_payments_for_update,
    to_money_decimal,
)
from app.services.notification_service import notify_payment_failed, notify_payment_succeeded
from app.services.payment_gateway import (
    ONLINE_PAYMENT_METHODS,
    GatewayConfigurationError,
    GatewayError,
    GatewayOrderRequest,
    GatewayPaymentResult,
    GatewaySignatureError,
    GatewayTimeoutError,
    GatewayUpstreamError,
    PaymentGatewayAdapter,
    build_razorpay_adapter_from_config,
    is_online_payments_enabled,
    is_razorpay_gateway_configured,
)

INELIGIBLE_ONLINE_PAYMENT_STATUSES = ("cancelled", "no_show", "checked_out", "checked_in")
ACTIVE_ATTEMPT_STATUSES = ("initiating", "pending", "reconciling")
SETTLED_ATTEMPT_STATUSES = ("succeeded", "late_after_cancellation")


def rupees_to_paise(amount: Decimal) -> int:
    """Convert an exact Decimal INR rupee amount into integer paise."""
    dec = to_money_decimal(amount)
    return int((dec * Decimal("100")).to_integral_exact())


def paise_to_rupees(amount_paise: int) -> Decimal:
    """Convert an integer paise value into exact 2-decimal Decimal INR rupees."""
    return (Decimal(int(amount_paise)) / Decimal("100")).quantize(CENT)


def _normalize_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None or dt.utcoffset() is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _format_dt(dt: datetime | None) -> str | None:
    normalized = _normalize_utc(dt)
    return normalized.isoformat() if normalized is not None else None


def _generate_attempt_reference() -> str:
    """Generate a unique <=40 char attempt reference matching Razorpay receipt limits."""
    return f"HGR-ATT-{uuid.uuid4().hex[:24].upper()}"


def _lock_booking_by_reference_for_update(
    booking_id: int,
    booking_reference: str,
) -> Booking | None:
    return db.session.execute(
        db.select(Booking)
        .options(
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.branch),
            selectinload(Booking.customer),
        )
        .where(
            Booking.id == booking_id,
            Booking.booking_reference == booking_reference,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()


def _lock_booking_attempts_for_update(booking_id: int) -> list[PaymentAttempt]:
    return (
        db.session.execute(
            db.select(PaymentAttempt)
            .where(PaymentAttempt.booking_id == booking_id)
            .order_by(PaymentAttempt.id.asc())
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        .scalars()
        .all()
    )


def _parse_configured_non_negative_int(config_key: str) -> tuple[bool, int | None]:
    raw = current_app.config.get(config_key)
    if raw is None or raw == "":
        return False, None
    if isinstance(raw, bool):
        return False, None
    try:
        val = int(raw)
    except (TypeError, ValueError):
        return False, None
    if val < 0:
        return False, None
    return True, val


def _evaluate_retry_policy(booking: Booking, attempts: list[PaymentAttempt]) -> dict:
    """Compute authoritative server-side retry eligibility for online guest payments.

    Approved policy (Stage 5B.2C.4C.2):
    - Retry deadline is scheduled check-in (`booking.check_in_at`) + 30 minutes
      (`ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES`, independently configured from `UNPAID_BOOKING_GRACE_MINUTES`).
    - Maximum retry count is unlimited by default (`ONLINE_PAYMENT_MAX_RETRY_COUNT = None` is treated
      as explicitly unlimited, never as missing configuration; an optional non-negative integer cap is
      still honored only if explicitly configured).
    """
    failed_attempts_count = sum(1 for a in attempts if a.attempt_status == "failed")
    has_count, max_retry_count = _parse_configured_non_negative_int("ONLINE_PAYMENT_MAX_RETRY_COUNT")
    has_deadline, retry_deadline_minutes = _parse_configured_non_negative_int(
        "ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES"
    )
    check_in_utc = _normalize_utc(booking.check_in_at)
    configured = has_deadline and check_in_utc is not None

    deadline_utc = (
        check_in_utc + timedelta(minutes=retry_deadline_minutes)
        if configured
        else None
    )
    deadline_iso = deadline_utc.isoformat() if deadline_utc is not None else None
    active_unresolved = any(a.attempt_status in ACTIVE_ATTEMPT_STATUSES for a in attempts)
    settled = any(a.attempt_status in SETTLED_ATTEMPT_STATUSES for a in attempts)

    allowed = True
    reason_code: str | None = None
    reason: str | None = None

    if settled or booking.status in INELIGIBLE_ONLINE_PAYMENT_STATUSES or booking.status != "confirmed":
        allowed = False
        reason_code = "invalid_booking_status"
        reason = "Online payment retry is unavailable because this booking is no longer open for online payment."
    elif active_unresolved:
        allowed = False
        reason_code = "payment_reconciliation_required"
        reason = "An active payment attempt is still open or awaiting gateway verification. Please check payment status."
    elif not configured:
        allowed = False
        reason_code = "payment_retry_policy_not_configured"
        reason = "Online payment retry deadline is not configured. Please contact hotel support."
    elif has_count and failed_attempts_count > max_retry_count:
        allowed = False
        reason_code = "payment_retry_limit_exceeded"
        reason = "Maximum online payment retry attempts have been reached for this booking."
    elif deadline_utc is not None and utcnow() > deadline_utc:
        allowed = False
        reason_code = "payment_retry_deadline_exceeded"
        reason = (
            f"The online payment retry window (until {retry_deadline_minutes} minutes after scheduled check-in) has expired."
        )

    return {
        "configured": configured,
        "unlimited_retries": not has_count,
        "failed_attempts_count": failed_attempts_count,
        "max_retry_count": max_retry_count if has_count else None,
        "retry_deadline_minutes": retry_deadline_minutes if configured else None,
        "retry_deadline_anchor": "check_in_at",
        "retry_deadline_at": deadline_iso,
        "allowed": allowed,
        "reason_code": reason_code,
        "reason": reason,
    }


def _check_retry_policy_for_new_attempt(booking: Booking, attempts: list[PaymentAttempt]):
    """Enforce authoritative retry policy before creating a new attempt after >=1 failed attempts."""
    failed_count = sum(1 for a in attempts if a.attempt_status == "failed")
    if failed_count == 0:
        return None

    policy = _evaluate_retry_policy(booking, attempts)
    if policy["allowed"]:
        return None

    code = policy["reason_code"] or "payment_retry_not_allowed"
    msg = policy["reason"] or "Online payment retry is not permitted for this booking."
    http_status = 503 if code == "payment_retry_policy_not_configured" else 409
    return json_error(code, msg, http_status)


def serialize_payment_attempt(attempt: PaymentAttempt) -> dict:
    """Serialize a PaymentAttempt safely without exposing secrets."""
    return {
        "id": attempt.id,
        "attempt_reference": attempt.attempt_reference,
        "provider": attempt.provider,
        "gateway_order_id": attempt.gateway_order_id,
        "gateway_payment_id": attempt.gateway_payment_id,
        "amount_paise": attempt.amount_paise,
        "amount": float(paise_to_rupees(attempt.amount_paise)),
        "currency": attempt.currency,
        "attempt_status": attempt.attempt_status,
        "reconciliation_status": attempt.reconciliation_status,
        "gateway_method": attempt.gateway_method,
        "payment_id": attempt.payment_id,
        "failure_code": attempt.failure_code,
        "failure_reason": attempt.failure_reason_sanitized,
        "last_reconciled_at": _format_dt(attempt.last_reconciled_at),
        "created_at": _format_dt(attempt.created_at),
        "updated_at": _format_dt(attempt.updated_at),
    }


def _validate_client_order_request(payload: dict, expected_balance: Decimal, expected_paise: int):
    """Reject client tampering with amounts, partial payments, non-INR, or pay-at-property."""
    if not payload:
        return None

    if payload.get("partial") is True or payload.get("allow_partial") is True:
        return json_error(
            "partial_payment_not_allowed",
            "Online guest bookings require 100% full online payment.",
            400,
        )

    if "payment_method" in payload and payload.get("payment_method") is not None:
        raw_method = str(payload.get("payment_method")).strip().lower()
        if raw_method in ("pay_at_property", "pay_on_arrival", "cash", "bank_transfer"):
            return json_error(
                "pay_at_property_not_allowed",
                "Pay at property and offline payment methods are not permitted for online bookings.",
                400,
            )

    if "currency" in payload and payload.get("currency") is not None:
        raw_curr = str(payload.get("currency")).strip().upper()
        if raw_curr != SUPPORTED_CURRENCY:
            return json_error("validation_error", "Only INR currency is supported.", 400)

    if "amount" in payload and payload.get("amount") is not None:
        raw_amt = payload.get("amount")
        if isinstance(raw_amt, bool):
            return json_error("validation_error", "amount must be a valid positive INR value.", 400)
        try:
            submitted_dec = to_money_decimal(raw_amt)
        except Exception:
            return json_error("validation_error", "amount must be a valid decimal.", 400)
        if submitted_dec <= ZERO_MONEY or submitted_dec != expected_balance:
            return json_error(
                "full_online_payment_required",
                "Online payment must equal 100% of the server-calculated outstanding balance.",
                400,
            )

    if "amount_paise" in payload and payload.get("amount_paise") is not None:
        raw_paise = payload.get("amount_paise")
        if isinstance(raw_paise, bool) or not isinstance(raw_paise, int) or raw_paise != expected_paise:
            return json_error(
                "full_online_payment_required",
                "amount_paise must equal 100% of the server-calculated INR total in paise.",
                400,
            )

    return None


def _validate_booking_payable_online(booking: Booking, payments: list[Payment]):
    """Validate booking eligibility for initiating a new online payment order."""
    if booking.booking_source != "online":
        return None, None, json_error(
            "invalid_booking_source",
            "Online guest checkout is only available for online bookings.",
            403,
        )

    if booking.status in INELIGIBLE_ONLINE_PAYMENT_STATUSES or booking.status != "confirmed":
        return None, None, json_error(
            "invalid_booking_status",
            f"Cannot initiate online payment for a booking in status {booking.status!r}.",
            409,
        )

    booking_total, paid_amount, _, outstanding_balance = compute_booking_balance(booking, payments)
    if booking.total_amount is None or booking_total <= ZERO_MONEY:
        return None, None, json_error(
            "pricing_not_configured",
            "Booking does not have a valid positive INR total.",
            400,
        )

    if outstanding_balance <= ZERO_MONEY:
        return None, None, json_error(
            "booking_already_paid",
            "This booking has already been paid in full.",
            409,
        )

    if paid_amount > ZERO_MONEY:
        return None, None, json_error(
            "full_online_payment_required",
            "Online guest bookings require a single 100% full online payment.",
            409,
        )

    expected_paise = rupees_to_paise(outstanding_balance)
    if expected_paise <= 0:
        return None, None, json_error(
            "pricing_not_configured",
            "Booking payment total must be greater than zero.",
            400,
        )

    return outstanding_balance, expected_paise, None


def _map_gateway_payment_method(raw_method: str | None) -> str:
    cleaned = (raw_method or "").strip().lower()
    if cleaned in ONLINE_PAYMENT_METHODS:
        return cleaned
    raise ValueError(
        f"Unsupported online gateway payment method {raw_method!r}. "
        f"Supported methods: {ONLINE_PAYMENT_METHODS}."
    )


def _create_late_payment_notification_if_absent(
    booking: Booking,
    payment: Payment,
    amount_rupees: Decimal,
    gateway_payment_id: str,
) -> None:
    event_key = f"late_payment_after_cancellation:{gateway_payment_id}"
    existing = db.session.execute(
        db.select(DashboardNotification.id).where(
            DashboardNotification.event_key == event_key
        )
    ).scalar_one_or_none()
    if existing is not None:
        return

    notif = DashboardNotification(
        branch_id=booking.branch_id,
        booking_id=booking.id,
        payment_id=payment.id,
        event_key=event_key,
        notification_type="late_payment_after_cancellation",
        title=f"Late Online Payment Received After Cancellation - {booking.booking_reference}"[:160],
        message=(
            f"Verified Razorpay capture INR {amount_rupees} ({gateway_payment_id}) arrived for "
            f"cancelled booking {booking.booking_reference}. Booking remains cancelled; manual staff review required."
        )[:500],
        is_read=False,
    )
    db.session.add(notif)


def _apply_verified_capture_locked(
    booking: Booking,
    existing_payments: list[Payment],
    attempt: PaymentAttempt,
    gw_payment: GatewayPaymentResult,
) -> tuple[Payment, bool]:
    """Create/link a completed Payment idempotently under Booking->Payment->payment_attempts lock.

    Returns ``(payment, is_late_after_cancellation)``.
    Raises ``ValueError`` on unsupported method, currency/amount mismatch, or double-charge anomaly.
    """
    if (gw_payment.currency or "").upper() != SUPPORTED_CURRENCY:
        raise ValueError("Gateway payment currency must be INR.")
    if not (gw_payment.status == "captured" and gw_payment.captured is True):
        raise ValueError("Gateway payment is not authoritatively captured.")
    if gw_payment.amount_paise != attempt.amount_paise:
        raise ValueError(
            f"Captured amount {gw_payment.amount_paise} paise does not match expected {attempt.amount_paise} paise."
        )

    mapped_method = _map_gateway_payment_method(gw_payment.method)
    attempt.gateway_method = mapped_method

    # Idempotency check by attempt.payment_id or existing transaction_reference
    existing_payment = None
    if attempt.payment_id is not None:
        existing_payment = next(
            (p for p in existing_payments if p.id == attempt.payment_id),
            None,
        )
    if existing_payment is None:
        existing_payment = db.session.execute(
            db.select(Payment).where(
                Payment.transaction_reference == gw_payment.gateway_payment_id
            )
        ).scalar_one_or_none()

    if existing_payment is not None:
        attempt.payment_id = existing_payment.id
        attempt.gateway_order_id = attempt.gateway_order_id or gw_payment.gateway_order_id
        attempt.gateway_payment_id = gw_payment.gateway_payment_id
        attempt.attempt_status = (
            "late_after_cancellation" if existing_payment.post_cancellation else "succeeded"
        )
        attempt.sync_active_slot()
        return existing_payment, bool(existing_payment.post_cancellation)

    amount_rupees = paise_to_rupees(gw_payment.amount_paise)
    captured_at = gw_payment.captured_at or utcnow()

    if booking.status == "cancelled":
        # Approved rule: Keep booking cancelled, preserve payment, flag for late_payment_review, notify branch manager.
        payment = Payment(
            booking_id=booking.id,
            branch_id=booking.branch_id,
            user_id=booking.user_id,
            amount=amount_rupees,
            currency=SUPPORTED_CURRENCY,
            payment_method=mapped_method,
            status="completed",
            transaction_reference=gw_payment.gateway_payment_id,
            paid_at=captured_at,
            notes=(
                f"Late verified Razorpay capture after cancellation "
                f"(order {attempt.gateway_order_id or gw_payment.gateway_order_id}, "
                f"attempt {attempt.attempt_reference}). Manual review required."
            ),
            refunded_amount=ZERO_MONEY,
            post_cancellation=True,
            requires_investigation=True,
            investigation_status="late_payment_review",
        )
        db.session.add(payment)
        db.session.flush()

        attempt.payment_id = payment.id
        attempt.gateway_order_id = attempt.gateway_order_id or gw_payment.gateway_order_id
        attempt.gateway_payment_id = gw_payment.gateway_payment_id
        attempt.attempt_status = "late_after_cancellation"
        attempt.sync_active_slot()

        _create_late_payment_notification_if_absent(
            booking=booking,
            payment=payment,
            amount_rupees=amount_rupees,
            gateway_payment_id=gw_payment.gateway_payment_id,
        )
        return payment, True

    if booking.status != "confirmed":
        raise ValueError(
            f"Cannot apply captured payment to booking in status {booking.status!r}."
        )

    booking_total, paid_amount, _, outstanding_balance = compute_booking_balance(
        booking, existing_payments
    )
    if booking_total <= ZERO_MONEY or outstanding_balance <= ZERO_MONEY or paid_amount > ZERO_MONEY:
        raise ValueError("Booking already has an existing payment or zero outstanding balance.")
    if amount_rupees != outstanding_balance:
        raise ValueError(
            f"Captured amount {amount_rupees} does not equal booking outstanding balance {outstanding_balance}."
        )

    payment = Payment(
        booking_id=booking.id,
        branch_id=booking.branch_id,
        user_id=booking.user_id,
        amount=amount_rupees,
        currency=SUPPORTED_CURRENCY,
        payment_method=mapped_method,
        status="completed",
        transaction_reference=gw_payment.gateway_payment_id,
        paid_at=captured_at,
        notes=(
            f"Verified Razorpay online payment "
            f"(order {attempt.gateway_order_id or gw_payment.gateway_order_id}, "
            f"attempt {attempt.attempt_reference})."
        ),
        refunded_amount=ZERO_MONEY,
        post_cancellation=False,
        requires_investigation=False,
        investigation_status=None,
    )
    db.session.add(payment)
    db.session.flush()

    attempt.payment_id = payment.id
    attempt.gateway_order_id = attempt.gateway_order_id or gw_payment.gateway_order_id
    attempt.gateway_payment_id = gw_payment.gateway_payment_id
    attempt.attempt_status = "succeeded"
    if attempt.reconciliation_status == "pending_lookup":
        attempt.reconciliation_status = "reconciled_existing_order"
    attempt.failure_code = None
    attempt.failure_reason_sanitized = None
    attempt.sync_active_slot()
    notify_payment_succeeded(booking, payment)
    return payment, False


def _assign_gateway_payment_id_if_unowned(
    attempt: PaymentAttempt, gateway_payment_id: str | None
) -> None:
    """Safely record gateway_payment_id on an unsettled attempt without violating uniqueness."""
    if not gateway_payment_id or attempt.gateway_payment_id == gateway_payment_id:
        return
    existing_owner_id = db.session.execute(
        db.select(PaymentAttempt.id).where(
            PaymentAttempt.provider == attempt.provider,
            PaymentAttempt.gateway_payment_id == gateway_payment_id,
            PaymentAttempt.id != attempt.id,
        )
    ).scalar_one_or_none()
    if existing_owner_id is None:
        attempt.gateway_payment_id = gateway_payment_id


def _webhook_payment_from_event(event: PaymentWebhookEvent) -> GatewayPaymentResult | None:
    sanitized = event.verified_payload_sanitized if isinstance(event.verified_payload_sanitized, dict) else {}
    p_data = sanitized.get("payment")
    if not isinstance(p_data, dict):
        return None
    payment_id = p_data.get("id") or event.gateway_payment_id
    amount = p_data.get("amount") if isinstance(p_data.get("amount"), int) else event.amount_paise
    currency = (p_data.get("currency") or event.currency or "INR").upper()
    if not payment_id or not isinstance(amount, int) or amount <= 0:
        return None
    captured_at = None
    if isinstance(p_data.get("created_at"), int):
        captured_at = datetime.fromtimestamp(p_data["created_at"], tz=timezone.utc)
    return GatewayPaymentResult(
        provider=event.provider,
        gateway_payment_id=str(payment_id),
        gateway_order_id=p_data.get("order_id") or event.gateway_order_id,
        amount_paise=amount,
        currency=currency,
        status=(p_data.get("status") or "").lower(),
        captured=bool(p_data.get("captured")),
        method=(p_data.get("method") or "").lower() or None,
        attempt_reference=event.attempt_reference,
        error_code=p_data.get("error_code"),
        error_description=p_data.get("error_description"),
        captured_at=captured_at,
        raw_sanitized=p_data,
    )


def _drain_unmatched_webhooks_for_attempt_locked(
    booking: Booking,
    payments: list[Payment],
    attempt: PaymentAttempt,
) -> tuple[bool, Payment | None, bool]:
    """Consume any unmatched verified webhooks waiting for this attempt's gateway_order_id."""
    if not attempt.gateway_order_id:
        return False, None, False

    waiting_events = (
        db.session.execute(
            db.select(PaymentWebhookEvent)
            .where(
                PaymentWebhookEvent.provider == attempt.provider,
                PaymentWebhookEvent.gateway_order_id == attempt.gateway_order_id,
                PaymentWebhookEvent.processing_status == "unmatched_retry_pending",
            )
            .order_by(PaymentWebhookEvent.id.asc())
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        .scalars()
        .all()
    )
    if not waiting_events:
        return False, None, False

    settled_payment = None
    late_flag = False
    applied_any = False

    for evt in waiting_events:
        gw_payment = _webhook_payment_from_event(evt)
        if evt.event_type in ("payment.captured", "order.paid") and gw_payment is not None:
            if gw_payment.status == "captured" and gw_payment.captured is True:
                try:
                    settled_payment, late_flag = _apply_verified_capture_locked(
                        booking=booking,
                        existing_payments=payments,
                        attempt=attempt,
                        gw_payment=gw_payment,
                    )
                    evt.processing_status = "processed"
                    evt.processed_at = utcnow()
                    evt.processing_error_sanitized = None
                    applied_any = True
                except ValueError as exc:
                    evt.processing_status = "dead_letter_investigation"
                    evt.processing_error_sanitized = str(exc)[:300]
                    evt.processed_at = utcnow()
            else:
                evt.processing_status = "processed"
                evt.processed_at = utcnow()
        elif evt.event_type == "payment.failed":
            if attempt.attempt_status in SETTLED_ATTEMPT_STATUSES:
                evt.processing_status = "processed"
                evt.processing_error_sanitized = "ignored_out_of_order_after_capture"
                evt.processed_at = utcnow()
            else:
                attempt.attempt_status = "failed"
                attempt.gateway_method = gw_payment.method if gw_payment else attempt.gateway_method
                attempt.failure_code = (
                    (gw_payment.error_code if gw_payment else None) or "payment_failed"
                )
                attempt.failure_reason_sanitized = (
                    (gw_payment.error_description if gw_payment else None)
                    or "Payment failed at gateway."
                )[:300]
                attempt.sync_active_slot()
                notify_payment_failed(
                    booking,
                    attempt_reference=attempt.attempt_reference,
                    reason=attempt.failure_code,
                )
                evt.processing_status = "processed"
                evt.processed_at = utcnow()
                applied_any = True
        else:
            evt.processing_status = "processed"
            evt.processed_at = utcnow()

    return applied_any, settled_payment, late_flag


def _build_order_checkout_response(
    *,
    booking: Booking,
    attempt: PaymentAttempt,
    checkout_cfg: dict,
    message: str,
    resumed: bool = False,
    reconciled: bool = False,
) -> dict:
    return {
        "message": message,
        "resumed": resumed,
        "reconciled": reconciled,
        "booking_reference": booking.booking_reference,
        "booking_status": booking.status,
        "payment_status": "paid" if attempt.attempt_status == "succeeded" else "unpaid",
        "attempt": serialize_payment_attempt(attempt),
        "checkout": {
            "provider": checkout_cfg["provider"],
            "environment": checkout_cfg["environment"],
            "key_id": checkout_cfg["key_id"],
            "order_id": attempt.gateway_order_id,
            "amount_paise": attempt.amount_paise,
            "currency": attempt.currency,
            "name": "HotelHGrand",
            "description": f"Booking {booking.booking_reference}",
            "prefill": {
                "name": booking.guest_name or (booking.customer.full_name if booking.customer else None),
                "email": booking.guest_email or (booking.customer.email if booking.customer else None),
                "contact": booking.guest_phone or (booking.customer.phone if booking.customer else None),
            },
            "notes": {
                "booking_reference": booking.booking_reference,
                "attempt_reference": attempt.attempt_reference,
            },
        },
    }


def _reconcile_attempt_with_gateway(
    *,
    booking_id: int,
    booking_reference: str,
    attempt_id: int,
    attempt_reference: str,
    gateway_order_id: str | None,
    gateway_payment_id: str | None = None,
    adapter: PaymentGatewayAdapter,
    treat_not_found_as_manual_review: bool = False,
    from_status_poll: bool = False,
) -> tuple[dict | None, tuple | None]:
    """Lock-free reconciliation of a timed-out/pending/reconciling attempt + Transaction B commit."""
    # Ensure zero DB locks are held before external call
    db.session.remove()

    try:
        lookup = adapter.fetch_order_status(
            gateway_order_id=gateway_order_id,
            attempt_reference=attempt_reference,
        )
    except GatewayTimeoutError:
        return None, json_error(
            "payment_reconciliation_required",
            "Gateway status lookup timed out. Please retry status check shortly; no duplicate order was created.",
            503,
        )
    except GatewayError as exc:
        if exc.is_transient:
            return None, json_error(
                "payment_reconciliation_required",
                "Payment gateway temporarily unavailable during reconciliation; no duplicate order was created.",
                503,
            )
        return None, json_error(exc.code, exc.message, exc.http_status or 502)

    direct_payment: GatewayPaymentResult | None = None
    if (
        gateway_payment_id
        and lookup.order_found
        and lookup.order is not None
        and not any(p.gateway_payment_id == gateway_payment_id for p in lookup.payments)
    ):
        try:
            fetched_direct = adapter.fetch_payment_status(gateway_payment_id)
            if (
                fetched_direct.gateway_order_id is None
                or fetched_direct.gateway_order_id == lookup.order.gateway_order_id
            ):
                direct_payment = fetched_direct
        except GatewayError:
            direct_payment = None

    try:
        booking = _lock_booking_by_reference_for_update(booking_id, booking_reference)
        if booking is None:
            db.session.rollback()
            return None, json_error("not_found", "Booking was not found.", 404)

        payments = lock_booking_payments_for_update(booking.id)
        attempts = _lock_booking_attempts_for_update(booking.id)
        attempt = next((a for a in attempts if a.id == attempt_id), None)
        if attempt is None:
            db.session.rollback()
            return None, json_error("not_found", "Payment attempt was not found.", 404)

        checkout_cfg = adapter.get_public_checkout_config()

        # If an early webhook already resolved this attempt while we called Razorpay, return idempotently!
        if attempt.attempt_status == "succeeded":
            db.session.commit()
            return {
                "message": "Payment already verified and completed.",
                "booking_reference": booking.booking_reference,
                "booking_status": booking.status,
                "payment_status": "paid",
                "reconciled": True,
                "attempt": serialize_payment_attempt(attempt),
            }, None

        if attempt.attempt_status == "late_after_cancellation":
            db.session.commit()
            return None, json_error(
                "late_payment_after_cancellation",
                "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                409,
            )

        if lookup.ambiguous_orders_count > 1:
            attempt.attempt_status = "reconciling"
            attempt.reconciliation_status = "manual_review_required"
            attempt.last_reconciled_at = utcnow()
            attempt.failure_code = "ambiguous_gateway_orders"
            attempt.failure_reason_sanitized = (
                "Multiple gateway orders returned for attempt receipt; manual reconciliation required."
            )
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_reconciliation_required",
                "Ambiguous gateway reconciliation state detected. Staff investigation required.",
                503,
            )

        if not lookup.order_found or lookup.order is None:
            if treat_not_found_as_manual_review:
                attempt.attempt_status = "reconciling"
                attempt.reconciliation_status = "manual_review_required"
                attempt.last_reconciled_at = utcnow()
                attempt.failure_code = "duplicate_receipt_unresolvable"
                attempt.failure_reason_sanitized = (
                    "Gateway rejected duplicate receipt, but lookup returned no order; manual review required."
                )
                attempt.sync_active_slot()
                db.session.commit()
                return None, json_error(
                    "payment_reconciliation_required",
                    "Gateway reported an existing receipt without a resolvable order. Staff reconciliation required.",
                    503,
                )

            attempt.attempt_status = "failed"
            attempt.reconciliation_status = "reconciled_not_created"
            attempt.last_reconciled_at = utcnow()
            attempt.failure_code = "order_not_created_on_timeout"
            attempt.failure_reason_sanitized = (
                "Gateway confirmed no order was created for the timed-out attempt."
            )
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_attempt_reconciled_failed",
                "Previous payment initiation timed out and was confirmed not created by the gateway. You may retry payment if permitted by policy.",
                409,
            )

        # Validate recovered order invariants before linking gateway_order_id
        if (
            lookup.order.amount_paise != attempt.amount_paise
            or (lookup.order.currency or "").upper() != SUPPORTED_CURRENCY
            or (lookup.order.receipt is not None and lookup.order.receipt != attempt.attempt_reference)
        ):
            attempt.attempt_status = "reconciling"
            attempt.reconciliation_status = "manual_review_required"
            attempt.last_reconciled_at = utcnow()
            attempt.failure_code = "reconciled_order_mismatch"
            attempt.failure_reason_sanitized = (
                "Recovered gateway order amount, currency, or receipt did not match this attempt."
            )
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_reconciliation_required",
                "Recovered gateway order did not match expected booking parameters. Staff review required.",
                503,
            )

        # Exactly 1 valid matching order found on Razorpay! Backfill order ID.
        attempt.gateway_order_id = lookup.order.gateway_order_id
        attempt.last_reconciled_at = utcnow()

        # First drain any unmatched webhooks that arrived earlier for this order ID
        applied_webhook, _, late_webhook = _drain_unmatched_webhooks_for_attempt_locked(
            booking, payments, attempt
        )
        if applied_webhook and attempt.attempt_status == "succeeded":
            db.session.commit()
            return {
                "message": "Payment reconciled and verified via gateway webhook.",
                "booking_reference": booking.booking_reference,
                "booking_status": booking.status,
                "payment_status": "paid",
                "reconciled": True,
                "attempt": serialize_payment_attempt(attempt),
            }, None
        if applied_webhook and (late_webhook or attempt.attempt_status == "late_after_cancellation"):
            db.session.commit()
            return None, json_error(
                "late_payment_after_cancellation",
                "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                409,
            )

        order_payments = list(lookup.payments)
        if direct_payment is not None and not any(
            p.gateway_payment_id == direct_payment.gateway_payment_id for p in order_payments
        ):
            order_payments.append(direct_payment)

        captured_payments = [
            p
            for p in order_payments
            if p.status == "captured"
            and p.captured is True
            and (p.gateway_order_id is None or p.gateway_order_id == lookup.order.gateway_order_id)
        ]
        if len(captured_payments) > 1:
            attempt.attempt_status = "reconciling"
            attempt.reconciliation_status = "manual_review_required"
            attempt.failure_code = "ambiguous_captured_payments"
            attempt.failure_reason_sanitized = (
                "Multiple captured gateway payments returned for one order; manual review required."
            )
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_reconciliation_required",
                "Multiple captured payments detected on gateway order. Staff investigation required.",
                503,
            )

        captured_payment = captured_payments[0] if captured_payments else None
        if captured_payment is not None:
            if (
                captured_payment.amount_paise != attempt.amount_paise
                or (captured_payment.currency or "").upper() != SUPPORTED_CURRENCY
            ):
                attempt.attempt_status = "reconciling"
                attempt.reconciliation_status = "manual_review_required"
                attempt.failure_code = "amount_or_currency_mismatch"
                attempt.failure_reason_sanitized = (
                    "Captured gateway amount or currency did not match expected booking total."
                )
                attempt.sync_active_slot()
                db.session.commit()
                return None, json_error(
                    "amount_mismatch",
                    "Captured payment amount does not match booking total.",
                    409,
                )

            _, is_late = _apply_verified_capture_locked(
                booking=booking,
                existing_payments=payments,
                attempt=attempt,
                gw_payment=captured_payment,
            )
            attempt.reconciliation_status = "reconciled_existing_order"
            db.session.commit()
            if is_late:
                return None, json_error(
                    "late_payment_after_cancellation",
                    "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                    409,
                )
            return {
                "message": "Payment reconciled and verified as captured.",
                "booking_reference": booking.booking_reference,
                "booking_status": booking.status,
                "payment_status": "paid",
                "reconciled": True,
                "attempt": serialize_payment_attempt(attempt),
            }, None

        if (lookup.order.status or "").lower() == "paid":
            attempt.attempt_status = "reconciling"
            attempt.reconciliation_status = "manual_review_required"
            attempt.failure_code = "order_paid_missing_capture"
            attempt.failure_reason_sanitized = (
                "Gateway order reports paid status without an authoritatively captured payment; manual review required."
            )
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_reconciliation_required",
                "Gateway order reports paid without verifiable capture details. Staff reconciliation required.",
                503,
            )

        # Existing Razorpay order exists without captured payment yet
        if booking.status == "cancelled":
            attempt.attempt_status = "failed"
            attempt.reconciliation_status = "reconciled_existing_order"
            attempt.failure_code = "booking_cancelled"
            attempt.failure_reason_sanitized = "Booking was cancelled before payment capture."
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "invalid_booking_status",
                "Booking has been cancelled; payment cannot proceed.",
                409,
            )

        uncaptured_payments = [
            p
            for p in order_payments
            if (p.status or "").lower() in ("authorized", "created") and not p.captured
        ]
        failed_payments = [
            p for p in order_payments if (p.status or "").lower() == "failed"
        ]
        is_post_verify_pending = bool(
            attempt.gateway_payment_id
            or attempt.failure_code in ("payment_not_captured", "verification_lookup_timeout")
        )

        if uncaptured_payments and (from_status_poll or is_post_verify_pending):
            target_uncaptured = next(
                (p for p in uncaptured_payments if p.gateway_payment_id == attempt.gateway_payment_id),
                uncaptured_payments[-1],
            )
            _assign_gateway_payment_id_if_unowned(attempt, target_uncaptured.gateway_payment_id)
            attempt.gateway_method = target_uncaptured.method or attempt.gateway_method
            attempt.attempt_status = "reconciling"
            attempt.reconciliation_status = "pending_lookup"
            attempt.failure_code = "payment_not_captured"
            attempt.failure_reason_sanitized = (
                f"Gateway payment is in status {target_uncaptured.status!r} and awaiting capture confirmation."
            )[:300]
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_not_captured",
                f"Payment is currently in status {target_uncaptured.status!r} and has not been captured yet.",
                409,
            )

        if attempt.attempt_status == "reconciling" and attempt.failure_code == "verification_lookup_timeout":
            matched_failed = (
                next(
                    (p for p in failed_payments if p.gateway_payment_id == attempt.gateway_payment_id),
                    None,
                )
                if attempt.gateway_payment_id
                else (failed_payments[-1] if failed_payments else None)
            )
            if matched_failed is not None:
                _assign_gateway_payment_id_if_unowned(attempt, matched_failed.gateway_payment_id)
                attempt.gateway_method = matched_failed.method or attempt.gateway_method
                attempt.attempt_status = "failed"
                attempt.reconciliation_status = "reconciled_existing_order"
                attempt.failure_code = matched_failed.error_code or "payment_failed"
                attempt.failure_reason_sanitized = (
                    matched_failed.error_description or "Payment failed at Razorpay."
                )[:300]
                attempt.sync_active_slot()
                db.session.commit()
                return None, json_error(
                    "payment_failed",
                    "Payment failed at Razorpay and was not captured.",
                    409,
                )

            attempt.attempt_status = "reconciling"
            attempt.reconciliation_status = "pending_lookup"
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_reconciliation_required",
                "Verification is still awaiting gateway confirmation; no duplicate order was created.",
                503,
            )

        if attempt.attempt_status == "pending" and failed_payments:
            latest_failed = failed_payments[-1]
            _assign_gateway_payment_id_if_unowned(attempt, latest_failed.gateway_payment_id)
            attempt.gateway_method = latest_failed.method or attempt.gateway_method
            attempt.attempt_status = "failed"
            attempt.reconciliation_status = "reconciled_existing_order"
            attempt.failure_code = latest_failed.error_code or "payment_failed"
            attempt.failure_reason_sanitized = (
                latest_failed.error_description or "Payment failed at Razorpay."
            )[:300]
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_failed",
                "Payment failed at Razorpay and was not captured.",
                409,
            )

        # Resume existing created/attempted order if not paid yet
        attempt.attempt_status = "pending"
        attempt.reconciliation_status = "reconciled_existing_order"
        attempt.failure_code = None
        attempt.failure_reason_sanitized = None
        attempt.sync_active_slot()
        db.session.commit()
        return _build_order_checkout_response(
            booking=booking,
            attempt=attempt,
            checkout_cfg=checkout_cfg,
            message="Recovered existing Razorpay order cleanly.",
            resumed=True,
            reconciled=True,
        ), None

    except ValueError as exc:
        db.session.rollback()
        return None, json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return None, json_error(
            "conflict",
            "Concurrent payment state change detected during reconciliation.",
            409,
        )
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error during payment attempt reconciliation")
        return None, json_error(
            "database_error",
            "Database error occurred while reconciling payment state.",
            503,
        )


def initiate_or_resume_guest_order(
    *,
    booking_id: int,
    booking_reference: str,
    client_payload: dict | None = None,
    adapter: PaymentGatewayAdapter | None = None,
) -> tuple[dict | None, int | None, tuple | None]:
    """Two-phase Transaction A -> lock-free Razorpay create_order -> Transaction B."""
    if not is_online_payments_enabled(current_app.config):
        return (
            None,
            None,
            json_error(
                "online_payments_paused",
                "Online payments are currently paused pending gateway activation. No payment has been charged.",
                503,
            ),
        )
    gw = adapter or build_razorpay_adapter_from_config(current_app.config)
    payload = client_payload if isinstance(client_payload, dict) else {}

    # Validate gateway configuration before claiming any attempt row
    try:
        checkout_cfg = gw.get_public_checkout_config()
        if hasattr(gw, "_require_api_credentials"):
            gw._require_api_credentials()
    except GatewayConfigurationError as exc:
        return None, None, json_error(exc.code, exc.message, exc.http_status or 503)

    action = None
    claimed_attempt_id = None
    claimed_attempt_ref = None
    claimed_idempotency_key = None
    claimed_amount_paise = None
    claimed_gateway_order_id = None
    order_notes: dict[str, str] = {}

    # ------------------------------------------------------------------
    # Transaction A: Short Locks (Booking -> Payment -> payment_attempts)
    # ------------------------------------------------------------------
    try:
        booking = _lock_booking_by_reference_for_update(booking_id, booking_reference)
        if booking is None:
            db.session.rollback()
            return None, None, json_error("not_found", "Booking was not found.", 404)

        payments = lock_booking_payments_for_update(booking.id)
        outstanding_balance, expected_paise, elig_err = _validate_booking_payable_online(
            booking, payments
        )
        if elig_err is not None:
            db.session.rollback()
            return None, None, elig_err

        client_err = _validate_client_order_request(payload, outstanding_balance, expected_paise)
        if client_err is not None:
            db.session.rollback()
            return None, None, client_err

        attempts = _lock_booking_attempts_for_update(booking.id)
        active_attempt = next(
            (a for a in attempts if a.attempt_status in ACTIVE_ATTEMPT_STATUSES),
            None,
        )

        if active_attempt is not None:
            if active_attempt.attempt_status == "pending" and active_attempt.gateway_order_id:
                db.session.commit()
                return (
                    _build_order_checkout_response(
                        booking=booking,
                        attempt=active_attempt,
                        checkout_cfg=checkout_cfg,
                        message="Active Razorpay payment order retrieved.",
                        resumed=True,
                    ),
                    200,
                    None,
                )

            if (
                active_attempt.attempt_status == "reconciling"
                and active_attempt.reconciliation_status == "manual_review_required"
            ):
                db.session.rollback()
                return None, None, json_error(
                    "payment_reconciliation_required",
                    "Payment attempt requires manual staff reconciliation before any new order can be initiated.",
                    503,
                )

            if active_attempt.attempt_status == "initiating":
                stale_seconds = float(
                    current_app.config.get("RAZORPAY_HTTP_TIMEOUT_SECONDS", 10.0)
                ) + 5.0
                updated_utc = _normalize_utc(active_attempt.updated_at)
                is_stale = updated_utc is None or (utcnow() - updated_utc) >= timedelta(
                    seconds=stale_seconds
                )
                if not is_stale:
                    db.session.rollback()
                    return None, None, json_error(
                        "payment_initiation_in_progress",
                        "A payment order request is already in progress for this booking. Please wait a moment.",
                        409,
                    )

            # Ambiguous / timed-out / stale active attempt -> reconcile read-only first
            active_attempt.attempt_status = "reconciling"
            active_attempt.reconciliation_status = "pending_lookup"
            active_attempt.sync_active_slot()
            db.session.commit()

            action = "reconcile"
            claimed_attempt_id = active_attempt.id
            claimed_attempt_ref = active_attempt.attempt_reference
            claimed_gateway_order_id = active_attempt.gateway_order_id
        else:
            retry_err = _check_retry_policy_for_new_attempt(booking, attempts)
            if retry_err is not None:
                db.session.rollback()
                return None, None, retry_err

            attempt_ref = _generate_attempt_reference()
            new_attempt = PaymentAttempt(
                booking_id=booking.id,
                attempt_reference=attempt_ref,
                provider=gw.provider_name,
                idempotency_key=attempt_ref,
                amount_paise=expected_paise,
                currency=SUPPORTED_CURRENCY,
                attempt_status="initiating",
                reconciliation_status="not_needed",
                active_slot_booking_id=booking.id,
            )
            db.session.add(new_attempt)
            db.session.flush()

            claimed_attempt_id = new_attempt.id
            claimed_attempt_ref = new_attempt.attempt_reference
            claimed_idempotency_key = new_attempt.idempotency_key
            claimed_amount_paise = new_attempt.amount_paise
            order_notes = {
                "attempt_reference": attempt_ref,
                "booking_reference": booking.booking_reference,
                "branch_id": str(booking.branch_id),
            }
            db.session.commit()
            action = "create"

    except IntegrityError:
        db.session.rollback()
        return None, None, json_error(
            "payment_initiation_in_progress",
            "An active online payment attempt already exists for this booking.",
            409,
        )
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error in initiate_or_resume_guest_order Transaction A")
        return None, None, json_error(
            "database_error",
            "Could not initiate online payment attempt.",
            503,
        )

    if action == "reconcile":
        rec_body, rec_err = _reconcile_attempt_with_gateway(
            booking_id=booking_id,
            booking_reference=booking_reference,
            attempt_id=claimed_attempt_id,
            attempt_reference=claimed_attempt_ref,
            gateway_order_id=claimed_gateway_order_id,
            adapter=gw,
        )
        if rec_err is not None:
            return None, None, rec_err
        return rec_body, 200, None

    # ------------------------------------------------------------------
    # Lock-Free External Razorpay API Call (ZERO DB LOCKS HELD)
    # ------------------------------------------------------------------
    db.session.remove()
    order_result = None
    gateway_err: GatewayError | None = None
    try:
        order_result = gw.create_order(
            GatewayOrderRequest(
                booking_reference=booking_reference,
                attempt_reference=claimed_attempt_ref,
                amount_paise=claimed_amount_paise,
                currency=SUPPORTED_CURRENCY,
                idempotency_key=claimed_idempotency_key,
                notes=order_notes,
                unique_receipt=bool(current_app.config.get("RAZORPAY_USE_UNIQUE_RECEIPT", False)),
            )
        )
    except GatewayError as exc:
        gateway_err = exc

    post_tx_b_reconcile = False
    reconcile_gateway_order_id = None
    reconcile_treat_not_found_as_manual = False

    # ------------------------------------------------------------------
    # Transaction B: Short Locks (Booking -> Payment -> payment_attempts)
    # ------------------------------------------------------------------
    try:
        booking = _lock_booking_by_reference_for_update(booking_id, booking_reference)
        if booking is None:
            db.session.rollback()
            return None, None, json_error("not_found", "Booking was not found.", 404)

        payments = lock_booking_payments_for_update(booking.id)
        attempts = _lock_booking_attempts_for_update(booking.id)
        attempt = next((a for a in attempts if a.id == claimed_attempt_id), None)
        if attempt is None:
            db.session.rollback()
            return None, None, json_error("not_found", "Payment attempt was not found.", 404)

        # If an early webhook (via attempt_reference) already settled this attempt while create_order ran!
        if attempt.attempt_status == "succeeded":
            db.session.commit()
            return {
                "message": "Payment already completed via gateway webhook.",
                "booking_reference": booking.booking_reference,
                "booking_status": booking.status,
                "payment_status": "paid",
                "reconciled": True,
                "attempt": serialize_payment_attempt(attempt),
            }, 200, None

        if attempt.attempt_status == "late_after_cancellation":
            db.session.commit()
            return None, None, json_error(
                "late_payment_after_cancellation",
                "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                409,
            )

        if gateway_err is not None:
            if getattr(gateway_err, "is_duplicate_receipt", False):
                existing_oid = getattr(gateway_err, "existing_order_id", None)
                if existing_oid and not attempt.gateway_order_id:
                    attempt.gateway_order_id = existing_oid
                attempt.attempt_status = "reconciling"
                attempt.reconciliation_status = "pending_lookup"
                attempt.failure_code = "duplicate_receipt_reconciliation"
                attempt.failure_reason_sanitized = (
                    "Gateway reported duplicate receipt; reconciling existing order state."
                )
                attempt.sync_active_slot()
                db.session.commit()
                post_tx_b_reconcile = True
                reconcile_gateway_order_id = attempt.gateway_order_id
                reconcile_treat_not_found_as_manual = True
            elif (
                gateway_err.is_timeout
                or gateway_err.is_transient
                or getattr(gateway_err, "is_concurrent_conflict", False)
            ):
                attempt.attempt_status = "reconciling"
                attempt.reconciliation_status = "pending_lookup"
                attempt.failure_code = gateway_err.code
                attempt.failure_reason_sanitized = (
                    "Order creation timed out or hit transient gateway error; awaiting reconciliation."
                )
                attempt.sync_active_slot()
                db.session.commit()
                return None, None, json_error(
                    "payment_reconciliation_required",
                    "Payment gateway request timed out. Attempt is marked reconciling and will be verified before any retry.",
                    503,
                )
            else:
                # Non-transient 4xx rejection from gateway before order creation
                attempt.attempt_status = "failed"
                attempt.reconciliation_status = "not_needed"
                attempt.failure_code = gateway_err.code[:64]
                attempt.failure_reason_sanitized = gateway_err.message[:300]
                attempt.sync_active_slot()
                db.session.commit()
                return None, None, json_error(
                    gateway_err.code,
                    gateway_err.message,
                    gateway_err.http_status or 400,
                )

        if not post_tx_b_reconcile:
            # Validate returned gateway order invariants
            if (
                order_result.amount_paise != attempt.amount_paise
                or (order_result.currency or "").upper() != SUPPORTED_CURRENCY
                or (
                    order_result.receipt is not None
                    and order_result.receipt != attempt.attempt_reference
                )
            ):
                attempt.attempt_status = "reconciling"
                attempt.reconciliation_status = "manual_review_required"
                attempt.failure_code = "gateway_order_mismatch"
                attempt.failure_reason_sanitized = (
                    "Gateway order amount, currency, or receipt did not match expected attempt."
                )
                attempt.sync_active_slot()
                db.session.commit()
                return None, None, json_error(
                    "amount_mismatch",
                    "Gateway order parameters mismatch detected.",
                    502,
                )

            attempt.gateway_order_id = order_result.gateway_order_id
            if attempt.attempt_status == "initiating":
                attempt.attempt_status = "pending"
                attempt.reconciliation_status = "not_needed"

            # Drain any unmatched webhook that arrived with this gateway_order_id before Tx B committed!
            applied_webhook, _, late_webhook = _drain_unmatched_webhooks_for_attempt_locked(
                booking, payments, attempt
            )
            if applied_webhook and attempt.attempt_status == "succeeded":
                db.session.commit()
                return {
                    "message": "Payment verified via gateway webhook.",
                    "booking_reference": booking.booking_reference,
                    "booking_status": booking.status,
                    "payment_status": "paid",
                    "reconciled": True,
                    "attempt": serialize_payment_attempt(attempt),
                }, 200, None

            if applied_webhook and (late_webhook or attempt.attempt_status == "late_after_cancellation"):
                db.session.commit()
                return None, None, json_error(
                    "late_payment_after_cancellation",
                    "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                    409,
                )

            if (order_result.status or "").lower() == "paid":
                # E.g. unique_receipt:true idempotent replay of an already-paid order:
                # NEVER mark booking paid without authoritative /payments capture verification!
                attempt.attempt_status = "reconciling"
                attempt.reconciliation_status = "pending_lookup"
                attempt.sync_active_slot()
                db.session.commit()
                post_tx_b_reconcile = True
                reconcile_gateway_order_id = order_result.gateway_order_id
                reconcile_treat_not_found_as_manual = True

        if not post_tx_b_reconcile:
            if booking.status == "cancelled":
                attempt.attempt_status = "failed"
                attempt.failure_code = "booking_cancelled"
                attempt.failure_reason_sanitized = (
                    "Booking was cancelled before checkout could begin."
                )
                attempt.sync_active_slot()
                db.session.commit()
                return None, None, json_error(
                    "invalid_booking_status",
                    "Booking was cancelled while preparing payment order.",
                    409,
                )

            attempt.sync_active_slot()
            db.session.commit()
            return (
                _build_order_checkout_response(
                    booking=booking,
                    attempt=attempt,
                    checkout_cfg=checkout_cfg,
                    message="Razorpay payment order created successfully.",
                    resumed=False,
                ),
                201,
                None,
            )

    except ValueError as exc:
        db.session.rollback()
        return None, None, json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return None, None, json_error(
            "conflict",
            "Duplicate gateway order conflict detected.",
            409,
        )
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error in initiate_or_resume_guest_order Transaction B")
        return None, None, json_error(
            "database_error",
            "Could not finalize online payment order.",
            503,
        )

    if post_tx_b_reconcile:
        rec_body, rec_err = _reconcile_attempt_with_gateway(
            booking_id=booking_id,
            booking_reference=booking_reference,
            attempt_id=claimed_attempt_id,
            attempt_reference=claimed_attempt_ref,
            gateway_order_id=reconcile_gateway_order_id,
            adapter=gw,
            treat_not_found_as_manual_review=reconcile_treat_not_found_as_manual,
        )
        if rec_err is not None:
            return None, None, rec_err
        return rec_body, 200, None


def verify_guest_payment(
    *,
    booking_id: int,
    booking_reference: str,
    payload: dict,
    adapter: PaymentGatewayAdapter | None = None,
) -> tuple[dict | None, tuple | None]:
    """Verify Razorpay Checkout signature + authoritative server capture status (Two-Phase)."""
    if not is_online_payments_enabled(current_app.config):
        return (
            None,
            json_error(
                "online_payments_paused",
                "Online payments are currently paused pending gateway activation.",
                503,
            ),
        )
    gw = adapter or build_razorpay_adapter_from_config(current_app.config)

    raw_order_id = payload.get("razorpay_order_id")
    raw_payment_id = payload.get("razorpay_payment_id")
    raw_signature = payload.get("razorpay_signature")
    raw_attempt_ref = payload.get("attempt_reference")

    if not isinstance(raw_order_id, str) or not raw_order_id.strip():
        return None, json_error("validation_error", "razorpay_order_id is required.", 400)
    if not isinstance(raw_payment_id, str) or not raw_payment_id.strip():
        return None, json_error("validation_error", "razorpay_payment_id is required.", 400)
    if not isinstance(raw_signature, str) or not raw_signature.strip():
        return None, json_error("validation_error", "razorpay_signature is required.", 400)
    if raw_attempt_ref is not None and (
        not isinstance(raw_attempt_ref, str) or not raw_attempt_ref.strip()
    ):
        return None, json_error("validation_error", "attempt_reference must be a nonempty string.", 400)

    submitted_order_id = raw_order_id.strip()
    submitted_payment_id = raw_payment_id.strip()
    submitted_signature = raw_signature.strip()
    submitted_attempt_ref = raw_attempt_ref.strip() if isinstance(raw_attempt_ref, str) else None

    # ------------------------------------------------------------------
    # Transaction A: Retrieve DB-expected order ID & amount under short locks
    # ------------------------------------------------------------------
    expected_order_id = None
    expected_amount_paise = None
    attempt_id = None

    try:
        booking = _lock_booking_by_reference_for_update(booking_id, booking_reference)
        if booking is None:
            db.session.rollback()
            return None, json_error("not_found", "Booking was not found.", 404)

        payments = lock_booking_payments_for_update(booking.id)
        attempts = _lock_booking_attempts_for_update(booking.id)

        attempt = None
        if submitted_attempt_ref is not None:
            attempt = next(
                (a for a in attempts if a.attempt_reference == submitted_attempt_ref),
                None,
            )
            if attempt is not None and attempt.gateway_order_id and attempt.gateway_order_id != submitted_order_id:
                db.session.rollback()
                return None, json_error(
                    "order_mismatch",
                    "Submitted razorpay_order_id does not match the payment attempt.",
                    409,
                )
        else:
            attempt = next(
                (a for a in attempts if a.gateway_order_id == submitted_order_id),
                None,
            )

        if attempt is None:
            db.session.rollback()
            return None, json_error(
                "payment_attempt_not_found",
                "No matching payment attempt was found for this booking.",
                404,
            )

        if not attempt.gateway_order_id or attempt.gateway_order_id != submitted_order_id:
            db.session.rollback()
            return None, json_error(
                "order_mismatch",
                "Payment order does not match expected booking order.",
                409,
            )

        if attempt.attempt_status == "succeeded" and attempt.payment_id is not None:
            if attempt.gateway_payment_id and attempt.gateway_payment_id != submitted_payment_id:
                db.session.rollback()
                return None, json_error(
                    "duplicate_payment",
                    "This booking payment attempt was already settled with another payment ID.",
                    409,
                )
            linked_payment = next((p for p in payments if p.id == attempt.payment_id), None)
            db.session.commit()
            return {
                "message": "Payment already verified.",
                "booking_reference": booking.booking_reference,
                "booking_status": booking.status,
                "payment_status": "paid",
                "late_payment_review": False,
                "attempt": serialize_payment_attempt(attempt),
                "payment_id": linked_payment.id if linked_payment else attempt.payment_id,
            }, None

        if attempt.attempt_status == "late_after_cancellation":
            db.session.commit()
            return None, json_error(
                "late_payment_after_cancellation",
                "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                409,
            )

        expected_order_id = attempt.gateway_order_id
        expected_amount_paise = attempt.amount_paise
        attempt_id = attempt.id
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error in verify_guest_payment Transaction A")
        return None, json_error(
            "database_error",
            "Could not load payment attempt for verification.",
            503,
        )

    # ------------------------------------------------------------------
    # Lock-Free Signature Verification & Authoritative Razorpay Fetch
    # ------------------------------------------------------------------
    db.session.remove()

    try:
        gw.verify_checkout_signature(
            gateway_order_id=expected_order_id,
            gateway_payment_id=submitted_payment_id,
            gateway_signature=submitted_signature,
        )
    except GatewaySignatureError as exc:
        return None, json_error(exc.code, exc.message, 400)
    except GatewayConfigurationError as exc:
        return None, json_error(exc.code, exc.message, exc.http_status or 503)

    try:
        gw_payment = gw.fetch_payment_status(submitted_payment_id)
    except GatewayTimeoutError:
        try:
            booking = _lock_booking_by_reference_for_update(booking_id, booking_reference)
            if booking is not None:
                payments = lock_booking_payments_for_update(booking.id)
                attempts = _lock_booking_attempts_for_update(booking.id)
                attempt = next((a for a in attempts if a.id == attempt_id), None)
                if attempt is not None:
                    if attempt.attempt_status == "succeeded" and attempt.payment_id is not None:
                        db.session.commit()
                        return {
                            "message": "Payment already verified.",
                            "booking_reference": booking.booking_reference,
                            "booking_status": booking.status,
                            "payment_status": "paid",
                            "late_payment_review": False,
                            "attempt": serialize_payment_attempt(attempt),
                            "payment_id": attempt.payment_id,
                        }, None
                    if attempt.attempt_status == "late_after_cancellation":
                        db.session.commit()
                        return None, json_error(
                            "late_payment_after_cancellation",
                            "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                            409,
                        )
                    _assign_gateway_payment_id_if_unowned(attempt, submitted_payment_id)
                    attempt.attempt_status = "reconciling"
                    attempt.reconciliation_status = "pending_lookup"
                    attempt.failure_code = "verification_lookup_timeout"
                    attempt.failure_reason_sanitized = (
                        "Gateway payment verification lookup timed out; awaiting reconciliation."
                    )
                    attempt.sync_active_slot()
                    db.session.commit()
            else:
                db.session.rollback()
        except SQLAlchemyError:
            db.session.rollback()
            current_app.logger.exception(
                "Database error recording verification timeout state for attempt_id=%s",
                attempt_id,
            )
        return None, json_error(
            "payment_reconciliation_required",
            "Gateway payment status lookup timed out during verification; awaiting reconciliation.",
            503,
        )
    except GatewayError as exc:
        if exc.is_transient:
            try:
                booking = _lock_booking_by_reference_for_update(booking_id, booking_reference)
                if booking is not None:
                    lock_booking_payments_for_update(booking.id)
                    attempts = _lock_booking_attempts_for_update(booking.id)
                    attempt = next((a for a in attempts if a.id == attempt_id), None)
                    if attempt is not None and attempt.attempt_status not in SETTLED_ATTEMPT_STATUSES:
                        _assign_gateway_payment_id_if_unowned(attempt, submitted_payment_id)
                        attempt.attempt_status = "reconciling"
                        attempt.reconciliation_status = "pending_lookup"
                        attempt.failure_code = "verification_lookup_timeout"
                        attempt.failure_reason_sanitized = (
                            "Gateway payment verification hit transient error; awaiting reconciliation."
                        )
                        attempt.sync_active_slot()
                        db.session.commit()
                    else:
                        db.session.commit()
                else:
                    db.session.rollback()
            except SQLAlchemyError:
                db.session.rollback()
            return None, json_error(
                "payment_reconciliation_required",
                "Payment gateway temporarily unavailable during verification; awaiting reconciliation.",
                503,
            )
        return None, json_error(exc.code, exc.message, exc.http_status or 502)

    # Verify payment belongs to our expected order, currency is INR, and exact amount in paise matches
    if gw_payment.gateway_order_id != expected_order_id:
        return None, json_error(
            "order_mismatch",
            "Gateway payment does not belong to the expected Razorpay order.",
            409,
        )
    if (gw_payment.currency or "").upper() != SUPPORTED_CURRENCY:
        return None, json_error(
            "currency_mismatch",
            "Only INR payments are accepted.",
            400,
        )
    if gw_payment.amount_paise != expected_amount_paise:
        return None, json_error(
            "amount_mismatch",
            "Gateway payment amount does not match the expected booking total.",
            409,
        )

    # ------------------------------------------------------------------
    # Transaction B: Short Locks (Booking -> Payment -> payment_attempts)
    # ------------------------------------------------------------------
    try:
        booking = _lock_booking_by_reference_for_update(booking_id, booking_reference)
        if booking is None:
            db.session.rollback()
            return None, json_error("not_found", "Booking was not found.", 404)

        payments = lock_booking_payments_for_update(booking.id)
        attempts = _lock_booking_attempts_for_update(booking.id)
        attempt = next((a for a in attempts if a.id == attempt_id), None)
        if attempt is None:
            db.session.rollback()
            return None, json_error("not_found", "Payment attempt was not found.", 404)

        if attempt.attempt_status == "succeeded" and attempt.payment_id is not None:
            db.session.commit()
            return {
                "message": "Payment already verified.",
                "booking_reference": booking.booking_reference,
                "booking_status": booking.status,
                "payment_status": "paid",
                "late_payment_review": False,
                "attempt": serialize_payment_attempt(attempt),
                "payment_id": attempt.payment_id,
            }, None

        if attempt.attempt_status == "late_after_cancellation":
            db.session.commit()
            return None, json_error(
                "late_payment_after_cancellation",
                "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                409,
            )

        if gw_payment.status == "failed":
            attempt.attempt_status = "failed"
            attempt.gateway_method = gw_payment.method or attempt.gateway_method
            attempt.failure_code = gw_payment.error_code or "payment_failed"
            attempt.failure_reason_sanitized = (
                gw_payment.error_description or "Payment failed at Razorpay."
            )[:300]
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_failed",
                "Payment failed at Razorpay and was not captured.",
                409,
            )

        # Authorized-only or created payments MUST NOT count as completed/paid
        if not (gw_payment.status == "captured" and gw_payment.captured is True):
            _assign_gateway_payment_id_if_unowned(attempt, gw_payment.gateway_payment_id)
            attempt.gateway_method = gw_payment.method or attempt.gateway_method
            attempt.attempt_status = "reconciling"
            attempt.reconciliation_status = "pending_lookup"
            attempt.failure_code = "payment_not_captured"
            attempt.failure_reason_sanitized = (
                f"Gateway payment is in status {gw_payment.status!r} and awaiting capture confirmation."
            )[:300]
            attempt.sync_active_slot()
            db.session.commit()
            return None, json_error(
                "payment_not_captured",
                f"Payment is currently in status {gw_payment.status!r} and has not been captured yet.",
                409,
            )

        payment, is_late = _apply_verified_capture_locked(
            booking=booking,
            existing_payments=payments,
            attempt=attempt,
            gw_payment=gw_payment,
        )
        db.session.commit()

        if is_late:
            return None, json_error(
                "late_payment_after_cancellation",
                "Verified payment arrived after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                409,
            )

        return {
            "message": "Payment verified and booking settled successfully.",
            "booking_reference": booking.booking_reference,
            "booking_status": booking.status,
            "payment_status": "paid",
            "late_payment_review": False,
            "attempt": serialize_payment_attempt(attempt),
            "payment_id": payment.id,
        }, None

    except ValueError as exc:
        db.session.rollback()
        return None, json_error("validation_error", str(exc), 400)
    except IntegrityError:
        # Handle ultra-tight race where another concurrent verify/webhook inserted Payment just before flush
        db.session.rollback()
        existing_attempt = db.session.execute(
            db.select(PaymentAttempt).where(PaymentAttempt.id == attempt_id)
        ).scalar_one_or_none()
        if existing_attempt is not None and existing_attempt.attempt_status == "late_after_cancellation":
            return None, json_error(
                "late_payment_after_cancellation",
                "Payment was captured after booking cancellation. Booking remains cancelled and is flagged for staff review.",
                409,
            )
        if existing_attempt is not None and existing_attempt.attempt_status == "succeeded":
            booking_now = db.session.get(Booking, booking_id)
            return {
                "message": "Payment already verified.",
                "booking_reference": booking_reference,
                "booking_status": booking_now.status if booking_now else "confirmed",
                "payment_status": "paid",
                "late_payment_review": False,
                "attempt": serialize_payment_attempt(existing_attempt),
                "payment_id": existing_attempt.payment_id,
            }, None
        return None, json_error(
            "conflict",
            "Concurrent payment settlement conflict occurred; please check payment status.",
            409,
        )
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error in verify_guest_payment Transaction B")
        return None, json_error(
            "database_error",
            "Could not finalize verified payment.",
            503,
        )


def get_guest_payment_status(
    *,
    booking_id: int,
    booking_reference: str,
    reconcile: bool = False,
    adapter: PaymentGatewayAdapter | None = None,
) -> tuple[dict | None, tuple | None]:
    """Return authoritative online payment status (and optionally reconcile reconciling attempts)."""
    reconciliation_pending = False
    if reconcile:
        probe = db.session.execute(
            db.select(PaymentAttempt)
            .where(
                PaymentAttempt.booking_id == booking_id,
                PaymentAttempt.attempt_status.in_(("initiating", "reconciling", "pending")),
                db.or_(
                    PaymentAttempt.reconciliation_status.is_(None),
                    PaymentAttempt.reconciliation_status != "manual_review_required",
                ),
            )
            .order_by(PaymentAttempt.id.desc())
        ).scalar_one_or_none()
        if probe is not None:
            gw = adapter or build_razorpay_adapter_from_config(current_app.config)
            _, rec_err = _reconcile_attempt_with_gateway(
                booking_id=booking_id,
                booking_reference=booking_reference,
                attempt_id=probe.id,
                attempt_reference=probe.attempt_reference,
                gateway_order_id=probe.gateway_order_id,
                gateway_payment_id=probe.gateway_payment_id,
                adapter=gw,
                treat_not_found_as_manual_review=(
                    probe.failure_code == "duplicate_receipt_reconciliation"
                ),
                from_status_poll=True,
            )
            if rec_err is not None:
                reconciliation_pending = True

    booking = db.session.execute(
        db.select(Booking)
        .options(
            selectinload(Booking.payments),
            selectinload(Booking.payment_attempts),
        )
        .where(
            Booking.id == booking_id,
            Booking.booking_reference == booking_reference,
        )
    ).scalar_one_or_none()
    if booking is None:
        return None, json_error("not_found", "Booking was not found.", 404)

    payments = list(booking.payments or [])
    attempts = sorted(list(booking.payment_attempts or []), key=lambda a: a.id, reverse=True)
    booking_total, paid_amount, refunded_amount, outstanding_balance = compute_booking_balance(
        booking, payments
    )
    if booking_total <= ZERO_MONEY or paid_amount <= ZERO_MONEY:
        payment_status = "unpaid"
    elif outstanding_balance <= ZERO_MONEY:
        payment_status = "paid"
    else:
        payment_status = "partially_paid"

    late_payment_review = any(
        bool(p.post_cancellation)
        and bool(p.requires_investigation)
        and p.investigation_status == "late_payment_review"
        for p in payments
    )
    latest_attempt = attempts[0] if attempts else None

    return {
        "booking_reference": booking.booking_reference,
        "booking_status": booking.status,
        "currency": SUPPORTED_CURRENCY,
        "booking_total": float(booking_total),
        "paid_amount": float(paid_amount),
        "refunded_amount": float(refunded_amount),
        "outstanding_balance": float(outstanding_balance),
        "payment_status": payment_status,
        "late_payment_review": late_payment_review,
        "reconciliation_pending": reconciliation_pending
        or (latest_attempt is not None and latest_attempt.attempt_status == "reconciling"),
        "latest_attempt": serialize_payment_attempt(latest_attempt) if latest_attempt else None,
        "attempts": [serialize_payment_attempt(a) for a in attempts],
        "payments_enabled": is_online_payments_enabled(current_app.config),
        "gateway_configured": is_razorpay_gateway_configured(current_app.config),
        "gateway_environment": (
            getattr(adapter, "environment", None)
            or str(current_app.config.get("RAZORPAY_ENVIRONMENT", "test")).strip().lower()
            or "test"
        ),
        "retry_policy": _evaluate_retry_policy(booking, attempts),
    }, None


def process_razorpay_webhook(
    *,
    raw_body: bytes,
    signature: str | None,
    event_id: str | None,
    adapter: PaymentGatewayAdapter | None = None,
) -> tuple[dict | None, int | None, tuple | None]:
    """Verify signed Razorpay webhook and process idempotently under strict lock order."""
    if not is_online_payments_enabled(current_app.config):
        return (
            None,
            None,
            json_error(
                "online_payments_paused",
                "Online payments are currently paused pending gateway activation.",
                503,
            ),
        )
    gw = adapter or build_razorpay_adapter_from_config(current_app.config)

    try:
        event_data = gw.verify_and_parse_webhook(
            raw_body=raw_body,
            signature=signature,
            event_id=event_id,
        )
    except GatewayConfigurationError as exc:
        return None, None, json_error(exc.code, exc.message, exc.http_status or 503)
    except GatewaySignatureError as exc:
        status_code = 400 if exc.code == "missing_webhook_event_id" else 401
        return None, None, json_error(exc.code, exc.message, status_code)
    except GatewayError as exc:
        return None, None, json_error(exc.code, exc.message, exc.http_status or 400)

    try:
        # Step 1: Fast idempotency check for terminal webhook states only
        existing_evt = db.session.execute(
            db.select(PaymentWebhookEvent).where(
                PaymentWebhookEvent.provider == event_data.provider,
                PaymentWebhookEvent.provider_event_id == event_data.provider_event_id,
            )
        ).scalar_one_or_none()
        if existing_evt is not None and existing_evt.processing_status in (
            "processed",
            "dead_letter_investigation",
        ):
            return (
                {
                    "status": "duplicate_ignored",
                    "event_id": event_data.provider_event_id,
                    "processing_status": existing_evt.processing_status,
                },
                200,
                None,
            )

        # Step 2: Resolve candidate attempt via gateway_order_id OR fallback attempt_reference
        candidate_attempt = None
        if event_data.gateway_order_id:
            candidate_attempt = db.session.execute(
                db.select(PaymentAttempt).where(
                    PaymentAttempt.provider == event_data.provider,
                    PaymentAttempt.gateway_order_id == event_data.gateway_order_id,
                )
            ).scalar_one_or_none()
        if candidate_attempt is None and event_data.attempt_reference:
            candidate_attempt = db.session.execute(
                db.select(PaymentAttempt).where(
                    PaymentAttempt.provider == event_data.provider,
                    PaymentAttempt.attempt_reference == event_data.attempt_reference,
                )
            ).scalar_one_or_none()

        # Case A: No matching attempt exists yet -> update existing unmatched retry state or create row
        if candidate_attempt is None:
            if existing_evt is not None:
                locked_evt = db.session.execute(
                    db.select(PaymentWebhookEvent)
                    .where(
                        PaymentWebhookEvent.provider == event_data.provider,
                        PaymentWebhookEvent.provider_event_id == event_data.provider_event_id,
                    )
                    .with_for_update()
                    .execution_options(populate_existing=True)
                ).scalar_one_or_none()
                if locked_evt is not None:
                    if locked_evt.processing_status in (
                        "processed",
                        "dead_letter_investigation",
                    ):
                        db.session.commit()
                        return (
                            {
                                "status": "duplicate_ignored",
                                "event_id": event_data.provider_event_id,
                                "processing_status": locked_evt.processing_status,
                            },
                            200,
                            None,
                        )

                    next_retry_count = int(locked_evt.retry_count or 0) + 1
                    backoff_seconds = 15 * min(2 ** min(next_retry_count, 5), 32)
                    locked_evt.retry_count = next_retry_count
                    locked_evt.next_retry_at = utcnow() + timedelta(seconds=backoff_seconds)
                    locked_evt.processing_status = "unmatched_retry_pending"
                    db.session.commit()
                    return (
                        {
                            "status": "queued_unmatched",
                            "event_id": event_data.provider_event_id,
                            "processing_status": "unmatched_retry_pending",
                            "retry_count": next_retry_count,
                        },
                        200,
                        None,
                    )

            webhook_row = PaymentWebhookEvent(
                provider=event_data.provider,
                provider_event_id=event_data.provider_event_id,
                event_type=event_data.event_type,
                gateway_order_id=event_data.gateway_order_id,
                gateway_payment_id=event_data.gateway_payment_id,
                attempt_reference=event_data.attempt_reference,
                amount_paise=event_data.amount_paise,
                currency=event_data.currency,
                processing_status="unmatched_retry_pending",
                retry_count=0,
                next_retry_at=utcnow() + timedelta(seconds=15),
                verified_payload_sanitized=event_data.sanitized_payload,
            )
            db.session.add(webhook_row)
            db.session.commit()
            return (
                {
                    "status": "queued_unmatched",
                    "event_id": event_data.provider_event_id,
                    "processing_status": "unmatched_retry_pending",
                },
                200,
                None,
            )

        # Case B: Candidate attempt exists -> acquire strict lock order Booking -> Payment -> payment_attempts
        target_booking_id = candidate_attempt.booking_id
        target_attempt_id = candidate_attempt.id

        booking = db.session.execute(
            db.select(Booking)
            .where(Booking.id == target_booking_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if booking is None:
            db.session.rollback()
            return None, None, json_error("not_found", "Booking was not found.", 404)

        payments = lock_booking_payments_for_update(booking.id)
        attempts = _lock_booking_attempts_for_update(booking.id)
        attempt = next((a for a in attempts if a.id == target_attempt_id), None)
        if attempt is None:
            db.session.rollback()
            return None, None, json_error("not_found", "Payment attempt was not found.", 404)

        # Re-check deduplication under lock
        existing_evt = db.session.execute(
            db.select(PaymentWebhookEvent)
            .where(
                PaymentWebhookEvent.provider == event_data.provider,
                PaymentWebhookEvent.provider_event_id == event_data.provider_event_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if existing_evt is not None and existing_evt.processing_status in (
            "processed",
            "dead_letter_investigation",
        ):
            db.session.commit()
            return (
                {
                    "status": "duplicate_ignored",
                    "event_id": event_data.provider_event_id,
                    "processing_status": existing_evt.processing_status,
                },
                200,
                None,
            )

        webhook_row = existing_evt or PaymentWebhookEvent(
            provider=event_data.provider,
            provider_event_id=event_data.provider_event_id,
            event_type=event_data.event_type,
            gateway_order_id=event_data.gateway_order_id,
            gateway_payment_id=event_data.gateway_payment_id,
            attempt_reference=event_data.attempt_reference,
            amount_paise=event_data.amount_paise,
            currency=event_data.currency,
            processing_status="received",
            retry_count=0,
            verified_payload_sanitized=event_data.sanitized_payload,
        )
        if existing_evt is None:
            db.session.add(webhook_row)
            db.session.flush()

        # Early webhook backfill: if Transaction B hasn't persisted gateway_order_id yet
        if not attempt.gateway_order_id and event_data.gateway_order_id:
            attempt.gateway_order_id = event_data.gateway_order_id

        if event_data.event_type in ("payment.captured", "order.paid"):
            gw_payment = event_data.payment
            if gw_payment is None or not (
                gw_payment.status == "captured" and gw_payment.captured is True
            ):
                webhook_row.processing_status = "processed"
                webhook_row.processing_error_sanitized = "event_not_captured"
                webhook_row.processed_at = utcnow()
                db.session.commit()
                return {
                    "status": "acknowledged_not_captured",
                    "event_id": event_data.provider_event_id,
                }, 200, None

            try:
                payment, is_late = _apply_verified_capture_locked(
                    booking=booking,
                    existing_payments=payments,
                    attempt=attempt,
                    gw_payment=gw_payment,
                )
                webhook_row.processing_status = "processed"
                webhook_row.processed_at = utcnow()
                webhook_row.processing_error_sanitized = None
                db.session.commit()
                return (
                    {
                        "status": "late_payment_review" if is_late else "captured_settled",
                        "event_id": event_data.provider_event_id,
                        "booking_reference": booking.booking_reference,
                        "booking_status": booking.status,
                        "payment_id": payment.id,
                        "attempt_status": attempt.attempt_status,
                    },
                    200,
                    None,
                )
            except ValueError as exc:
                webhook_row.processing_status = "dead_letter_investigation"
                webhook_row.processing_error_sanitized = str(exc)[:300]
                webhook_row.processed_at = utcnow()
                db.session.commit()
                return (
                    {
                        "status": "dead_letter_investigation",
                        "event_id": event_data.provider_event_id,
                        "reason": webhook_row.processing_error_sanitized,
                    },
                    200,
                    None,
                )

        if event_data.event_type == "payment.failed":
            gw_payment = event_data.payment
            if attempt.attempt_status in SETTLED_ATTEMPT_STATUSES or any(
                p.status == "completed" and not p.post_cancellation for p in payments
            ):
                # Out-of-order protection: never overwrite captured/completed state with failed
                webhook_row.processing_status = "processed"
                webhook_row.processing_error_sanitized = "ignored_out_of_order_after_capture"
                webhook_row.processed_at = utcnow()
                db.session.commit()
                return (
                    {
                        "status": "ignored_out_of_order",
                        "event_id": event_data.provider_event_id,
                        "attempt_status": attempt.attempt_status,
                    },
                    200,
                    None,
                )

            attempt.attempt_status = "failed"
            attempt.gateway_method = gw_payment.method if gw_payment else attempt.gateway_method
            attempt.failure_code = (
                (gw_payment.error_code if gw_payment else None) or "payment_failed"
            )[:64]
            attempt.failure_reason_sanitized = (
                (gw_payment.error_description if gw_payment else None)
                or "Payment failed at gateway."
            )[:300]
            attempt.sync_active_slot()
            notify_payment_failed(
                booking,
                attempt_reference=attempt.attempt_reference,
                reason=attempt.failure_code,
            )
            webhook_row.processing_status = "processed"
            webhook_row.processed_at = utcnow()
            db.session.commit()
            return (
                {
                    "status": "payment_failed_recorded",
                    "event_id": event_data.provider_event_id,
                    "attempt_status": attempt.attempt_status,
                },
                200,
                None,
            )

        # Informational events such as payment.authorized do not count as captured
        webhook_row.processing_status = "processed"
        webhook_row.processing_error_sanitized = f"acknowledged_event_{event_data.event_type}"[:300]
        webhook_row.processed_at = utcnow()
        db.session.commit()
        return (
            {
                "status": "acknowledged",
                "event_id": event_data.provider_event_id,
                "event_type": event_data.event_type,
            },
            200,
            None,
        )

    except IntegrityError:
        db.session.rollback()
        existing_evt = db.session.execute(
            db.select(PaymentWebhookEvent).where(
                PaymentWebhookEvent.provider == event_data.provider,
                PaymentWebhookEvent.provider_event_id == event_data.provider_event_id,
            )
        ).scalar_one_or_none()
        if existing_evt is not None:
            return (
                {
                    "status": "duplicate_ignored",
                    "event_id": event_data.provider_event_id,
                    "processing_status": existing_evt.processing_status,
                },
                200,
                None,
            )
        return None, None, json_error("conflict", "Concurrent webhook processing conflict.", 409)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error in process_razorpay_webhook")
        return None, None, json_error(
            "database_error",
            "Database error occurred while processing webhook.",
            503,
        )
