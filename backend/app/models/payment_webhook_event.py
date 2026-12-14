from sqlalchemy import CheckConstraint, Index, UniqueConstraint, text

from app.extensions import db
from app.models.base import TimestampMixin

WEBHOOK_PROCESSING_STATUSES = (
    "received",
    "processed",
    "unmatched_retry_pending",
    "dead_letter_investigation",
)


class PaymentWebhookEvent(TimestampMixin, db.Model):
    """Deduplicated and sanitized inbound payment gateway webhook delivery log."""

    __tablename__ = "payment_webhook_events"
    __table_args__ = (
        UniqueConstraint(
            "provider",
            "provider_event_id",
            name="uq_payment_webhook_events_provider_event",
        ),
        CheckConstraint(
            "processing_status IN ('received', 'processed', 'unmatched_retry_pending', 'dead_letter_investigation')",
            name="ck_payment_webhook_events_status_valid",
        ),
        CheckConstraint(
            "retry_count >= 0",
            name="ck_payment_webhook_events_retry_count_non_negative",
        ),
        Index(
            "ix_payment_webhook_events_status_next_retry",
            "processing_status",
            "next_retry_at",
        ),
    )

    id = db.Column(db.Integer, primary_key=True)
    provider = db.Column(db.String(30), nullable=False)
    provider_event_id = db.Column(db.String(120), nullable=False)
    event_type = db.Column(db.String(80), nullable=False)
    gateway_order_id = db.Column(db.String(100), nullable=True, index=True)
    gateway_payment_id = db.Column(db.String(100), nullable=True, index=True)
    attempt_reference = db.Column(db.String(40), nullable=True, index=True)
    amount_paise = db.Column(db.Integer, nullable=True)
    currency = db.Column(db.String(3), nullable=True)
    processing_status = db.Column(
        db.String(40),
        nullable=False,
        default="received",
        server_default="received",
        index=True,
    )
    retry_count = db.Column(
        db.Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    next_retry_at = db.Column(db.DateTime(timezone=True), nullable=True)
    verified_payload_sanitized = db.Column(db.JSON, nullable=False)
    processing_error_sanitized = db.Column(db.String(300), nullable=True)
    processed_at = db.Column(db.DateTime(timezone=True), nullable=True)

    def validate(self, session=None) -> None:
        """Validate webhook event attributes."""
        if not self.provider or not str(self.provider).strip():
            raise ValueError("PaymentWebhookEvent 'provider' is required.")
        if not self.provider_event_id or not str(self.provider_event_id).strip():
            raise ValueError("PaymentWebhookEvent 'provider_event_id' is required.")
        if not self.event_type or not str(self.event_type).strip():
            raise ValueError("PaymentWebhookEvent 'event_type' is required.")

        status = self.processing_status if self.processing_status is not None else "received"
        if status not in WEBHOOK_PROCESSING_STATUSES:
            raise ValueError(
                f"Invalid webhook processing_status {status!r}. Must be one of {WEBHOOK_PROCESSING_STATUSES}."
            )

        retry_count = self.retry_count if self.retry_count is not None else 0
        if isinstance(retry_count, bool) or not isinstance(retry_count, int) or retry_count < 0:
            raise ValueError("PaymentWebhookEvent 'retry_count' must be >= 0.")

        if self.amount_paise is not None and (
            isinstance(self.amount_paise, bool)
            or not isinstance(self.amount_paise, int)
            or self.amount_paise < 0
        ):
            raise ValueError("PaymentWebhookEvent 'amount_paise' must be a non-negative integer.")

        if self.currency is not None:
            cleaned_currency = str(self.currency).strip().upper()
            if len(cleaned_currency) != 3 or not cleaned_currency.isalpha():
                raise ValueError("PaymentWebhookEvent 'currency' must be a 3-letter ISO code.")
            self.currency = cleaned_currency

        if self.verified_payload_sanitized is None or not isinstance(
            self.verified_payload_sanitized, (dict, list)
        ):
            raise ValueError("PaymentWebhookEvent 'verified_payload_sanitized' must be JSON data.")

    def __repr__(self) -> str:
        return (
            f"<PaymentWebhookEvent id={self.id} provider={self.provider!r} "
            f"event_id={self.provider_event_id!r} status={self.processing_status!r}>"
        )
