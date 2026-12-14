"""Add customer_feedbacks table for booking-linked guest feedback

Revision ID: f8c2d9a14e70
Revises: e5a1f3c89b02
Create Date: 2026-12-14 23:35:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "f8c2d9a14e70"
down_revision = "e5a1f3c89b02"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "customer_feedbacks",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("booking_id", sa.Integer(), nullable=False),
        sa.Column("branch_id", sa.Integer(), nullable=False),
        sa.Column("rating", sa.Integer(), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "rating >= 1 AND rating <= 5",
            name="ck_customer_feedbacks_rating_range",
        ),
        sa.ForeignKeyConstraint(["booking_id"], ["bookings.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("booking_id", name="uq_customer_feedbacks_booking_id"),
    )
    op.create_index("ix_customer_feedbacks_branch_id", "customer_feedbacks", ["branch_id"], unique=False)
    op.create_index(
        "ix_customer_feedbacks_branch_created",
        "customer_feedbacks",
        ["branch_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_customer_feedbacks_rating_created",
        "customer_feedbacks",
        ["rating", "created_at"],
        unique=False,
    )


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        feedback_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM customer_feedbacks")
        ).scalar_one()
        if feedback_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration f8c2d9a14e70: {feedback_count} customer feedback "
                "record(s) currently exist. Clear feedback records before downgrading."
            )

    op.drop_index("ix_customer_feedbacks_rating_created", table_name="customer_feedbacks")
    op.drop_index("ix_customer_feedbacks_branch_created", table_name="customer_feedbacks")
    op.drop_index("ix_customer_feedbacks_branch_id", table_name="customer_feedbacks")
    op.drop_table("customer_feedbacks")
