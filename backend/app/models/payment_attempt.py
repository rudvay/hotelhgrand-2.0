from sqlalchemy import CheckConstraint, Index, UniqueConstraint, text

from app.extensions import db
from app.models.base import TimestampMixin, resolve_related_instance

PAYMENT_ATTEMPT_PROVIDERS = ("razorpay",)
PAYMENT_ATTEMPT_STATUSES = (
    "initiating",
    "pending",
    "reconciling",
    "succeeded",
    "failed",
    "late_after_cancellation",
)
ACTIVE_PAYMENT_ATTEMPT_STATUSES = ("initiating", "pending", "reconciling")
RECONCILIATION_STATUSES = (
    "not_needed",
    "pending_lookup",
    "reconciled_existing_order",
    "reconciled_not_created",
    "manual_review_required",
)


class PaymentAttempt(TimestampMixin, db.Model):
    """Individual online gateway checkout order/attempt correlated to a Booking."""

    __tablename__ = "payment_attempts"
    __table_args__ = (
        UniqueConstraint("attempt_reference", name="uq_payment_attempts_attempt_reference"),
        UniqueConstraint(
            "provider",
            "gateway_order_id",
            name="uq_payment_attempts_provider_order_id",
        ),
        UniqueConstraint(
            "provider",
            "gateway_payment_id",
            name="uq_payment_attempts_provider_payment_id",
        ),
        UniqueConstraint(
            "booking_id",
            "idempotency_key",
            name="uq_payment_attempts_booking_idempotency",
        ),
        UniqueConstraint(
            "active_slot_booking_id",
            name="uq_payment_attempts_active_slot_booking_id",
        ),
        CheckConstraint("amount_paise > 0", name="ck_payment_attempts_amount_paise_positive"),
        CheckConstraint("currency = 'INR'", name="ck_payment_attempts_currency_inr"),
        CheckConstraint(
            "attempt_status IN ('initiating', 'pending', 'reconciling', 'succeeded', 'failed', 'late_after_cancellation')",
            name="ck_payment_attempts_status_valid",
        ),
        CheckConstraint(
            "reconciliation_status IS NULL OR reconciliation_status IN ('not_needed', 'pending_lookup', 'reconciled_existing_order', 'reconciled_not_created', 'manual_review_required')",
            name="ck_payment_attempts_reconciliation_status_valid",
        ),
        Index("ix_payment_attempts_booking_status", "booking_id", "attempt_status"),
    )

    id = db.Column(db.Integer, primary_key=True)
    booking_id = db.Column(
        db.Integer,
        db.ForeignKey("bookings.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    attempt_reference = db.Column(db.String(40), nullable=False)
    provider = db.Column(
        db.String(30),
        nullable=False,
        default="razorpay",
        server_default="razorpay",
    )
    gateway_order_id = db.Column(db.String(100), nullable=True)
    gateway_payment_id = db.Column(db.String(100), nullable=True)
    idempotency_key = db.Column(db.String(80), nullable=False)
    amount_paise = db.Column(db.Integer, nullable=False)
    currency = db.Column(db.String(3), nullable=False, default="INR", server_default="INR")
    attempt_status = db.Column(
        db.String(40),
        nullable=False,
        default="initiating",
        server_default="initiating",
        index=True,
    )
    payment_id = db.Column(
        db.Integer,
        db.ForeignKey("payments.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    reconciliation_status = db.Column(db.String(50), nullable=True)
    gateway_method = db.Column(db.String(30), nullable=True)
    failure_code = db.Column(db.String(64), nullable=True)
    failure_reason_sanitized = db.Column(db.String(300), nullable=True)
    last_reconciled_at = db.Column(db.DateTime(timezone=True), nullable=True)
    expires_at = db.Column(db.DateTime(timezone=True), nullable=True)
    active_slot_booking_id = db.Column(db.Integer, nullable=True)

    booking = db.relationship(
        "Booking",
        back_populates="payment_attempts",
        foreign_keys=[booking_id],
        lazy="select",
    )
    payment = db.relationship(
        "Payment",
        foreign_keys=[payment_id],
        lazy="select",
    )

    def sync_active_slot(self) -> None:
        """Keep active_slot_booking_id aligned with attempt_status for cross-DB uniqueness."""
        status = self.attempt_status if self.attempt_status is not None else "initiating"
        if status in ACTIVE_PAYMENT_ATTEMPT_STATUSES and self.booking_id is not None:
            self.active_slot_booking_id = self.booking_id
        else:
            self.active_slot_booking_id = None

    def validate(self, session=None) -> None:
        """Validate payment attempt invariants and maintain active slot ownership."""
        from app.models.booking import Booking
        from app.models.payment import Payment

        if not self.attempt_reference or not str(self.attempt_reference).strip():
            raise ValueError("PaymentAttempt 'attempt_reference' is required.")
        if len(str(self.attempt_reference).strip()) > 40:
            raise ValueError("PaymentAttempt 'attempt_reference' must not exceed 40 characters.")

        provider = self.provider if self.provider is not None else "razorpay"
        if provider not in PAYMENT_ATTEMPT_PROVIDERS:
            raise ValueError(
                f"Invalid PaymentAttempt provider {provider!r}. Must be one of {PAYMENT_ATTEMPT_PROVIDERS}."
            )

        if not self.idempotency_key or not str(self.idempotency_key).strip():
            raise ValueError("PaymentAttempt 'idempotency_key' is required.")

        if (
            self.amount_paise is None
            or isinstance(self.amount_paise, bool)
            or not isinstance(self.amount_paise, int)
            or self.amount_paise <= 0
        ):
            raise ValueError("PaymentAttempt 'amount_paise' must be a positive integer.")

        currency = self.currency.strip().upper() if isinstance(self.currency, str) else self.currency
        self.currency = currency or "INR"
        if self.currency != "INR":
            raise ValueError("PaymentAttempt 'currency' must be 'INR'.")

        status = self.attempt_status if self.attempt_status is not None else "initiating"
        if status not in PAYMENT_ATTEMPT_STATUSES:
            raise ValueError(
                f"Invalid attempt_status {status!r}. Must be one of {PAYMENT_ATTEMPT_STATUSES}."
            )

        if (
            self.reconciliation_status is not None
            and self.reconciliation_status not in RECONCILIATION_STATUSES
        ):
            raise ValueError(
                f"Invalid reconciliation_status {self.reconciliation_status!r}."
            )

        booking_obj = resolve_related_instance(self, "booking", "booking_id", Booking, session=session)
        if booking_obj is None:
            raise ValueError("PaymentAttempt must reference a valid Booking.")

        resolved_booking_id = booking_obj.id if booking_obj.id is not None else self.booking_id
        if status in ACTIVE_PAYMENT_ATTEMPT_STATUSES:
            self.active_slot_booking_id = resolved_booking_id
        else:
            self.active_slot_booking_id = None

        payment_obj = resolve_related_instance(self, "payment", "payment_id", Payment, session=session)
        if payment_obj is not None:
            payment_booking_id = payment_obj.booking_id
            if (
                payment_booking_id is not None
                and resolved_booking_id is not None
                and payment_booking_id != resolved_booking_id
            ):
                raise ValueError("PaymentAttempt payment_id must belong to the same booking.")

    def __repr__(self) -> str:
        return (
            f"<PaymentAttempt id={self.id} ref={self.attempt_reference!r} "
            f"booking_id={self.booking_id} status={self.attempt_status!r}>"
        )
