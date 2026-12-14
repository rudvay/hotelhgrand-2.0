from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import CheckConstraint, Index, text

from app.extensions import db
from app.models.base import (
    TimestampMixin,
    assert_same_branch,
    resolve_related_instance,
    utcnow,
)

PRICING_MODES = ("package", "hourly", "full_day")
PRICING_AUDIT_ACTIONS = (
    "created",
    "updated",
    "activated",
    "deactivated",
    "deleted",
)


class BranchPricingRule(TimestampMixin, db.Model):
    """Configurable branch-specific AC/Non-AC duration package and special pricing rule."""

    __tablename__ = "branch_pricing_rules"
    __table_args__ = (
        CheckConstraint("duration_hours >= 1", name="ck_bpr_duration_hours_positive"),
        CheckConstraint("package_price > 0", name="ck_bpr_package_price_positive"),
        CheckConstraint("included_occupancy >= 1", name="ck_bpr_included_occ_positive"),
        CheckConstraint(
            "max_occupancy IS NULL OR max_occupancy >= included_occupancy",
            name="ck_bpr_max_occ_valid",
        ),
        CheckConstraint(
            "extra_person_fee IS NULL OR extra_person_fee >= 0",
            name="ck_bpr_extra_person_fee_non_negative",
        ),
        CheckConstraint(
            "weekday IS NULL OR (weekday >= 0 AND weekday <= 6)",
            name="ck_bpr_weekday_range",
        ),
        CheckConstraint(
            "valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from",
            name="ck_bpr_validity_window",
        ),
        Index(
            "ix_bpr_lookup",
            "branch_id",
            "is_ac",
            "duration_hours",
            "is_active",
            "weekday",
        ),
    )

    id = db.Column(db.Integer, primary_key=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    category_id = db.Column(
        db.Integer,
        db.ForeignKey("room_categories.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )
    is_ac = db.Column(db.Boolean, nullable=False)
    duration_hours = db.Column(db.Integer, nullable=False)
    package_price = db.Column(db.Numeric(10, 2), nullable=False)
    included_occupancy = db.Column(
        db.Integer,
        nullable=False,
        default=2,
        server_default=text("2"),
    )
    max_occupancy = db.Column(db.Integer, nullable=True)
    extra_person_fee = db.Column(db.Numeric(10, 2), nullable=True)
    weekday = db.Column(
        db.Integer,
        nullable=True,
        comment="0=Monday .. 6=Sunday in Asia/Kolkata; NULL applies to all days unless a weekday special overrides.",
    )
    special_name = db.Column(db.String(120), nullable=True)
    special_inclusions = db.Column(db.String(255), nullable=True)
    valid_from = db.Column(db.DateTime(timezone=True), nullable=True)
    valid_until = db.Column(db.DateTime(timezone=True), nullable=True)
    is_active = db.Column(
        db.Boolean,
        nullable=False,
        default=True,
        server_default=text("1"),
    )
    created_by_user_id = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    updated_by_user_id = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    branch = db.relationship("Branch", foreign_keys=[branch_id], lazy="select")
    category = db.relationship("RoomCategory", foreign_keys=[category_id], lazy="select")

    def to_snapshot_dict(self) -> dict:
        """Return a JSON-safe snapshot of pricing rule attributes for audit logs & bookings."""
        return {
            "id": self.id,
            "branch_id": self.branch_id,
            "category_id": self.category_id,
            "is_ac": bool(self.is_ac),
            "duration_hours": self.duration_hours,
            "package_price": (
                float(Decimal(str(self.package_price)).quantize(Decimal("0.01")))
                if self.package_price is not None
                else None
            ),
            "included_occupancy": self.included_occupancy,
            "max_occupancy": self.max_occupancy,
            "extra_person_fee": (
                float(Decimal(str(self.extra_person_fee)).quantize(Decimal("0.01")))
                if self.extra_person_fee is not None
                else None
            ),
            "weekday": self.weekday,
            "special_name": self.special_name,
            "special_inclusions": self.special_inclusions,
            "valid_from": self.valid_from.isoformat() if self.valid_from else None,
            "valid_until": self.valid_until.isoformat() if self.valid_until else None,
            "is_active": bool(self.is_active),
        }

    def validate(self, session=None) -> None:
        """Validate branch pricing rule invariants and branch/category alignment."""
        from app.models.branch import Branch
        from app.models.room_category import RoomCategory

        if not isinstance(self.is_ac, bool):
            raise ValueError("BranchPricingRule 'is_ac' must be a boolean.")
        if self.duration_hours is None or self.duration_hours < 1:
            raise ValueError("BranchPricingRule 'duration_hours' must be >= 1.")
        if self.package_price is None or Decimal(str(self.package_price)) <= Decimal("0"):
            raise ValueError("BranchPricingRule 'package_price' must be > 0.")

        included = self.included_occupancy if self.included_occupancy is not None else 2
        if included < 1:
            raise ValueError("BranchPricingRule 'included_occupancy' must be >= 1.")
        if self.max_occupancy is not None and self.max_occupancy < included:
            raise ValueError("BranchPricingRule 'max_occupancy' must be >= 'included_occupancy'.")
        if self.extra_person_fee is not None and Decimal(str(self.extra_person_fee)) < Decimal("0"):
            raise ValueError("BranchPricingRule 'extra_person_fee' must be >= 0.")
        if self.weekday is not None and (self.weekday < 0 or self.weekday > 6):
            raise ValueError("BranchPricingRule 'weekday' must be between 0 (Mon) and 6 (Sun).")

        if self.valid_from is not None and self.valid_until is not None:
            vf = self.valid_from if self.valid_from.tzinfo else self.valid_from.replace(tzinfo=timezone.utc)
            vu = self.valid_until if self.valid_until.tzinfo else self.valid_until.replace(tzinfo=timezone.utc)
            if vu <= vf:
                raise ValueError("BranchPricingRule 'valid_until' must be after 'valid_from'.")

        branch_obj = resolve_related_instance(self, "branch", "branch_id", Branch, session=session)
        if branch_obj is None:
            raise ValueError("BranchPricingRule must reference a valid Branch.")

        if self.category_id is not None or self.category is not None:
            cat_obj = resolve_related_instance(
                self, "category", "category_id", RoomCategory, session=session
            )
            if cat_obj is None:
                raise ValueError("BranchPricingRule category_id must reference a valid RoomCategory.")
            assert_same_branch(
                self,
                cat_obj,
                "BranchPricingRule and its RoomCategory must belong to the same branch.",
                session=session,
            )


class PricingAuditLog(db.Model):
    """Immutable audit log recording changes to branch pricing rules."""

    __tablename__ = "pricing_audit_logs"
    __table_args__ = (
        CheckConstraint(
            "action IN ('created', 'updated', 'activated', 'deactivated', 'deleted')",
            name="ck_pricing_audit_action_valid",
        ),
        Index("ix_pricing_audit_branch_created", "branch_id", "created_at"),
    )

    id = db.Column(db.Integer, primary_key=True)
    pricing_rule_id = db.Column(
        db.Integer,
        db.ForeignKey("branch_pricing_rules.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    actor_user_id = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    action = db.Column(db.String(32), nullable=False)
    previous_snapshot = db.Column(db.JSON, nullable=True)
    new_snapshot = db.Column(db.JSON, nullable=True)
    change_note = db.Column(db.String(255), nullable=True)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        server_default=text("CURRENT_TIMESTAMP"),
    )

    actor = db.relationship("User", foreign_keys=[actor_user_id], lazy="select")
    branch = db.relationship("Branch", foreign_keys=[branch_id], lazy="select")

    def validate(self, session=None) -> None:
        if self.action not in PRICING_AUDIT_ACTIONS:
            raise ValueError(f"Invalid pricing audit action {self.action!r}.")
