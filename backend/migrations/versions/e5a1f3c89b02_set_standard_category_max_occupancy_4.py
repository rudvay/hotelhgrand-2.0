"""Set max_occupancy = 4 for approved Standard categories across all four real branches

Revision ID: e5a1f3c89b02
Revises: d4f8c1e29a07
Create Date: 2026-12-14 17:29:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "e5a1f3c89b02"
down_revision = "d4f8c1e29a07"
branch_labels = None
depends_on = None


_TARGET_BRANCH_NAMES = ("Hastinapuram", "Panjagutta", "Hayathnagar", "LB Nagar")


def upgrade():
    if context.is_offline_mode():
        return
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "UPDATE room_categories SET max_occupancy = 4 "
            "WHERE LOWER(name) = 'standard' "
            "AND branch_id IN ("
            "  SELECT id FROM branches WHERE name IN :branch_names"
            ")"
        ).bindparams(sa.bindparam("branch_names", expanding=True)),
        {"branch_names": _TARGET_BRANCH_NAMES},
    )


def downgrade():
    if context.is_offline_mode():
        return
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "UPDATE room_categories SET max_occupancy = 2 "
            "WHERE LOWER(name) = 'standard' "
            "AND branch_id IN ("
            "  SELECT id FROM branches WHERE name IN :branch_names"
            ")"
        ).bindparams(sa.bindparam("branch_names", expanding=True)),
        {"branch_names": _TARGET_BRANCH_NAMES},
    )
