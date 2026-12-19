from decimal import Decimal, InvalidOperation

import sqlalchemy as sa
from sqlalchemy import CheckConstraint, UniqueConstraint
from sqlalchemy.orm import validates
from sqlalchemy.types import TypeDecorator

from app.extensions import db
from app.models.base import TimestampMixin, assert_same_branch, resolve_related_instance

ROOM_STATUSES = ("available", "occupied", "cleaning", "maintenance", "out_of_service")
MAX_AMENITIES_COUNT = 30
MAX_AMENITY_LENGTH = 50


class _AmenitiesJSON(TypeDecorator):
    """JSON column type that resolves SQL NULLs to an empty list."""

    impl = db.JSON
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return []
        return list(value)

    def process_result_value(self, value, dialect):
        if value is None:
            return []
        return list(value)


def normalize_amenities(raw_amenities) -> list[str]:
    """Validate, trim, and case-insensitively deduplicate room amenities."""
    if raw_amenities is None:
        return []
    if not isinstance(raw_amenities, list):
        raise ValueError("Room 'amenities' must be a list of strings.")

    normalized: list[str] = []
    seen_lower: set[str] = set()
    for item in raw_amenities:
        if not isinstance(item, str):
            raise ValueError("Room 'amenities' entries must be strings.")
        cleaned = item.strip()
        if not cleaned:
            raise ValueError("Room 'amenities' cannot contain empty strings.")
        if len(cleaned) > MAX_AMENITY_LENGTH:
            raise ValueError(
                f"Each amenity must not exceed {MAX_AMENITY_LENGTH} characters."
            )
        lowered = cleaned.lower()
        if lowered not in seen_lower:
            seen_lower.add(lowered)
            normalized.append(cleaned)

    if len(normalized) > MAX_AMENITIES_COUNT:
        raise ValueError(
            f"Room 'amenities' cannot exceed {MAX_AMENITIES_COUNT} items."
        )
    return normalized


def _validate_optional_rate(value, field_name: str) -> None:
    if value is None:
        return
    if isinstance(value, bool):
        raise ValueError(f"Room '{field_name}' must be a non-negative number.")
    try:
        dec = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"Room '{field_name}' must be a valid decimal amount.") from exc
    if not dec.is_finite() or dec < Decimal("0"):
        raise ValueError(f"Room '{field_name}' must be >= 0.")


def _validate_optional_positive_int(value, field_name: str) -> None:
    if value is None:
        return
    if isinstance(value, bool):
        raise ValueError(f"Room '{field_name}' must be an integer.")
    if isinstance(value, float) and not value.is_integer():
        raise ValueError(f"Room '{field_name}' must be an integer.")
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Room '{field_name}' must be an integer.") from exc
    if parsed < 1:
        raise ValueError(f"Room '{field_name}' must be >= 1.")


class Room(TimestampMixin, db.Model):
    """Physical hotel room belonging to a branch and a branch-matched room category."""

    __tablename__ = "rooms"
    __table_args__ = (
        UniqueConstraint("branch_id", "room_number", name="uq_room_branch_number"),
        CheckConstraint(
            "status IN ('available', 'occupied', 'cleaning', 'maintenance', 'out_of_service')",
            name="ck_rooms_status_valid",
        ),
        CheckConstraint(
            "hourly_rate IS NULL OR hourly_rate >= 0",
            name="ck_rooms_hourly_rate_non_negative",
        ),
        CheckConstraint(
            "full_day_rate IS NULL OR full_day_rate >= 0",
            name="ck_rooms_full_day_rate_non_negative",
        ),
        CheckConstraint(
            "min_booking_hours IS NULL OR min_booking_hours >= 1",
            name="ck_rooms_min_booking_hours_positive",
        ),
        CheckConstraint(
            "max_occupancy IS NULL OR max_occupancy >= 1",
            name="ck_rooms_max_occupancy_positive",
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
    is_active = db.Column(db.Boolean, nullable=False, default=True, server_default=sa.true())
    is_ac = db.Column(db.Boolean, nullable=False, default=True, server_default=sa.true())
    amenities = db.Column(_AmenitiesJSON, nullable=True, default=list)
    hourly_rate = db.Column(db.Numeric(10, 2), nullable=True)
    full_day_rate = db.Column(db.Numeric(10, 2), nullable=True)
    min_booking_hours = db.Column(db.Integer, nullable=True)
    max_occupancy = db.Column(db.Integer, nullable=True)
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

    @validates("amenities")
    def _validate_amenities_field(self, key: str, value) -> list[str]:
        return normalize_amenities(value)

    @property
    def effective_hourly_rate(self) -> Decimal | None:
        """Return room-level hourly rate override or inherit category base_hourly_rate."""
        rate = self.hourly_rate
        if rate is None and self.category is not None:
            rate = self.category.base_hourly_rate
        if rate is None:
            return None
        return Decimal(str(rate)).quantize(Decimal("0.01"))

    @property
    def effective_full_day_rate(self) -> Decimal | None:
        """Return room-level full-day rate override or inherit category base_full_day_rate."""
        rate = self.full_day_rate
        if rate is None and self.category is not None:
            rate = self.category.base_full_day_rate
        if rate is None:
            return None
        return Decimal(str(rate)).quantize(Decimal("0.01"))

    @property
    def effective_min_booking_hours(self) -> int | None:
        """Return room-level min booking hours override or inherit category default."""
        if self.min_booking_hours is not None:
            return self.min_booking_hours
        if self.category is not None:
            return self.category.min_booking_hours
        return None

    @property
    def effective_max_occupancy(self) -> int | None:
        """Return room-level max occupancy override or inherit category default."""
        if self.max_occupancy is not None:
            return self.max_occupancy
        if self.category is not None:
            return self.category.max_occupancy
        return None

    def validate(self, session=None) -> None:
        """Validate room fields and ensure room and category share the same branch."""
        from app.models.room_category import RoomCategory

        if not self.room_number or not str(self.room_number).strip():
            raise ValueError("Room 'room_number' cannot be empty.")

        status = self.status if self.status is not None else "available"
        if status not in ROOM_STATUSES:
            raise ValueError(f"Invalid room status {status!r}. Must be one of {ROOM_STATUSES}.")

        if self.is_ac is not None and not isinstance(self.is_ac, bool):
            raise ValueError("Room 'is_ac' must be a boolean.")

        self.amenities = normalize_amenities(self.amenities)
        _validate_optional_rate(self.hourly_rate, "hourly_rate")
        _validate_optional_rate(self.full_day_rate, "full_day_rate")
        _validate_optional_positive_int(self.min_booking_hours, "min_booking_hours")
        _validate_optional_positive_int(self.max_occupancy, "max_occupancy")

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
