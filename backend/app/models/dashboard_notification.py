import sqlalchemy as sa
from sqlalchemy import CheckConstraint, Index, UniqueConstraint

from app.extensions import db
from app.models.base import TimestampMixin, assert_same_branch, resolve_related_instance

NOTIFICATION_TYPES = (
    "guest_booking_confirmed",
    "booking_created",
    "booking_cancelled",
    "booking_checked_in",
    "booking_checked_out",
    "payment_succeeded",
    "payment_failed",
    "room_unavailable",
    "maintenance_reported",
    "late_payment_after_cancellation",
    "partially_paid_no_show_review",
)


class DashboardNotification(TimestampMixin, db.Model):
    """Persistent branch-scoped in-dashboard notification for staff operations."""

    __tablename__ = "dashboard_notifications"
    __table_args__ = (
        UniqueConstraint("event_key", name="uq_dashboard_notifications_event_key"),
        CheckConstraint(
            "notification_type IN ('guest_booking_confirmed', 'booking_created', 'booking_cancelled', "
            "'booking_checked_in', 'booking_checked_out', 'payment_succeeded', 'payment_failed', "
            "'room_unavailable', 'maintenance_reported', 'late_payment_after_cancellation', "
            "'partially_paid_no_show_review')",
            name="ck_dashboard_notifications_type_valid",
        ),
        Index(
            "ix_dashboard_notifications_booking_id",
            "booking_id",
        ),
        Index(
            "ix_dashboard_notifications_room_id",
            "room_id",
        ),
        Index(
            "ix_dashboard_notifications_branch_read_created",
            "branch_id",
            "is_read",
            "created_at",
        ),
        Index(
            "ix_dashboard_notifications_read_created",
            "is_read",
            "created_at",
        ),
    )

    id = db.Column(db.Integer, primary_key=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    booking_id = db.Column(
        db.Integer,
        db.ForeignKey("bookings.id", ondelete="RESTRICT"),
        nullable=True,
    )
    room_id = db.Column(
        db.Integer,
        db.ForeignKey("rooms.id", ondelete="SET NULL"),
        nullable=True,
    )
    payment_id = db.Column(
        db.Integer,
        db.ForeignKey("payments.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    event_key = db.Column(db.String(120), nullable=False)
    notification_type = db.Column(
        db.String(50),
        nullable=False,
        default="guest_booking_confirmed",
        server_default="guest_booking_confirmed",
    )
    title = db.Column(db.String(160), nullable=False)
    message = db.Column(db.String(500), nullable=False)
    is_read = db.Column(
        db.Boolean,
        nullable=False,
        default=False,
        server_default=sa.false(),
        index=True,
    )
    read_at = db.Column(db.DateTime(timezone=True), nullable=True)
    read_by_user_id = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    branch = db.relationship(
        "Branch",
        back_populates="notifications",
        foreign_keys=[branch_id],
        lazy="select",
    )
    booking = db.relationship(
        "Booking",
        back_populates="notifications",
        foreign_keys=[booking_id],
        lazy="select",
    )
    room = db.relationship(
        "Room",
        foreign_keys=[room_id],
        lazy="select",
    )
    payment = db.relationship(
        "Payment",
        foreign_keys=[payment_id],
        lazy="select",
    )
    read_by_user = db.relationship(
        "User",
        foreign_keys=[read_by_user_id],
        lazy="select",
    )

    def validate(self, session=None) -> None:
        """Validate notification type, text bounds, and same-branch ownership."""
        from app.models.booking import Booking
        from app.models.payment import Payment
        from app.models.room import Room

        n_type = (
            self.notification_type
            if self.notification_type is not None
            else "guest_booking_confirmed"
        )
        if n_type not in NOTIFICATION_TYPES:
            raise ValueError(
                f"Invalid notification_type {n_type!r}. Must be one of {NOTIFICATION_TYPES}."
            )

        if not self.title or not str(self.title).strip():
            raise ValueError("DashboardNotification 'title' cannot be empty.")
        if not self.message or not str(self.message).strip():
            raise ValueError("DashboardNotification 'message' cannot be empty.")

        booking_obj = None
        if self.booking_id is not None or self.booking is not None:
            booking_obj = resolve_related_instance(
                self, "booking", "booking_id", Booking, session=session
            )
            if booking_obj is None:
                raise ValueError("DashboardNotification must reference a valid Booking.")
            assert_same_branch(
                self,
                booking_obj,
                "DashboardNotification and its Booking must belong to the same branch.",
                session=session,
            )

        room_obj = None
        if self.room_id is not None or self.room is not None:
            room_obj = resolve_related_instance(self, "room", "room_id", Room, session=session)
            if room_obj is None:
                raise ValueError("DashboardNotification must reference a valid Room.")
            assert_same_branch(
                self,
                room_obj,
                "DashboardNotification and its Room must belong to the same branch.",
                session=session,
            )

        if booking_obj is None and room_obj is None:
            raise ValueError("DashboardNotification must reference a Booking or a Room.")

        booking_pk = (
            booking_obj.id if booking_obj is not None and booking_obj.id is not None else self.booking_id
        )
        if not self.event_key or not str(self.event_key).strip():
            if n_type == "guest_booking_confirmed" and booking_pk is not None:
                self.event_key = f"guest_booking_confirmed:{booking_pk}"
            else:
                raise ValueError("DashboardNotification 'event_key' cannot be empty.")
        else:
            self.event_key = str(self.event_key).strip()

        payment_obj = resolve_related_instance(self, "payment", "payment_id", Payment, session=session)
        if payment_obj is not None and booking_pk is not None and payment_obj.booking_id != booking_pk:
            raise ValueError("DashboardNotification payment_id must belong to the same booking.")

    def __repr__(self) -> str:
        return (
            f"<DashboardNotification id={self.id} branch_id={self.branch_id} "
            f"booking_id={self.booking_id} is_read={self.is_read}>"
        )
