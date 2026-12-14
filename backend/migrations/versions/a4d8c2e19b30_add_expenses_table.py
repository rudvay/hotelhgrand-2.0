"""Add expenses table for Owner expense management

Revision ID: a4d8c2e19b30
Revises: f9c3e1b24a67
Create Date: 2026-12-11 14:55:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "a4d8c2e19b30"
down_revision = "f9c3e1b24a67"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "expenses",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("expense_name", sa.String(length=160), nullable=False),
        sa.Column("category", sa.String(length=80), nullable=False),
        sa.Column("expense_type", sa.String(length=30), nullable=False),
        sa.Column("branch_id", sa.Integer(), nullable=True),
        sa.Column("amount", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column("expense_date", sa.Date(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("vendor_name", sa.String(length=160), nullable=True),
        sa.Column("payment_method", sa.String(length=40), nullable=True),
        sa.Column("receipt_filename", sa.String(length=255), nullable=True),
        sa.Column("receipt_storage_key", sa.String(length=120), nullable=True),
        sa.Column("receipt_mime_type", sa.String(length=100), nullable=True),
        sa.Column("receipt_size_bytes", sa.Integer(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "expense_type IN ('branch', 'company_wide')",
            name="ck_expenses_type_valid",
        ),
        sa.CheckConstraint(
            "(expense_type = 'branch' AND branch_id IS NOT NULL) "
            "OR (expense_type = 'company_wide' AND branch_id IS NULL)",
            name="ck_expenses_type_branch_assignment",
        ),
        sa.CheckConstraint("amount > 0", name="ck_expenses_amount_positive"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_expenses_category", "expenses", ["category"], unique=False)
    op.create_index("ix_expenses_expense_type", "expenses", ["expense_type"], unique=False)
    op.create_index("ix_expenses_branch_id", "expenses", ["branch_id"], unique=False)
    op.create_index("ix_expenses_expense_date", "expenses", ["expense_date"], unique=False)
    op.create_index("ix_expenses_created_by", "expenses", ["created_by"], unique=False)


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        expense_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM expenses")
        ).scalar_one()
        if expense_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration a4d8c2e19b30: {expense_count} expense(s) "
                "currently exist. Clear or archive expenses before downgrading."
            )

    op.drop_index("ix_expenses_created_by", table_name="expenses")
    op.drop_index("ix_expenses_expense_date", table_name="expenses")
    op.drop_index("ix_expenses_branch_id", table_name="expenses")
    op.drop_index("ix_expenses_expense_type", table_name="expenses")
    op.drop_index("ix_expenses_category", table_name="expenses")
    op.drop_table("expenses")
