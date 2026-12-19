from decimal import Decimal, InvalidOperation

import sqlalchemy as sa
from sqlalchemy import CheckConstraint, UniqueConstraint, inspect as sa_inspect, text
from sqlalchemy.orm import validates

from app.extensions import db
from app.models.base import TimestampMixin, assert_same_branch, resolve_related_instance

PAYMENT_METHODS = ("card", "upi", "cash", "bank_transfer", "wallet", "netbanking")
PAYMENT_STATUSES = ("pending", "completed", "failed", "refunded", "partially_refunded")
INVESTIGATION_STATUSES = ("late_payment_review", "resolved")


class Payment(TimestampMixin, db.Model):
    """Payment transaction recorded against a hotel booking."""

    __tablename__ = "payments"
    __table_args__ = (
        UniqueConstraint(
            "transaction_reference",
            name="uq_payments_transaction_reference",
        ),
        CheckConstraint("amount > 0", name="ck_payments_amount_positive"),
        CheckConstraint(
            "refunded_amount >= 0 AND refunded_amount <= amount",
            name="ck_payments_refunded_amount_range",
        ),
        CheckConstraint(
            "payment_method IN ('card', 'upi', 'cash', 'bank_transfer', 'wallet', 'netbanking')",
            name="ck_payments_method_valid",
        ),
        CheckConstraint(
            "status IN ('pending', 'completed', 'failed', 'refunded', 'partially_refunded')",
            name="ck_payments_status_valid",
        ),
        CheckConstraint(
            "investigation_status IS NULL OR investigation_status IN ('late_payment_review', 'resolved')",
            name="ck_payments_investigation_status_valid",
        ),
    )

    id = db.Column(db.Integer, primary_key=True)
    booking_id = db.Column(
        db.Integer,
        db.ForeignKey("bookings.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    user_id = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    amount = db.Column(db.Numeric(10, 2), nullable=False)
    currency = db.Column(db.String(3), nullable=False, default="INR", server_default="INR")
    payment_method = db.Column(db.String(30), nullable=False)
    status = db.Column(
        db.String(30),
        nullable=False,
        default="pending",
        server_default="pending",
        index=True,
    )
    transaction_reference = db.Column(db.String(100), nullable=True)
    paid_at = db.Column(db.DateTime(timezone=True), nullable=True)
    notes = db.Column(db.Text, nullable=True)
    refunded_amount = db.Column(
        db.Numeric(10, 2),
        nullable=False,
        default=Decimal("0.00"),
        server_default=text("0.00"),
    )
    refunded_at = db.Column(db.DateTime(timezone=True), nullable=True)
    refund_reason = db.Column(db.Text, nullable=True)
    post_cancellation = db.Column(
        db.Boolean,
        nullable=False,
        default=False,
        server_default=sa.false(),
    )
    requires_investigation = db.Column(
        db.Boolean,
        nullable=False,
        default=False,
        server_default=sa.false(),
        index=True,
    )
    investigation_status = db.Column(db.String(40), nullable=True)

    booking = db.relationship(
        "Booking",
        back_populates="payments",
        foreign_keys=[booking_id],
        lazy="select",
    )
    branch = db.relationship(
        "Branch",
        back_populates="payments",
        foreign_keys=[branch_id],
        lazy="select",
    )
    user = db.relationship(
        "User",
        back_populates="payments",
        foreign_keys=[user_id],
        lazy="select",
    )

    @validates("currency")
    def _normalize_currency(self, key: str, value: str) -> str:
        if value is not None:
            return value.strip().upper()
        return value

    def validate(self, session=None) -> None:
        """Validate payment attributes and ensure payment matches its booking's branch and user."""
        from app.models.booking import Booking
        from app.models.user import User

        if self.amount is None or isinstance(self.amount, bool):
            raise ValueError("Payment 'amount' must be > 0.")
        try:
            amount_dec = Decimal(str(self.amount))
        except (InvalidOperation, ValueError) as exc:
            raise ValueError("Payment 'amount' must be a valid decimal.") from exc
        if not amount_dec.is_finite() or amount_dec <= Decimal("0"):
            raise ValueError("Payment 'amount' must be > 0.")

        if self.refunded_amount is None:
            if sa_inspect(self).persistent:
                raise ValueError("Payment 'refunded_amount' cannot be None.")
            refunded_dec = Decimal("0.00")
        else:
            if isinstance(self.refunded_amount, bool):
                raise ValueError("Payment 'refunded_amount' must be a valid decimal.")
            try:
                refunded_dec = Decimal(str(self.refunded_amount))
            except (InvalidOperation, ValueError) as exc:
                raise ValueError("Payment 'refunded_amount' must be a valid decimal.") from exc
            if not refunded_dec.is_finite():
                raise ValueError("Payment 'refunded_amount' must be a finite decimal.")

        if refunded_dec < Decimal("0"):
            raise ValueError("Payment 'refunded_amount' must be >= 0.")
        if refunded_dec > amount_dec:
            raise ValueError("Payment 'refunded_amount' cannot exceed payment 'amount'.")

        currency = self.currency if self.currency is not None else "INR"
        if len(currency) != 3 or not currency.isalpha():
            raise ValueError("Payment 'currency' must be a 3-letter ISO currency code.")

        if self.payment_method not in PAYMENT_METHODS:
            raise ValueError(
                f"Invalid payment_method {self.payment_method!r}. Must be one of {PAYMENT_METHODS}."
            )

        status = self.status if self.status is not None else "pending"
        if status not in PAYMENT_STATUSES:
            raise ValueError(
                f"Invalid payment status {status!r}. Must be one of {PAYMENT_STATUSES}."
            )

        if (
            self.investigation_status is not None
            and self.investigation_status not in INVESTIGATION_STATUSES
        ):
            raise ValueError(
                f"Invalid investigation_status {self.investigation_status!r}. "
                f"Must be one of {INVESTIGATION_STATUSES}."
            )

        booking_obj = resolve_related_instance(
            self, "booking", "booking_id", Booking, session=session
        )
        if booking_obj is None:
            raise ValueError("Payment must reference a valid Booking.")

        assert_same_branch(
            self,
            booking_obj,
            "Payment and its Booking must belong to the same branch.",
            session=session,
        )

        payment_user = resolve_related_instance(self, "user", "user_id", User, session=session)
        booking_user = resolve_related_instance(
            booking_obj, "customer", "user_id", User, session=session
        )
        payment_uid = (
            payment_user.id
            if payment_user is not None and payment_user.id is not None
            else self.user_id
        )
        booking_uid = (
            booking_user.id
            if booking_user is not None and booking_user.id is not None
            else booking_obj.user_id
        )
        if payment_uid is not None and booking_uid is not None:
            if payment_uid != booking_uid:
                raise ValueError("Payment and its Booking must belong to the same user.")
        elif payment_user is not None and booking_user is not None:
            if payment_user is not booking_user:
                raise ValueError("Payment and its Booking must belong to the same user.")
        else:
            raise ValueError("Payment must reference the Booking's user.")

    def __repr__(self) -> str:
        return (
            f"<Payment id={self.id} booking_id={self.booking_id} "
            f"amount={self.amount} currency={self.currency!r} status={self.status!r}>"
        )
