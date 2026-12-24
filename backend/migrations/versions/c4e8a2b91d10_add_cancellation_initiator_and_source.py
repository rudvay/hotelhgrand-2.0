"""add cancellation_initiator and cancellation_source audit columns

Revision ID: c4e8a2b91d10
Revises: f1a9c3e72b80
Create Date: 2026-12-23 21:20:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "c4e8a2b91d10"
down_revision = "f1a9c3e72b80"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("cancellation_initiator", sa.String(length=20), nullable=True),
        )
        batch_op.add_column(
            sa.Column("cancellation_source", sa.String(length=40), nullable=True),
        )
        batch_op.create_index(
            "ix_bookings_cancellation_initiator",
            ["cancellation_initiator"],
            unique=False,
        )
        batch_op.create_index(
            "ix_bookings_cancellation_source",
            ["cancellation_source"],
            unique=False,
        )
        batch_op.create_check_constraint(
            "ck_bookings_cancellation_initiator_valid",
            "cancellation_initiator IS NULL OR cancellation_initiator IN ('customer', 'manager', 'owner', 'system')",
        )

    # Backfill existing cancelled bookings without altering existing cancellation_reason text
    op.execute(
        sa.text(
            "UPDATE bookings "
            "SET cancellation_initiator = 'system', "
            "cancellation_source = COALESCE(cancellation_source, 'auto_unpaid_grace') "
            "WHERE status = 'cancelled' "
            "AND cancellation_initiator IS NULL "
            "AND cancellation_reason LIKE 'Automatically cancelled%'"
        )
    )
    op.execute(
        sa.text(
            "UPDATE bookings "
            "SET cancellation_initiator = CASE "
            "  WHEN EXISTS (SELECT 1 FROM users u WHERE u.id = bookings.cancelled_by AND u.role = 'owner') THEN 'owner' "
            "  WHEN EXISTS (SELECT 1 FROM users u WHERE u.id = bookings.cancelled_by AND u.role = 'branch_manager') THEN 'manager' "
            "  WHEN bookings.cancelled_by IS NOT NULL THEN 'customer' "
            "  WHEN bookings.booking_source = 'online' THEN 'customer' "
            "  ELSE 'system' "
            "END, "
            "cancellation_source = COALESCE(cancellation_source, CASE "
            "  WHEN EXISTS (SELECT 1 FROM users u WHERE u.id = bookings.cancelled_by AND u.role = 'owner') THEN 'owner_dashboard' "
            "  WHEN EXISTS (SELECT 1 FROM users u WHERE u.id = bookings.cancelled_by AND u.role = 'branch_manager') THEN 'manager_dashboard' "
            "  WHEN bookings.booking_source = 'online' THEN 'guest_self_service' "
            "  ELSE 'system' "
            "END) "
            "WHERE status = 'cancelled' AND cancellation_initiator IS NULL"
        )
    )


def downgrade():
    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.drop_constraint(
            "ck_bookings_cancellation_initiator_valid",
            type_="check",
        )
        batch_op.drop_index("ix_bookings_cancellation_source")
        batch_op.drop_index("ix_bookings_cancellation_initiator")
        batch_op.drop_column("cancellation_source")
        batch_op.drop_column("cancellation_initiator")
