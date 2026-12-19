"""Add Razorpay gateway tables, payment investigation fields, and multi-notification support

Revision ID: d9f3a1b72e40
Revises: c7e4a9d21f18
Create Date: 2026-12-12 09:50:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "d9f3a1b72e40"
down_revision = "c7e4a9d21f18"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                "post_cancellation",
                sa.Boolean(),
                server_default=sa.false(),
                nullable=False,
            )
        )
        batch_op.add_column(
            sa.Column(
                "requires_investigation",
                sa.Boolean(),
                server_default=sa.false(),
                nullable=False,
            )
        )
        batch_op.add_column(
            sa.Column("investigation_status", sa.String(length=40), nullable=True)
        )
        batch_op.create_index(
            "ix_payments_requires_investigation",
            ["requires_investigation"],
            unique=False,
        )
        batch_op.drop_constraint("ck_payments_method_valid", type_="check")
        batch_op.create_check_constraint(
            "ck_payments_method_valid",
            "payment_method IN ('card', 'upi', 'cash', 'bank_transfer', 'wallet', 'netbanking')",
        )
        batch_op.create_check_constraint(
            "ck_payments_investigation_status_valid",
            "investigation_status IS NULL OR investigation_status IN ('late_payment_review', 'resolved')",
        )

    op.create_table(
        "payment_attempts",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("booking_id", sa.Integer(), nullable=False),
        sa.Column("attempt_reference", sa.String(length=40), nullable=False),
        sa.Column(
            "provider",
            sa.String(length=30),
            server_default="razorpay",
            nullable=False,
        ),
        sa.Column("gateway_order_id", sa.String(length=100), nullable=True),
        sa.Column("gateway_payment_id", sa.String(length=100), nullable=True),
        sa.Column("idempotency_key", sa.String(length=80), nullable=False),
        sa.Column("amount_paise", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(length=3), server_default="INR", nullable=False),
        sa.Column(
            "attempt_status",
            sa.String(length=40),
            server_default="initiating",
            nullable=False,
        ),
        sa.Column("payment_id", sa.Integer(), nullable=True),
        sa.Column("reconciliation_status", sa.String(length=50), nullable=True),
        sa.Column("gateway_method", sa.String(length=30), nullable=True),
        sa.Column("failure_code", sa.String(length=64), nullable=True),
        sa.Column("failure_reason_sanitized", sa.String(length=300), nullable=True),
        sa.Column("last_reconciled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("active_slot_booking_id", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("amount_paise > 0", name="ck_payment_attempts_amount_paise_positive"),
        sa.CheckConstraint("currency = 'INR'", name="ck_payment_attempts_currency_inr"),
        sa.CheckConstraint(
            "attempt_status IN ('initiating', 'pending', 'reconciling', 'succeeded', 'failed', 'late_after_cancellation')",
            name="ck_payment_attempts_status_valid",
        ),
        sa.CheckConstraint(
            "reconciliation_status IS NULL OR reconciliation_status IN ('not_needed', 'pending_lookup', 'reconciled_existing_order', 'reconciled_not_created', 'manual_review_required')",
            name="ck_payment_attempts_reconciliation_status_valid",
        ),
        sa.ForeignKeyConstraint(["booking_id"], ["bookings.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["payment_id"], ["payments.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("attempt_reference", name="uq_payment_attempts_attempt_reference"),
        sa.UniqueConstraint(
            "provider",
            "gateway_order_id",
            name="uq_payment_attempts_provider_order_id",
        ),
        sa.UniqueConstraint(
            "provider",
            "gateway_payment_id",
            name="uq_payment_attempts_provider_payment_id",
        ),
        sa.UniqueConstraint(
            "booking_id",
            "idempotency_key",
            name="uq_payment_attempts_booking_idempotency",
        ),
        sa.UniqueConstraint(
            "active_slot_booking_id",
            name="uq_payment_attempts_active_slot_booking_id",
        ),
    )
    op.create_index(
        "ix_payment_attempts_booking_id",
        "payment_attempts",
        ["booking_id"],
        unique=False,
    )
    op.create_index(
        "ix_payment_attempts_attempt_status",
        "payment_attempts",
        ["attempt_status"],
        unique=False,
    )
    op.create_index(
        "ix_payment_attempts_payment_id",
        "payment_attempts",
        ["payment_id"],
        unique=False,
    )
    op.create_index(
        "ix_payment_attempts_booking_status",
        "payment_attempts",
        ["booking_id", "attempt_status"],
        unique=False,
    )

    op.create_table(
        "payment_webhook_events",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("provider", sa.String(length=30), nullable=False),
        sa.Column("provider_event_id", sa.String(length=120), nullable=False),
        sa.Column("event_type", sa.String(length=80), nullable=False),
        sa.Column("gateway_order_id", sa.String(length=100), nullable=True),
        sa.Column("gateway_payment_id", sa.String(length=100), nullable=True),
        sa.Column("attempt_reference", sa.String(length=40), nullable=True),
        sa.Column("amount_paise", sa.Integer(), nullable=True),
        sa.Column("currency", sa.String(length=3), nullable=True),
        sa.Column(
            "processing_status",
            sa.String(length=40),
            server_default="received",
            nullable=False,
        ),
        sa.Column("retry_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("next_retry_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verified_payload_sanitized", sa.JSON(), nullable=False),
        sa.Column("processing_error_sanitized", sa.String(length=300), nullable=True),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "processing_status IN ('received', 'processed', 'unmatched_retry_pending', 'dead_letter_investigation')",
            name="ck_payment_webhook_events_status_valid",
        ),
        sa.CheckConstraint(
            "retry_count >= 0",
            name="ck_payment_webhook_events_retry_count_non_negative",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "provider",
            "provider_event_id",
            name="uq_payment_webhook_events_provider_event",
        ),
    )
    op.create_index(
        "ix_payment_webhook_events_gateway_order_id",
        "payment_webhook_events",
        ["gateway_order_id"],
        unique=False,
    )
    op.create_index(
        "ix_payment_webhook_events_gateway_payment_id",
        "payment_webhook_events",
        ["gateway_payment_id"],
        unique=False,
    )
    op.create_index(
        "ix_payment_webhook_events_attempt_reference",
        "payment_webhook_events",
        ["attempt_reference"],
        unique=False,
    )
    op.create_index(
        "ix_payment_webhook_events_processing_status",
        "payment_webhook_events",
        ["processing_status"],
        unique=False,
    )
    op.create_index(
        "ix_payment_webhook_events_status_next_retry",
        "payment_webhook_events",
        ["processing_status", "next_retry_at"],
        unique=False,
    )

    with op.batch_alter_table("dashboard_notifications", schema=None) as batch_op:
        batch_op.add_column(sa.Column("payment_id", sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column("event_key", sa.String(length=120), nullable=True))
        batch_op.create_index(
            "ix_dashboard_notifications_booking_id",
            ["booking_id"],
            unique=False,
        )
        batch_op.create_index(
            "ix_dashboard_notifications_payment_id",
            ["payment_id"],
            unique=False,
        )
        batch_op.create_foreign_key(
            "fk_dashboard_notifications_payment_id",
            "payments",
            ["payment_id"],
            ["id"],
            ondelete="SET NULL",
        )

    if not context.is_offline_mode():
        bind = op.get_bind()
        if bind.dialect.name == "mysql":
            op.execute(
                sa.text(
                    "UPDATE dashboard_notifications "
                    "SET event_key = CONCAT(notification_type, ':', booking_id) "
                    "WHERE event_key IS NULL"
                )
            )
        else:
            op.execute(
                sa.text(
                    "UPDATE dashboard_notifications "
                    "SET event_key = notification_type || ':' || CAST(booking_id AS TEXT) "
                    "WHERE event_key IS NULL"
                )
            )

    with op.batch_alter_table("dashboard_notifications", schema=None) as batch_op:
        batch_op.alter_column(
            "event_key",
            existing_type=sa.String(length=120),
            nullable=False,
        )
        batch_op.drop_constraint("uq_dashboard_notifications_booking_id", type_="unique")
        batch_op.create_unique_constraint(
            "uq_dashboard_notifications_event_key",
            ["event_key"],
        )
        batch_op.drop_constraint("ck_dashboard_notifications_type_valid", type_="check")
        batch_op.create_check_constraint(
            "ck_dashboard_notifications_type_valid",
            "notification_type IN ('guest_booking_confirmed', 'late_payment_after_cancellation', 'partially_paid_no_show_review')",
        )


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        attempt_count = bind.execute(sa.text("SELECT COUNT(*) FROM payment_attempts")).scalar_one()
        if attempt_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration d9f3a1b72e40: {attempt_count} payment_attempt row(s) exist."
            )
        webhook_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM payment_webhook_events")
        ).scalar_one()
        if webhook_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration d9f3a1b72e40: {webhook_count} payment_webhook_event row(s) exist."
            )
        netbanking_count = bind.execute(
            sa.text(
                "SELECT COUNT(*) FROM payments WHERE payment_method = 'netbanking' "
                "OR post_cancellation IS TRUE OR requires_investigation IS TRUE"
            )
        ).scalar_one()
        if netbanking_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration d9f3a1b72e40: {netbanking_count} payment row(s) use Stage 5B.2C.4B columns/methods."
            )
        extra_notif_count = bind.execute(
            sa.text(
                "SELECT COUNT(*) FROM dashboard_notifications "
                "WHERE notification_type <> 'guest_booking_confirmed'"
            )
        ).scalar_one()
        if extra_notif_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration d9f3a1b72e40: {extra_notif_count} Stage 5B.2C.4B notification(s) exist."
            )
        dup_booking_notif_count = bind.execute(
            sa.text(
                "SELECT COUNT(*) FROM ("
                "SELECT booking_id FROM dashboard_notifications GROUP BY booking_id HAVING COUNT(*) > 1"
                ") AS dup_bookings"
            )
        ).scalar_one()
        if dup_booking_notif_count > 0:
            raise RuntimeError(
                "Cannot downgrade migration d9f3a1b72e40: multiple notifications exist for a single booking_id."
            )

    with op.batch_alter_table("dashboard_notifications", schema=None) as batch_op:
        batch_op.drop_constraint("ck_dashboard_notifications_type_valid", type_="check")
        batch_op.create_check_constraint(
            "ck_dashboard_notifications_type_valid",
            "notification_type IN ('guest_booking_confirmed')",
        )
        batch_op.drop_constraint("uq_dashboard_notifications_event_key", type_="unique")
        batch_op.create_unique_constraint(
            "uq_dashboard_notifications_booking_id",
            ["booking_id"],
        )
        batch_op.alter_column(
            "event_key",
            existing_type=sa.String(length=120),
            nullable=True,
        )

    with op.batch_alter_table("dashboard_notifications", schema=None) as batch_op:
        batch_op.drop_constraint("fk_dashboard_notifications_payment_id", type_="foreignkey")
        batch_op.drop_index("ix_dashboard_notifications_payment_id")
        batch_op.drop_index("ix_dashboard_notifications_booking_id")
        batch_op.drop_column("event_key")
        batch_op.drop_column("payment_id")

    op.drop_index(
        "ix_payment_webhook_events_status_next_retry",
        table_name="payment_webhook_events",
    )
    op.drop_index(
        "ix_payment_webhook_events_processing_status",
        table_name="payment_webhook_events",
    )
    op.drop_index(
        "ix_payment_webhook_events_attempt_reference",
        table_name="payment_webhook_events",
    )
    op.drop_index(
        "ix_payment_webhook_events_gateway_payment_id",
        table_name="payment_webhook_events",
    )
    op.drop_index(
        "ix_payment_webhook_events_gateway_order_id",
        table_name="payment_webhook_events",
    )
    op.drop_table("payment_webhook_events")

    op.drop_index("ix_payment_attempts_booking_status", table_name="payment_attempts")
    op.drop_index("ix_payment_attempts_payment_id", table_name="payment_attempts")
    op.drop_index("ix_payment_attempts_attempt_status", table_name="payment_attempts")
    op.drop_index("ix_payment_attempts_booking_id", table_name="payment_attempts")
    op.drop_table("payment_attempts")

    with op.batch_alter_table("payments", schema=None) as batch_op:
        batch_op.drop_constraint("ck_payments_investigation_status_valid", type_="check")
        batch_op.drop_constraint("ck_payments_method_valid", type_="check")
        batch_op.create_check_constraint(
            "ck_payments_method_valid",
            "payment_method IN ('card', 'upi', 'cash', 'bank_transfer', 'wallet')",
        )
        batch_op.drop_index("ix_payments_requires_investigation")
        batch_op.drop_column("investigation_status")
        batch_op.drop_column("requires_investigation")
        batch_op.drop_column("post_cancellation")
