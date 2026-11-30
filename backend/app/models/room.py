from sqlalchemy import CheckConstraint, UniqueConstraint, text

from app.extensions import db
from app.models.base import TimestampMixin, assert_same_branch, resolve_related_instance

ROOM_STATUSES = ("available", "occupied", "maintenance", "out_of_service")


class Room(TimestampMixin, db.Model):
    """Physical hotel room belonging to a branch and a branch-matched room category."""

    __tablename__ = "rooms"
    __table_args__ = (
        UniqueConstraint("branch_id", "room_number", name="uq_room_branch_number"),
        CheckConstraint(
            "status IN ('available', 'occupied', 'maintenance', 'out_of_service')",
            name="ck_rooms_status_valid",
        ),
    )

    id = db.Column(db.Integer, primary_key=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
    )
    category_id = db.Column(
        db.Integer,
        db.ForeignKey("room_categories.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    room_number = db.Column(db.String(20), nullable=False)
    floor = db.Column(db.Integer, nullable=True)
    status = db.Column(
        db.String(30),
        nullable=False,
        default="available",
        server_default="available",
        index=True,
    )
    is_active = db.Column(db.Boolean, nullable=False, default=True, server_default=text("1"))
    notes = db.Column(db.Text, nullable=True)

    branch = db.relationship(
        "Branch",
        back_populates="rooms",
        foreign_keys=[branch_id],
        lazy="select",
    )
    category = db.relationship(
        "RoomCategory",
        back_populates="rooms",
        foreign_keys=[category_id],
        lazy="select",
    )
    bookings = db.relationship(
        "Booking",
        back_populates="room",
        foreign_keys="Booking.room_id",
        lazy="select",
    )

    def validate(self, session=None) -> None:
        """Validate room fields and ensure room and category share the same branch."""
        from app.models.room_category import RoomCategory

        if not self.room_number or not str(self.room_number).strip():
            raise ValueError("Room 'room_number' cannot be empty.")

        status = self.status if self.status is not None else "available"
        if status not in ROOM_STATUSES:
            raise ValueError(f"Invalid room status {status!r}. Must be one of {ROOM_STATUSES}.")

        category_obj = resolve_related_instance(
            self, "category", "category_id", RoomCategory, session=session
        )
        if category_obj is None:
            raise ValueError("Room must reference a valid RoomCategory.")

        assert_same_branch(
            self,
            category_obj,
            "Room and its RoomCategory must belong to the same branch.",
            session=session,
        )

    def __repr__(self) -> str:
        return f"<Room id={self.id} branch_id={self.branch_id} room_number={self.room_number!r}>"
