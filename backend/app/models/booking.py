from decimal import Decimal

from sqlalchemy import CheckConstraint, Index, inspect as sa_inspect, text

from app.extensions import db
from app.models.base import (
    TimestampMixin,
    assert_same_branch,
    ensure_utc,
    resolve_related_instance,
)

BOOKING_TYPES = ("hourly", "full_day")
BOOKING_SOURCES = ("online", "offline", "walk_in")
BOOKING_STATUSES = (
    "pending",
    "confirmed",
    "checked_in",
    "checked_out",
    "cancelled",
    "no_show",
)
CANCELLATION_INITIATORS = ("customer", "manager", "owner", "system")


class Booking(TimestampMixin, db.Model):
    """Hourly or full-day room booking with historical pricing snapshots.

    Pricing Snapshot Semantics:
        ``unit_rate`` and ``total_amount`` capture the agreed price at the time
        the booking is created/confirmed. Subsequent updates to
        ``RoomCategory.base_hourly_rate`` or ``RoomCategory.base_full_day_rate``
        must never retroactively mutate existing booking records.

    Duration Semantics:
        ``duration_units`` represents the number of hours when
        ``booking_type == 'hourly'``, or the number of days when
        ``booking_type == 'full_day'``.
    """

    __tablename__ = "bookings"
    __table_args__ = (
        CheckConstraint(
            "booking_type IN ('hourly', 'full_day')",
            name="ck_bookings_type_valid",
        ),
        CheckConstraint(
            "booking_source IN ('online', 'offline', 'walk_in')",
            name="ck_bookings_source_valid",
        ),
        CheckConstraint(
            "status IN ('pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show')",
            name="ck_bookings_status_valid",
        ),
        CheckConstraint(
            "check_out_at > check_in_at",
            name="ck_bookings_checkout_after_checkin",
        ),
        CheckConstraint(
            "guest_count >= 1",
            name="ck_bookings_guest_count_positive",
        ),
        CheckConstraint(
            "duration_units >= 1",
            name="ck_bookings_duration_units_positive",
        ),
        CheckConstraint(
            "unit_rate >= 0",
            name="ck_bookings_unit_rate_non_negative",
        ),
        CheckConstraint(
            "total_amount >= 0",
            name="ck_bookings_total_amount_non_negative",
        ),
        Index("ix_bookings_room_schedule", "room_id", "check_in_at", "check_out_at"),
        Index("ix_bookings_branch_status", "branch_id", "status"),
    )

    id = db.Column(db.Integer, primary_key=True)
    booking_reference = db.Column(db.String(32), nullable=False, unique=True, index=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
    )
    room_id = db.Column(
        db.Integer,
        db.ForeignKey("rooms.id", ondelete="RESTRICT"),
        nullable=False,
    )
    user_id = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    booking_type = db.Column(db.String(20), nullable=False)
    booking_source = db.Column(
        db.String(20),
        nullable=False,
        default="online",
        server_default="online",
        index=True,
    )
    status = db.Column(
        db.String(30),
        nullable=False,
        default="pending",
        server_default="pending",
        index=True,
    )
    check_in_at = db.Column(db.DateTime(timezone=True), nullable=False)
    check_out_at = db.Column(db.DateTime(timezone=True), nullable=False)
    actual_check_in_at = db.Column(db.DateTime(timezone=True), nullable=True)
    actual_check_out_at = db.Column(db.DateTime(timezone=True), nullable=True)
    guest_count = db.Column(db.Integer, nullable=False, default=1, server_default=text("1"))
    duration_units = db.Column(
        db.Integer,
        nullable=False,
        comment="Hours for 'hourly' bookings; days for 'full_day' bookings.",
    )
    unit_rate = db.Column(
        db.Numeric(10, 2),
        nullable=False,
        comment="Snapshot of the agreed hourly, full-day, or package base rate at booking time.",
    )
    total_amount = db.Column(
        db.Numeric(10, 2),
        nullable=False,
        comment="Snapshot of the agreed total booking amount at booking time.",
    )
    pricing_rule_id = db.Column(
        db.Integer,
        db.ForeignKey("branch_pricing_rules.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    pricing_mode = db.Column(
        db.String(24),
        nullable=False,
        default="hourly",
        server_default="hourly",
    )
    base_package_price = db.Column(db.Numeric(10, 2), nullable=True)
    extra_person_count = db.Column(
        db.Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    extra_person_fee_total = db.Column(
        db.Numeric(10, 2),
        nullable=False,
        default=Decimal("0.00"),
        server_default=text("0.00"),
    )
    pricing_snapshot = db.Column(db.JSON, nullable=True)
    special_requests = db.Column(db.Text, nullable=True)
    cancellation_reason = db.Column(db.Text, nullable=True)
    cancelled_by = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    cancelled_at = db.Column(db.DateTime(timezone=True), nullable=True)
    cancellation_initiator = db.Column(db.String(20), nullable=True, index=True)
    cancellation_source = db.Column(db.String(40), nullable=True, index=True)
    guest_name = db.Column(db.String(120), nullable=True)
    guest_email = db.Column(db.String(255), nullable=True)
    guest_phone = db.Column(db.String(20), nullable=True)

    branch = db.relationship(
        "Branch",
        back_populates="bookings",
        foreign_keys=[branch_id],
        lazy="select",
    )
    room = db.relationship(
        "Room",
        back_populates="bookings",
        foreign_keys=[room_id],
        lazy="select",
    )
    customer = db.relationship(
        "User",
        back_populates="bookings",
        foreign_keys=[user_id],
        lazy="select",
    )
    cancelled_by_user = db.relationship(
        "User",
        foreign_keys=[cancelled_by],
        lazy="select",
    )
    payments = db.relationship(
        "Payment",
        back_populates="booking",
        foreign_keys="Payment.booking_id",
        lazy="select",
    )
    payment_attempts = db.relationship(
        "PaymentAttempt",
        back_populates="booking",
        foreign_keys="PaymentAttempt.booking_id",
        lazy="select",
    )
    notifications = db.relationship(
        "DashboardNotification",
        back_populates="booking",
        foreign_keys="DashboardNotification.booking_id",
        lazy="select",
    )
    idempotency_record = db.relationship(
        "BookingIdempotencyRecord",
        back_populates="booking",
        foreign_keys="BookingIdempotencyRecord.booking_id",
        uselist=False,
        lazy="select",
    )

    def validate(self, session=None) -> None:
        """Validate booking constraints and ensure booking and room share the same branch."""
        from app.models.room import Room

        if not self.booking_reference or not str(self.booking_reference).strip():
            raise ValueError("Booking 'booking_reference' cannot be empty.")

        if self.booking_type not in BOOKING_TYPES:
            raise ValueError(
                f"Invalid booking_type {self.booking_type!r}. Must be one of {BOOKING_TYPES}."
            )

        if self.booking_source is None and sa_inspect(self).persistent:
            raise ValueError("Booking 'booking_source' cannot be None.")
        booking_source = self.booking_source if self.booking_source is not None else "online"
        if booking_source not in BOOKING_SOURCES:
            raise ValueError(
                f"Invalid booking_source {booking_source!r}. Must be one of {BOOKING_SOURCES}."
            )

        status = self.status if self.status is not None else "pending"
        if status not in BOOKING_STATUSES:
            raise ValueError(
                f"Invalid booking status {status!r}. Must be one of {BOOKING_STATUSES}."
            )

        if self.cancellation_initiator is not None and self.cancellation_initiator not in CANCELLATION_INITIATORS:
            raise ValueError(
                f"Invalid cancellation_initiator {self.cancellation_initiator!r}. "
                f"Must be one of {CANCELLATION_INITIATORS}."
            )

        if self.check_in_at is None or self.check_out_at is None:
            raise ValueError("Booking 'check_in_at' and 'check_out_at' are required.")
        ci_utc = ensure_utc(self.check_in_at)
        co_utc = ensure_utc(self.check_out_at)
        if co_utc <= ci_utc:
            raise ValueError("Booking 'check_out_at' must be after 'check_in_at'.")

        guest_count = self.guest_count if self.guest_count is not None else 1
        if guest_count < 1:
            raise ValueError("Booking 'guest_count' must be >= 1.")

        if self.duration_units is None or self.duration_units < 1:
            raise ValueError("Booking 'duration_units' must be >= 1.")

        if self.unit_rate is None or Decimal(str(self.unit_rate)) < 0:
            raise ValueError("Booking 'unit_rate' must be >= 0.")
        if self.total_amount is None or Decimal(str(self.total_amount)) < 0:
            raise ValueError("Booking 'total_amount' must be >= 0.")

        room_obj = resolve_related_instance(self, "room", "room_id", Room, session=session)
        if room_obj is None:
            raise ValueError("Booking must reference a valid Room.")

        assert_same_branch(
            self,
            room_obj,
            "Booking and its Room must belong to the same branch.",
            session=session,
        )

    def __repr__(self) -> str:
        return (
            f"<Booking id={self.id} ref={self.booking_reference!r} "
            f"type={self.booking_type!r} status={self.status!r}>"
        )
