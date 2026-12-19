from datetime import date
from decimal import Decimal, InvalidOperation

from sqlalchemy import CheckConstraint, inspect as sa_inspect
from sqlalchemy.orm import validates

from app.extensions import db
from app.models.base import TimestampMixin, resolve_related_instance

EXPENSE_CATEGORIES = (
    "Room Maintenance",
    "Food & Kitchen",
    "Staff Salaries",
    "Electricity & Utilities",
    "Housekeeping",
    "Furniture & Equipment",
    "Marketing",
    "Other",
)

EXPENSE_TYPES = ("branch", "company_wide")

EXPENSE_PAYMENT_METHODS = (
    "Cash",
    "UPI",
    "Bank Transfer",
    "Card",
    "Cheque",
    "Other",
)


class Expense(TimestampMixin, db.Model):
    """Owner-recorded operational expense (branch-scoped or company-wide)."""

    __tablename__ = "expenses"
    __table_args__ = (
        CheckConstraint(
            "expense_type IN ('branch', 'company_wide')",
            name="ck_expenses_type_valid",
        ),
        CheckConstraint(
            "(expense_type = 'branch' AND branch_id IS NOT NULL) "
            "OR (expense_type = 'company_wide' AND branch_id IS NULL)",
            name="ck_expenses_type_branch_assignment",
        ),
        CheckConstraint("amount > 0", name="ck_expenses_amount_positive"),
    )

    id = db.Column(db.Integer, primary_key=True)
    expense_name = db.Column(db.String(160), nullable=False)
    category = db.Column(db.String(80), nullable=False, index=True)
    expense_type = db.Column(db.String(30), nullable=False, index=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )
    amount = db.Column(db.Numeric(10, 2), nullable=False)
    expense_date = db.Column(db.Date, nullable=False, index=True)
    description = db.Column(db.Text, nullable=True)
    vendor_name = db.Column(db.String(160), nullable=True)
    payment_method = db.Column(db.String(40), nullable=True)
    receipt_filename = db.Column(db.String(255), nullable=True)
    receipt_storage_key = db.Column(db.String(120), nullable=True)
    receipt_mime_type = db.Column(db.String(100), nullable=True)
    receipt_size_bytes = db.Column(db.Integer, nullable=True)
    notes = db.Column(db.Text, nullable=True)
    client_request_id = db.Column(db.String(64), nullable=True, unique=True)
    created_by = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )

    branch = db.relationship(
        "Branch",
        back_populates="expenses",
        foreign_keys=[branch_id],
        lazy="select",
    )
    creator = db.relationship(
        "User",
        foreign_keys=[created_by],
        lazy="select",
    )

    @validates("expense_name", "category", "vendor_name", "payment_method")
    def _strip_optional_strings(self, key: str, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if key in ("expense_name", "category"):
            return cleaned
        return cleaned or None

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
        """Validate expense fields, decimal bounds, and type-branch consistency."""
        from app.models.branch import Branch
        from app.models.user import User

        if not self.expense_name or not str(self.expense_name).strip():
            raise ValueError("Expense 'expense_name' cannot be empty.")
        if len(str(self.expense_name).strip()) > 160:
            raise ValueError("Expense 'expense_name' must not exceed 160 characters.")

        if not self.category or self.category not in EXPENSE_CATEGORIES:
            raise ValueError(
                f"Invalid expense category {self.category!r}. Must be one of {EXPENSE_CATEGORIES}."
            )

        if self.expense_type not in EXPENSE_TYPES:
            raise ValueError(
                f"Invalid expense_type {self.expense_type!r}. Must be one of {EXPENSE_TYPES}."
            )

        has_branch = self._has_assigned_branch()
        if self.expense_type == "branch":
            if not has_branch:
                raise ValueError("A branch expense must be assigned to a branch.")
            branch_obj = resolve_related_instance(
                self, "branch", "branch_id", Branch, session=session
            )
            if branch_obj is None:
                raise ValueError("Branch expense must reference a valid Branch.")
        elif has_branch:
            raise ValueError("A company-wide expense cannot have an assigned branch.")

        if self.amount is None or isinstance(self.amount, bool):
            raise ValueError("Expense 'amount' must be > 0.")
        try:
            amount_dec = Decimal(str(self.amount))
        except (InvalidOperation, ValueError) as exc:
            raise ValueError("Expense 'amount' must be a valid decimal.") from exc
        if not amount_dec.is_finite() or amount_dec <= Decimal("0"):
            raise ValueError("Expense 'amount' must be > 0.")

        if not isinstance(self.expense_date, date):
            raise ValueError("Expense 'expense_date' must be a valid date.")

        creator_obj = resolve_related_instance(
            self, "creator", "created_by", User, session=session
        )
        if creator_obj is None and self.created_by is None:
            raise ValueError("Expense must reference a valid creator user.")

    def __repr__(self) -> str:
        return (
            f"<Expense id={self.id} type={self.expense_type!r} "
            f"category={self.category!r} amount={self.amount}>"
        )
