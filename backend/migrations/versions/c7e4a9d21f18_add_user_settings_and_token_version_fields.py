"""Add token_version and pending email verification fields to users

Revision ID: c7e4a9d21f18
Revises: a4d8c2e19b30
Create Date: 2026-12-11 16:05:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "c7e4a9d21f18"
down_revision = "a4d8c2e19b30"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("users", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("token_version", sa.Integer(), server_default=sa.text("1"), nullable=False)
        )
        batch_op.add_column(
            sa.Column("pending_email", sa.String(length=255), nullable=True)
        )
        batch_op.add_column(
            sa.Column("pending_email_token_hash", sa.String(length=64), nullable=True)
        )
        batch_op.add_column(
            sa.Column("pending_email_expires_at", sa.DateTime(timezone=True), nullable=True)
        )


def downgrade():
    with op.batch_alter_table("users", schema=None) as batch_op:
        batch_op.drop_column("pending_email_expires_at")
        batch_op.drop_column("pending_email_token_hash")
        batch_op.drop_column("pending_email")
        batch_op.drop_column("token_version")
