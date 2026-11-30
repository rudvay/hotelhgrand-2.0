"""Add payment refund fields

Revision ID: 5330f61f8a2f
Revises: 494ca5c7e1c0
Create Date: 2026-11-28 19:13:14.281862

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = '5330f61f8a2f'
down_revision = '494ca5c7e1c0'
branch_labels = None
depends_on = None


def upgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        partial_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM payments WHERE status = 'partially_refunded'")
        ).scalar_one()
        if partial_count:
            raise RuntimeError(
                f"Cannot infer historical refunded_amount for {partial_count} "
                "existing 'partially_refunded' payment record(s)."
            )

    with op.batch_alter_table('payments', schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                'refunded_amount',
                sa.Numeric(precision=10, scale=2),
                server_default=sa.text('0.00'),
                nullable=False,
            )
        )
        batch_op.add_column(sa.Column('refunded_at', sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column('refund_reason', sa.Text(), nullable=True))

    op.execute(
        sa.text(
            "UPDATE payments SET refunded_amount = amount WHERE status = 'refunded'"
        )
    )
    op.create_check_constraint(
        'ck_payments_refunded_amount_range',
        'payments',
        'refunded_amount >= 0 AND refunded_amount <= amount',
    )


def downgrade():
    op.drop_constraint(
        'ck_payments_refunded_amount_range',
        'payments',
        type_='check',
    )
    with op.batch_alter_table('payments', schema=None) as batch_op:
        batch_op.drop_column('refund_reason')
        batch_op.drop_column('refunded_at')
        batch_op.drop_column('refunded_amount')
