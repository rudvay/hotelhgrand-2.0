import re

from sqlalchemy import CheckConstraint, Index

from app.extensions import db
from app.models.base import TimestampMixin, resolve_related_instance

_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")


class BookingIdempotencyRecord(TimestampMixin, db.Model):
    """Permanent idempotency tombstone mapping a client UUID v4 key to one guest booking.

    Stores only non-PII protocol metadata (idempotency_key, SHA-256 request_hash,
    booking_id, and the original guest_token expiration boundary). Never stores
    plaintext guest tokens or guest contact PII.
    """

    __tablename__ = "booking_idempotency_records"
    __table_args__ = (
        CheckConstraint(
            "LENGTH(request_hash) = 64",
            name="ck_booking_idempotency_records_hash_len",
        ),
        Index("ix_booking_idempotency_records_created_at", "created_at"),
    )

    id = db.Column(db.Integer, primary_key=True)
    idempotency_key = db.Column(db.String(64), nullable=False, unique=True)
    request_hash = db.Column(db.String(64), nullable=False)
    booking_id = db.Column(
        db.Integer,
        db.ForeignKey("bookings.id", ondelete="RESTRICT"),
        nullable=False,
        unique=True,
    )
    token_expires_at = db.Column(db.DateTime(timezone=True), nullable=False)

    booking = db.relationship(
        "Booking",
        back_populates="idempotency_record",
        foreign_keys=[booking_id],
        lazy="select",
    )

    def validate(self, session=None) -> None:
        """Validate UUID key format bounds, SHA-256 hash, token expiry, and booking link."""
        from app.models.booking import Booking

        if not self.idempotency_key or not str(self.idempotency_key).strip():
            raise ValueError("BookingIdempotencyRecord 'idempotency_key' cannot be empty.")
        self.idempotency_key = str(self.idempotency_key).strip().lower()
        if len(self.idempotency_key) > 64:
            raise ValueError("BookingIdempotencyRecord 'idempotency_key' must not exceed 64 characters.")

        if not isinstance(self.request_hash, str) or not _SHA256_HEX_RE.match(self.request_hash):
            raise ValueError("BookingIdempotencyRecord 'request_hash' must be a 64-character lowercase hex SHA-256 digest.")

        if self.token_expires_at is None:
            raise ValueError("BookingIdempotencyRecord 'token_expires_at' is required.")

        booking_obj = resolve_related_instance(
            self, "booking", "booking_id", Booking, session=session
        )
        if booking_obj is None:
            raise ValueError("BookingIdempotencyRecord must reference a valid Booking.")

    def __repr__(self) -> str:
        return (
            f"<BookingIdempotencyRecord id={self.id} "
            f"booking_id={self.booking_id} key={self.idempotency_key!r}>"
        )
