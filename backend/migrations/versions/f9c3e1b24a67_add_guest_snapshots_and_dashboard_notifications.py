"""Add booking guest contact snapshots and dashboard notifications table

Revision ID: f9c3e1b24a67
Revises: e7b2a4c91f08
Create Date: 2026-12-06 19:50:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "f9c3e1b24a67"
down_revision = "e7b2a4c91f08"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.add_column(sa.Column("guest_name", sa.String(length=120), nullable=True))
        batch_op.add_column(sa.Column("guest_email", sa.String(length=255), nullable=True))
        batch_op.add_column(sa.Column("guest_phone", sa.String(length=20), nullable=True))

    op.create_table(
        "dashboard_notifications",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("branch_id", sa.Integer(), nullable=False),
        sa.Column("booking_id", sa.Integer(), nullable=False),
        sa.Column(
            "notification_type",
            sa.String(length=50),
            server_default="guest_booking_confirmed",
            nullable=False,
        ),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("message", sa.String(length=500), nullable=False),
        sa.Column("is_read", sa.Boolean(), server_default=sa.text("0"), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("read_by_user_id", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "notification_type IN ('guest_booking_confirmed')",
            name="ck_dashboard_notifications_type_valid",
        ),
        sa.ForeignKeyConstraint(["booking_id"], ["bookings.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["read_by_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("booking_id", name="uq_dashboard_notifications_booking_id"),
    )
    op.create_index(
        "ix_dashboard_notifications_branch_id",
        "dashboard_notifications",
        ["branch_id"],
        unique=False,
    )
    op.create_index(
        "ix_dashboard_notifications_is_read",
        "dashboard_notifications",
        ["is_read"],
        unique=False,
    )
    op.create_index(
        "ix_dashboard_notifications_branch_read_created",
        "dashboard_notifications",
        ["branch_id", "is_read", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_dashboard_notifications_read_created",
        "dashboard_notifications",
        ["is_read", "created_at"],
        unique=False,
    )


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        notif_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM dashboard_notifications")
        ).scalar_one()
        if notif_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration f9c3e1b24a67: {notif_count} dashboard_notification(s) "
                "currently exist. Clear or archive notifications before downgrading."
            )

    op.drop_index("ix_dashboard_notifications_read_created", table_name="dashboard_notifications")
    op.drop_index(
        "ix_dashboard_notifications_branch_read_created",
        table_name="dashboard_notifications",
    )
    op.drop_index("ix_dashboard_notifications_is_read", table_name="dashboard_notifications")
    op.drop_index("ix_dashboard_notifications_branch_id", table_name="dashboard_notifications")
    op.drop_table("dashboard_notifications")

    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.drop_column("guest_phone")
        batch_op.drop_column("guest_email")
        batch_op.drop_column("guest_name")
