"""Allow nullable password_hash for walk-in customers

Revision ID: d91ac2817c92
Revises: f470410aa9be
Create Date: 2026-12-03 23:25:17.830204

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'd91ac2817c92'
down_revision = 'f470410aa9be'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.alter_column(
            'password_hash',
            existing_type=sa.String(length=255),
            nullable=True,
        )


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        null_pw_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM users WHERE password_hash IS NULL")
        ).scalar_one()
        if null_pw_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration d91ac2817c92: {null_pw_count} user(s) currently have "
                "NULL password_hash. Set passwords on those accounts before downgrading."
            )

    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.alter_column(
            'password_hash',
            existing_type=sa.String(length=255),
            nullable=False,
        )
