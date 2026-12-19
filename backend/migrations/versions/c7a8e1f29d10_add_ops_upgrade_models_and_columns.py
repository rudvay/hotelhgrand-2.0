"""Add manager password policy, expanded notifications, duplicate guard, and branch staff/payroll tables

Revision ID: c7a8e1f29d10
Revises: b3f9d2a18c44
Create Date: 2026-12-16 17:00:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "c7a8e1f29d10"
down_revision = "b3f9d2a18c44"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("users", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                "must_change_password",
                sa.Boolean(),
                server_default=sa.false(),
                nullable=False,
            )
        )
        batch_op.add_column(
            sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True)
        )
        batch_op.add_column(
            sa.Column("password_changed_at", sa.DateTime(timezone=True), nullable=True)
        )

    with op.batch_alter_table("dashboard_notifications", schema=None) as batch_op:
        batch_op.alter_column(
            "booking_id",
            existing_type=sa.Integer(),
            nullable=True,
        )
        batch_op.add_column(sa.Column("room_id", sa.Integer(), nullable=True))
        batch_op.create_index(
            "ix_dashboard_notifications_room_id",
            ["room_id"],
            unique=False,
        )
        batch_op.create_foreign_key(
            "fk_dashboard_notifications_room_id",
            "rooms",
            ["room_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch_op.drop_constraint("ck_dashboard_notifications_type_valid", type_="check")
        batch_op.create_check_constraint(
            "ck_dashboard_notifications_type_valid",
            "notification_type IN ('guest_booking_confirmed', 'booking_created', 'booking_cancelled', "
            "'booking_checked_in', 'booking_checked_out', 'payment_succeeded', 'payment_failed', "
            "'room_unavailable', 'maintenance_reported', 'late_payment_after_cancellation', "
            "'partially_paid_no_show_review')",
        )

    with op.batch_alter_table("expenses", schema=None) as batch_op:
        batch_op.add_column(sa.Column("client_request_id", sa.String(length=64), nullable=True))
        batch_op.create_unique_constraint(
            "uq_expenses_client_request_id",
            ["client_request_id"],
        )

    op.create_table(
        "branch_staff",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("branch_id", sa.Integer(), nullable=False),
        sa.Column("full_name", sa.String(length=120), nullable=False),
        sa.Column("phone", sa.String(length=20), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("address", sa.String(length=300), nullable=True),
        sa.Column("emergency_contact_name", sa.String(length=120), nullable=True),
        sa.Column("emergency_contact_phone", sa.String(length=20), nullable=True),
        sa.Column("job_role", sa.String(length=80), nullable=False),
        sa.Column("joining_date", sa.Date(), nullable=False),
        sa.Column("monthly_salary", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column("employment_status", sa.String(length=20), server_default="active", nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("can_manage_front_desk", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("can_manage_housekeeping", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("can_manage_maintenance", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("can_handle_cash", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "employment_status IN ('active', 'inactive')",
            name="ck_branch_staff_employment_status_valid",
        ),
        sa.CheckConstraint("monthly_salary >= 0", name="ck_branch_staff_salary_non_negative"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_branch_staff_branch_id", "branch_staff", ["branch_id"], unique=False)
    op.create_index("ix_branch_staff_job_role", "branch_staff", ["job_role"], unique=False)
    op.create_index(
        "ix_branch_staff_employment_status",
        "branch_staff",
        ["employment_status"],
        unique=False,
    )
    op.create_index("ix_branch_staff_created_by", "branch_staff", ["created_by"], unique=False)
    op.create_index(
        "ix_branch_staff_branch_active",
        "branch_staff",
        ["branch_id", "is_active"],
        unique=False,
    )

    op.create_table(
        "staff_attendance",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("branch_id", sa.Integer(), nullable=False),
        sa.Column("staff_id", sa.Integer(), nullable=False),
        sa.Column("attendance_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("check_in_note", sa.String(length=120), nullable=True),
        sa.Column("notes", sa.String(length=300), nullable=True),
        sa.Column("recorded_by", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "status IN ('present', 'absent', 'half_day', 'leave')",
            name="ck_staff_attendance_status_valid",
        ),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["recorded_by"], ["users.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["staff_id"], ["branch_staff.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("staff_id", "attendance_date", name="uq_staff_attendance_staff_date"),
    )
    op.create_index("ix_staff_attendance_branch_id", "staff_attendance", ["branch_id"], unique=False)
    op.create_index("ix_staff_attendance_staff_id", "staff_attendance", ["staff_id"], unique=False)
    op.create_index(
        "ix_staff_attendance_attendance_date",
        "staff_attendance",
        ["attendance_date"],
        unique=False,
    )
    op.create_index(
        "ix_staff_attendance_branch_date",
        "staff_attendance",
        ["branch_id", "attendance_date"],
        unique=False,
    )

    op.create_table(
        "staff_salary_payments",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("branch_id", sa.Integer(), nullable=False),
        sa.Column("staff_id", sa.Integer(), nullable=False),
        sa.Column("pay_period", sa.String(length=7), nullable=False),
        sa.Column("amount", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column("payment_date", sa.Date(), nullable=False),
        sa.Column("payment_method", sa.String(length=40), nullable=False),
        sa.Column("payment_reference", sa.String(length=120), nullable=True),
        sa.Column("notes", sa.String(length=300), nullable=True),
        sa.Column("client_request_id", sa.String(length=64), nullable=True),
        sa.Column("recorded_by", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("amount > 0", name="ck_staff_salary_payments_amount_positive"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["recorded_by"], ["users.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["staff_id"], ["branch_staff.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "client_request_id",
            name="uq_staff_salary_payments_client_request_id",
        ),
    )
    op.create_index(
        "ix_staff_salary_payments_branch_id",
        "staff_salary_payments",
        ["branch_id"],
        unique=False,
    )
    op.create_index(
        "ix_staff_salary_payments_staff_id",
        "staff_salary_payments",
        ["staff_id"],
        unique=False,
    )
    op.create_index(
        "ix_staff_salary_payments_pay_period",
        "staff_salary_payments",
        ["pay_period"],
        unique=False,
    )
    op.create_index(
        "ix_staff_salary_payments_payment_date",
        "staff_salary_payments",
        ["payment_date"],
        unique=False,
    )
    op.create_index(
        "ix_staff_salary_branch_period",
        "staff_salary_payments",
        ["branch_id", "pay_period"],
        unique=False,
    )


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        null_booking_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM dashboard_notifications WHERE booking_id IS NULL")
        ).scalar_one()
        if null_booking_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration c7a8e1f29d10: {null_booking_count} notification(s) have NULL booking_id."
            )

    op.drop_index("ix_staff_salary_branch_period", table_name="staff_salary_payments")
    op.drop_index("ix_staff_salary_payments_payment_date", table_name="staff_salary_payments")
    op.drop_index("ix_staff_salary_payments_pay_period", table_name="staff_salary_payments")
    op.drop_index("ix_staff_salary_payments_staff_id", table_name="staff_salary_payments")
    op.drop_index("ix_staff_salary_payments_branch_id", table_name="staff_salary_payments")
    op.drop_table("staff_salary_payments")

    op.drop_index("ix_staff_attendance_branch_date", table_name="staff_attendance")
    op.drop_index("ix_staff_attendance_attendance_date", table_name="staff_attendance")
    op.drop_index("ix_staff_attendance_staff_id", table_name="staff_attendance")
    op.drop_index("ix_staff_attendance_branch_id", table_name="staff_attendance")
    op.drop_table("staff_attendance")

    op.drop_index("ix_branch_staff_branch_active", table_name="branch_staff")
    op.drop_index("ix_branch_staff_created_by", table_name="branch_staff")
    op.drop_index("ix_branch_staff_employment_status", table_name="branch_staff")
    op.drop_index("ix_branch_staff_job_role", table_name="branch_staff")
    op.drop_index("ix_branch_staff_branch_id", table_name="branch_staff")
    op.drop_table("branch_staff")

    with op.batch_alter_table("expenses", schema=None) as batch_op:
        batch_op.drop_constraint("uq_expenses_client_request_id", type_="unique")
        batch_op.drop_column("client_request_id")

    with op.batch_alter_table("dashboard_notifications", schema=None) as batch_op:
        batch_op.drop_constraint("ck_dashboard_notifications_type_valid", type_="check")
        batch_op.create_check_constraint(
            "ck_dashboard_notifications_type_valid",
            "notification_type IN ('guest_booking_confirmed', 'late_payment_after_cancellation', 'partially_paid_no_show_review')",
        )
        batch_op.drop_constraint("fk_dashboard_notifications_room_id", type_="foreignkey")
        batch_op.drop_index("ix_dashboard_notifications_room_id")
        batch_op.drop_column("room_id")
        batch_op.alter_column(
            "booking_id",
            existing_type=sa.Integer(),
            nullable=False,
        )

    with op.batch_alter_table("users", schema=None) as batch_op:
        batch_op.drop_column("password_changed_at")
        batch_op.drop_column("last_login_at")
        batch_op.drop_column("must_change_password")
