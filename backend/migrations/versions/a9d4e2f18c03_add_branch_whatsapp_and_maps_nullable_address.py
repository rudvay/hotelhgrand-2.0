"""Make branches.address nullable and add whatsapp and google_maps_url columns

Revision ID: a9d4e2f18c03
Revises: f3a9b2c1d405
Create Date: 2026-12-14 14:58:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "a9d4e2f18c03"
down_revision = "f3a9b2c1d405"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("branches", schema=None) as batch_op:
        batch_op.alter_column(
            "address",
            existing_type=sa.String(length=255),
            nullable=True,
        )
        batch_op.add_column(sa.Column("whatsapp", sa.String(length=20), nullable=True))
        batch_op.add_column(sa.Column("google_maps_url", sa.String(length=500), nullable=True))


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        null_address_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM branches WHERE address IS NULL")
        ).scalar_one()
        if null_address_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration a9d4e2f18c03: {null_address_count} branch row(s) "
                "have NULL address values. Populate non-empty addresses before restoring NOT NULL."
            )

    with op.batch_alter_table("branches", schema=None) as batch_op:
        batch_op.drop_column("google_maps_url")
        batch_op.drop_column("whatsapp")
        batch_op.alter_column(
            "address",
            existing_type=sa.String(length=255),
            nullable=False,
        )
