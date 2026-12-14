"""Add booking_idempotency_records table for atomic guest booking recovery

Revision ID: e1b4c8d92a11
Revises: d9f3a1b72e40
Create Date: 2026-12-13 18:15:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "e1b4c8d92a11"
down_revision = "d9f3a1b72e40"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "booking_idempotency_records",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("idempotency_key", sa.String(length=64), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("booking_id", sa.Integer(), nullable=False),
        sa.Column("token_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "LENGTH(request_hash) = 64",
            name="ck_booking_idempotency_records_hash_len",
        ),
        sa.ForeignKeyConstraint(
            ["booking_id"],
            ["bookings.id"],
            name="fk_booking_idempotency_records_booking_id",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "idempotency_key",
            name="uq_booking_idempotency_records_key",
        ),
        sa.UniqueConstraint(
            "booking_id",
            name="uq_booking_idempotency_records_booking_id",
        ),
    )
    op.create_index(
        "ix_booking_idempotency_records_created_at",
        "booking_idempotency_records",
        ["created_at"],
        unique=False,
    )


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        record_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM booking_idempotency_records")
        ).scalar_one()
        if record_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration e1b4c8d92a11: {record_count} booking_idempotency_record(s) "
                "exist. Clear or archive records before downgrading."
            )

    op.drop_index(
        "ix_booking_idempotency_records_created_at",
        table_name="booking_idempotency_records",
    )
    op.drop_table("booking_idempotency_records")
