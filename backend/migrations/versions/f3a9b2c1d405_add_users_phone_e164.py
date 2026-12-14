"""Add nullable canonical phone_e164 column and unique constraint to users

Revision ID: f3a9b2c1d405
Revises: e1b4c8d92a11
Create Date: 2026-12-14 10:35:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "f3a9b2c1d405"
down_revision = "e1b4c8d92a11"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("users", schema=None) as batch_op:
        batch_op.add_column(sa.Column("phone_e164", sa.String(length=20), nullable=True))
        batch_op.create_unique_constraint("uq_users_phone_e164", ["phone_e164"])


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        populated_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM users WHERE phone_e164 IS NOT NULL")
        ).scalar_one()
        if populated_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration f3a9b2c1d405: {populated_count} user row(s) "
                "have populated phone_e164 values. Clear or archive canonical values before downgrading."
            )

    with op.batch_alter_table("users", schema=None) as batch_op:
        batch_op.drop_constraint("uq_users_phone_e164", type_="unique")
        batch_op.drop_column("phone_e164")
