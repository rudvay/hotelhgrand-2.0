from datetime import date
from decimal import Decimal, InvalidOperation
import re

import sqlalchemy as sa
from sqlalchemy import CheckConstraint, Index, UniqueConstraint
from sqlalchemy.orm import validates

from app.extensions import db
from app.models.base import TimestampMixin, assert_same_branch, resolve_related_instance

STAFF_JOB_ROLES = (
    "Front Desk",
    "Housekeeping",
    "Maintenance",
    "Security",
    "Kitchen & Stewarding",
    "Duty Supervisor",
    "Night Auditor",
    "Other",
)

STAFF_EMPLOYMENT_STATUSES = ("active", "inactive")
ATTENDANCE_STATUSES = ("present", "absent", "half_day", "leave")
SALARY_PAYMENT_METHODS = ("Cash", "UPI", "Bank Transfer", "Card", "Cheque")

_PAY_PERIOD_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


class BranchStaff(TimestampMixin, db.Model):
    """Non-login property staff record scoped to a single branch for directory, attendance & payroll."""

    __tablename__ = "branch_staff"
    __table_args__ = (
        CheckConstraint(
            "employment_status IN ('active', 'inactive')",
            name="ck_branch_staff_employment_status_valid",
        ),
        CheckConstraint("monthly_salary >= 0", name="ck_branch_staff_salary_non_negative"),
        Index("ix_branch_staff_branch_active", "branch_id", "is_active"),
    )

    id = db.Column(db.Integer, primary_key=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    full_name = db.Column(db.String(120), nullable=False)
    phone = db.Column(db.String(20), nullable=False)
    email = db.Column(db.String(255), nullable=True)
    address = db.Column(db.String(300), nullable=True)
    emergency_contact_name = db.Column(db.String(120), nullable=True)
    emergency_contact_phone = db.Column(db.String(20), nullable=True)
    job_role = db.Column(db.String(80), nullable=False, index=True)
    joining_date = db.Column(db.Date, nullable=False)
    monthly_salary = db.Column(db.Numeric(10, 2), nullable=False)
    employment_status = db.Column(
        db.String(20),
        nullable=False,
        default="active",
        server_default="active",
        index=True,
    )
    is_active = db.Column(db.Boolean, nullable=False, default=True, server_default=sa.true())
    can_manage_front_desk = db.Column(
        db.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    can_manage_housekeeping = db.Column(
        db.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    can_manage_maintenance = db.Column(
        db.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    can_handle_cash = db.Column(
        db.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    notes = db.Column(db.Text, nullable=True)
    created_by = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )

    branch = db.relationship("Branch", foreign_keys=[branch_id], lazy="select")
    creator = db.relationship("User", foreign_keys=[created_by], lazy="select")
    attendance_records = db.relationship(
        "StaffAttendance",
        back_populates="staff",
        cascade="all, delete-orphan",
        lazy="select",
    )
    salary_payments = db.relationship(
        "StaffSalaryPayment",
        back_populates="staff",
        cascade="all, delete-orphan",
        lazy="select",
    )

    @validates("full_name", "phone", "address", "emergency_contact_name", "emergency_contact_phone", "job_role")
    def _clean_strings(self, key: str, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if key in ("full_name", "phone", "job_role"):
            return cleaned
        return cleaned or None

    @validates("email")
    def _clean_email(self, key: str, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip().lower()
        return cleaned or None

    def validate(self, session=None) -> None:
        from app.models.branch import Branch
        from app.models.user import User

        if not self.full_name or not str(self.full_name).strip():
            raise ValueError("Staff 'full_name' cannot be empty.")
        if not self.phone or not str(self.phone).strip():
            raise ValueError("Staff 'phone' cannot be empty.")
        if not self.job_role or not str(self.job_role).strip():
            raise ValueError("Staff 'job_role' cannot be empty.")
        if self.job_role not in STAFF_JOB_ROLES:
            raise ValueError(f"Invalid job_role {self.job_role!r}. Must be one of {STAFF_JOB_ROLES}.")
        if not isinstance(self.joining_date, date):
            raise ValueError("Staff 'joining_date' must be a valid date.")
        if self.monthly_salary is None or isinstance(self.monthly_salary, bool):
            raise ValueError("Staff 'monthly_salary' must be >= 0.")
        try:
            sal = Decimal(str(self.monthly_salary))
        except (InvalidOperation, ValueError) as exc:
            raise ValueError("Staff 'monthly_salary' must be a valid decimal.") from exc
        if not sal.is_finite() or sal < Decimal("0"):
            raise ValueError("Staff 'monthly_salary' must be >= 0.")

        status_val = self.employment_status or ("active" if self.is_active is not False else "inactive")
        if status_val not in STAFF_EMPLOYMENT_STATUSES:
            raise ValueError("employment_status must be 'active' or 'inactive'.")
        self.employment_status = status_val
        self.is_active = status_val == "active"

        branch_obj = resolve_related_instance(self, "branch", "branch_id", Branch, session=session)
        if branch_obj is None:
            raise ValueError("BranchStaff must reference a valid Branch.")
        creator_obj = resolve_related_instance(self, "creator", "created_by", User, session=session)
        if creator_obj is None and self.created_by is None:
            raise ValueError("BranchStaff must reference a valid creator user.")


class StaffAttendance(TimestampMixin, db.Model):
    """Daily attendance entry for a property staff member."""

    __tablename__ = "staff_attendance"
    __table_args__ = (
        UniqueConstraint("staff_id", "attendance_date", name="uq_staff_attendance_staff_date"),
        CheckConstraint(
            "status IN ('present', 'absent', 'half_day', 'leave')",
            name="ck_staff_attendance_status_valid",
        ),
        Index("ix_staff_attendance_branch_date", "branch_id", "attendance_date"),
    )

    id = db.Column(db.Integer, primary_key=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    staff_id = db.Column(
        db.Integer,
        db.ForeignKey("branch_staff.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    attendance_date = db.Column(db.Date, nullable=False, index=True)
    status = db.Column(db.String(20), nullable=False)
    check_in_note = db.Column(db.String(120), nullable=True)
    notes = db.Column(db.String(300), nullable=True)
    recorded_by = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )

    branch = db.relationship("Branch", foreign_keys=[branch_id], lazy="select")
    staff = db.relationship(
        "BranchStaff",
        back_populates="attendance_records",
        foreign_keys=[staff_id],
        lazy="select",
    )
    recorder = db.relationship("User", foreign_keys=[recorded_by], lazy="select")

    def validate(self, session=None) -> None:
        if not isinstance(self.attendance_date, date):
            raise ValueError("attendance_date must be a valid date.")
        if self.status not in ATTENDANCE_STATUSES:
            raise ValueError(f"status must be one of {ATTENDANCE_STATUSES}.")
        staff_obj = resolve_related_instance(self, "staff", "staff_id", BranchStaff, session=session)
        if staff_obj is None:
            raise ValueError("StaffAttendance must reference a valid BranchStaff member.")
        assert_same_branch(
            self,
            staff_obj,
            "StaffAttendance and BranchStaff must belong to the same branch.",
            session=session,
        )


class StaffSalaryPayment(TimestampMixin, db.Model):
    """Append-only salary payment ledger entry for property staff."""

    __tablename__ = "staff_salary_payments"
    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_staff_salary_payments_amount_positive"),
        Index("ix_staff_salary_branch_period", "branch_id", "pay_period"),
    )

    id = db.Column(db.Integer, primary_key=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    staff_id = db.Column(
        db.Integer,
        db.ForeignKey("branch_staff.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    pay_period = db.Column(db.String(7), nullable=False, index=True)
    amount = db.Column(db.Numeric(10, 2), nullable=False)
    payment_date = db.Column(db.Date, nullable=False, index=True)
    payment_method = db.Column(db.String(40), nullable=False)
    payment_reference = db.Column(db.String(120), nullable=True)
    notes = db.Column(db.String(300), nullable=True)
    client_request_id = db.Column(db.String(64), nullable=True, unique=True)
    recorded_by = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )

    branch = db.relationship("Branch", foreign_keys=[branch_id], lazy="select")
    staff = db.relationship(
        "BranchStaff",
        back_populates="salary_payments",
        foreign_keys=[staff_id],
        lazy="select",
    )
    recorder = db.relationship("User", foreign_keys=[recorded_by], lazy="select")

    def validate(self, session=None) -> None:
        if not self.pay_period or not _PAY_PERIOD_RE.fullmatch(str(self.pay_period).strip()):
            raise ValueError("pay_period must be formatted as YYYY-MM.")
        if not isinstance(self.payment_date, date):
            raise ValueError("payment_date must be a valid date.")
        if self.payment_method not in SALARY_PAYMENT_METHODS:
            raise ValueError(f"payment_method must be one of {SALARY_PAYMENT_METHODS}.")
        if self.amount is None or isinstance(self.amount, bool):
            raise ValueError("Salary payment amount must be > 0.")
        try:
            amt = Decimal(str(self.amount))
        except (InvalidOperation, ValueError) as exc:
            raise ValueError("Salary payment amount must be a valid decimal.") from exc
        if not amt.is_finite() or amt <= Decimal("0"):
            raise ValueError("Salary payment amount must be > 0.")
        staff_obj = resolve_related_instance(self, "staff", "staff_id", BranchStaff, session=session)
        if staff_obj is None:
            raise ValueError("StaffSalaryPayment must reference a valid BranchStaff member.")
        assert_same_branch(
            self,
            staff_obj,
            "StaffSalaryPayment and BranchStaff must belong to the same branch.",
            session=session,
        )
