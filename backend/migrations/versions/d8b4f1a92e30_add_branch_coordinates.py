"""Add branch geographical coordinates

Revision ID: d8b4f1a92e30
Revises: c7a8e1f29d10
Create Date: 2026-12-19 13:10:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "d8b4f1a92e30"
down_revision = "c7a8e1f29d10"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("branches", schema=None) as batch_op:
        batch_op.add_column(sa.Column("latitude", sa.Numeric(precision=10, scale=7), nullable=True))
        batch_op.add_column(sa.Column("longitude", sa.Numeric(precision=10, scale=7), nullable=True))
        batch_op.create_check_constraint(
            "ck_branches_latitude_range",
            "latitude IS NULL OR (latitude >= -90 AND latitude <= 90)",
        )
        batch_op.create_check_constraint(
            "ck_branches_longitude_range",
            "longitude IS NULL OR (longitude >= -180 AND longitude <= 180)",
        )


def downgrade():
    with op.batch_alter_table("branches", schema=None) as batch_op:
        batch_op.drop_constraint("ck_branches_longitude_range", type_="check")
        batch_op.drop_constraint("ck_branches_latitude_range", type_="check")
        batch_op.drop_column("longitude")
        batch_op.drop_column("latitude")
