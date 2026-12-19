import sqlalchemy as sa
from sqlalchemy import CheckConstraint, UniqueConstraint, inspect as sa_inspect, text
from sqlalchemy.orm import validates
from werkzeug.security import check_password_hash, generate_password_hash

from app.extensions import db
from app.models.base import TimestampMixin, format_utc_iso

USER_ROLES = ("owner", "branch_manager", "customer")


class User(TimestampMixin, db.Model):
    """Platform user supporting owner, branch_manager, and customer roles."""

    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("phone", name="uq_users_phone"),
        UniqueConstraint("phone_e164", name="uq_users_phone_e164"),
        CheckConstraint(
            "role IN ('owner', 'branch_manager', 'customer')",
            name="ck_users_role_valid",
        ),
        CheckConstraint(
            "(role = 'branch_manager' AND branch_id IS NOT NULL) "
            "OR (role IN ('owner', 'customer') AND branch_id IS NULL)",
            name="ck_users_role_branch_assignment",
        ),
    )

    id = db.Column(db.Integer, primary_key=True)
    full_name = db.Column(db.String(120), nullable=False)
    email = db.Column(db.String(255), nullable=False, unique=True, index=True)
    phone = db.Column(db.String(20), nullable=True)
    phone_e164 = db.Column(db.String(20), nullable=True)
    password_hash = db.Column(db.String(255), nullable=True)
    role = db.Column(
        db.String(30),
        nullable=False,
        default="customer",
        server_default="customer",
        index=True,
    )
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )
    is_active = db.Column(db.Boolean, nullable=False, default=True, server_default=sa.true())
    must_change_password = db.Column(
        db.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    last_login_at = db.Column(db.DateTime(timezone=True), nullable=True)
    password_changed_at = db.Column(db.DateTime(timezone=True), nullable=True)
    token_version = db.Column(db.Integer, nullable=False, default=1, server_default=text("1"))
    pending_email = db.Column(db.String(255), nullable=True)
    pending_email_token_hash = db.Column(db.String(64), nullable=True)
    pending_email_expires_at = db.Column(db.DateTime(timezone=True), nullable=True)

    branch = db.relationship(
        "Branch",
        back_populates="managers",
        foreign_keys=[branch_id],
        lazy="select",
    )
    bookings = db.relationship(
        "Booking",
        back_populates="customer",
        foreign_keys="Booking.user_id",
        lazy="select",
    )
    payments = db.relationship(
        "Payment",
        back_populates="user",
        foreign_keys="Payment.user_id",
        lazy="select",
    )

    @validates("email", "pending_email")
    def _normalize_email(self, key: str, value: str | None) -> str | None:
        if value is not None:
            cleaned = value.strip().lower()
            if key == "pending_email":
                return cleaned or None
            return cleaned
        return value

    def _has_assigned_branch(self) -> bool:
        """Determine whether a branch is assigned via relationship or branch_id."""
        state = sa_inspect(self)
        branch_changed = state.attrs.branch.history.has_changes()
        branch_id_changed = state.attrs.branch_id.history.has_changes()

        if branch_changed and not branch_id_changed:
            return self.branch is not None
        if branch_id_changed and not branch_changed:
            return self.branch_id is not None
        return (self.branch is not None) or (self.branch_id is not None)

    def validate(self, session=None) -> None:
        """Validate user fields and cross-field role/branch assignment rules."""
        if not self.full_name or not str(self.full_name).strip():
            raise ValueError("User 'full_name' cannot be empty.")
        if not self.email or not str(self.email).strip():
            raise ValueError("User 'email' cannot be empty.")

        role = self.role if self.role is not None else "customer"
        if role not in USER_ROLES:
            raise ValueError(f"Invalid user role {role!r}. Must be one of {USER_ROLES}.")

        if self.password_hash is None:
            if role != "customer":
                raise ValueError(
                    f"Users with role {role!r} must have a non-empty 'password_hash'."
                )
        elif not str(self.password_hash).strip():
            raise ValueError("User 'password_hash' cannot be empty.")

        has_branch = self._has_assigned_branch()
        if role == "branch_manager" and not has_branch:
            raise ValueError("A branch_manager must be assigned to exactly one branch.")
        if role in ("owner", "customer") and has_branch:
            raise ValueError(f"Users with role {role!r} cannot have an assigned branch.")

    def set_password(self, raw_password: str) -> None:
        """Hash and store a user password securely using Werkzeug."""
        if not raw_password or len(raw_password) < 8 or len(raw_password) > 128:
            raise ValueError("Password must be between 8 and 128 characters long.")
        self.password_hash = generate_password_hash(raw_password)

    def check_password(self, raw_password: str) -> bool:
        """Verify a candidate password against the stored password hash."""
        if not raw_password or not self.password_hash:
            return False
        return check_password_hash(self.password_hash, raw_password)

    def to_dict(self) -> dict:
        """Return safe user attributes without sensitive credentials."""
        return {
            "id": self.id,
            "full_name": self.full_name,
            "email": self.email,
            "phone": self.phone,
            "role": self.role,
            "branch_id": self.branch_id,
            "is_active": self.is_active,
            "must_change_password": bool(self.must_change_password),
            "last_login_at": format_utc_iso(self.last_login_at),
            "password_changed_at": format_utc_iso(self.password_changed_at),
            "created_at": format_utc_iso(self.created_at),
        }

    def __repr__(self) -> str:
        return f"<User id={self.id} email={self.email!r} role={self.role!r}>"
