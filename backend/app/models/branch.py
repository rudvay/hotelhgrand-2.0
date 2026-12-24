import sqlalchemy as sa
from sqlalchemy.orm import validates

from app.extensions import db
from app.models.base import TimestampMixin


class Branch(TimestampMixin, db.Model):
    """Hotel branch entity representing a physical HotelHGrand property."""

    __tablename__ = "branches"

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(120), nullable=False)
    code = db.Column(db.String(20), nullable=False, unique=True, index=True)
    address = db.Column(db.String(255), nullable=True)
    city = db.Column(db.String(100), nullable=False, index=True)
    state = db.Column(db.String(100), nullable=True)
    country = db.Column(db.String(100), nullable=False)
    postal_code = db.Column(db.String(20), nullable=True)
    phone = db.Column(db.String(20), nullable=False)
    whatsapp = db.Column(db.String(20), nullable=True)
    email = db.Column(db.String(120), nullable=True)
    google_maps_url = db.Column(db.String(500), nullable=True)
    latitude = db.Column(db.Numeric(10, 7), nullable=True)
    longitude = db.Column(db.Numeric(10, 7), nullable=True)
    is_active = db.Column(db.Boolean, nullable=False, default=True, server_default=sa.true())

    managers = db.relationship(
        "User",
        back_populates="branch",
        foreign_keys="User.branch_id",
        lazy="select",
    )
    room_categories = db.relationship(
        "RoomCategory",
        back_populates="branch",
        lazy="select",
    )
    rooms = db.relationship(
        "Room",
        back_populates="branch",
        lazy="select",
    )
    bookings = db.relationship(
        "Booking",
        back_populates="branch",
        lazy="select",
    )
    payments = db.relationship(
        "Payment",
        back_populates="branch",
        lazy="select",
    )
    notifications = db.relationship(
        "DashboardNotification",
        back_populates="branch",
        lazy="select",
    )
    expenses = db.relationship(
        "Expense",
        back_populates="branch",
        lazy="select",
    )

    @validates("code")
    def _normalize_code(self, key: str, value: str) -> str:
        if value is not None:
            return value.strip().upper()
        return value

    @validates("email")
    def _normalize_email(self, key: str, value: str | None) -> str | None:
        if value is not None:
            cleaned = value.strip().lower()
            return cleaned or None
        return None

    @validates("address", "whatsapp", "google_maps_url")
    def _normalize_optional_text(self, key: str, value: str | None) -> str | None:
        if value is not None:
            cleaned = value.strip()
            return cleaned or None
        return None

    def validate(self, session=None) -> None:
        """Validate required branch fields before persistence."""
        for field_name in ("name", "code", "city", "country", "phone"):
            value = getattr(self, field_name)
            if not value or not str(value).strip():
                raise ValueError(f"Branch '{field_name}' cannot be empty.")

    def __repr__(self) -> str:
        return f"<Branch id={self.id} code={self.code!r} name={self.name!r}>"
