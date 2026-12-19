from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy import CheckConstraint, UniqueConstraint, text

from app.extensions import db
from app.models.base import TimestampMixin


class RoomCategory(TimestampMixin, db.Model):
    """Branch-scoped room category defining capacity and baseline pricing."""

    __tablename__ = "room_categories"
    __table_args__ = (
        UniqueConstraint("branch_id", "name", name="uq_room_category_branch_name"),
        CheckConstraint(
            "base_hourly_rate IS NULL OR base_hourly_rate >= 0",
            name="ck_room_categories_hourly_rate_non_negative",
        ),
        CheckConstraint(
            "base_full_day_rate IS NULL OR base_full_day_rate >= 0",
            name="ck_room_categories_full_day_rate_non_negative",
        ),
        CheckConstraint(
            "max_occupancy >= 1",
            name="ck_room_categories_max_occupancy_positive",
        ),
        CheckConstraint(
            "min_booking_hours >= 1",
            name="ck_room_categories_min_booking_hours_positive",
        ),
    )

    id = db.Column(db.Integer, primary_key=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
    )
    name = db.Column(db.String(100), nullable=False)
    description = db.Column(db.Text, nullable=True)
    base_hourly_rate = db.Column(db.Numeric(10, 2), nullable=True)
    base_full_day_rate = db.Column(db.Numeric(10, 2), nullable=True)
    max_occupancy = db.Column(db.Integer, nullable=False, default=2, server_default=text("2"))
    min_booking_hours = db.Column(db.Integer, nullable=False, default=1, server_default=text("1"))
    is_active = db.Column(db.Boolean, nullable=False, default=True, server_default=sa.true())

    branch = db.relationship(
        "Branch",
        back_populates="room_categories",
        foreign_keys=[branch_id],
        lazy="select",
    )
    rooms = db.relationship(
        "Room",
        back_populates="category",
        foreign_keys="Room.category_id",
        lazy="select",
    )

    def validate(self, session=None) -> None:
        """Validate room category attributes before persistence."""
        if not self.name or not str(self.name).strip():
            raise ValueError("RoomCategory 'name' cannot be empty.")
        if self.base_hourly_rate is not None and Decimal(str(self.base_hourly_rate)) < 0:
            raise ValueError("RoomCategory 'base_hourly_rate' must be >= 0.")
        if self.base_full_day_rate is not None and Decimal(str(self.base_full_day_rate)) < 0:
            raise ValueError("RoomCategory 'base_full_day_rate' must be >= 0.")
        max_occ = self.max_occupancy if self.max_occupancy is not None else 2
        if max_occ < 1:
            raise ValueError("RoomCategory 'max_occupancy' must be >= 1.")
        min_hrs = self.min_booking_hours if self.min_booking_hours is not None else 1
        if min_hrs < 1:
            raise ValueError("RoomCategory 'min_booking_hours' must be >= 1.")

    def __repr__(self) -> str:
        return f"<RoomCategory id={self.id} branch_id={self.branch_id} name={self.name!r}>"
