"""Allow nullable base rates on room categories

Revision ID: e7b2a4c91f08
Revises: d91ac2817c92
Create Date: 2026-12-04 15:20:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'e7b2a4c91f08'
down_revision = 'd91ac2817c92'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('room_categories', schema=None) as batch_op:
        batch_op.drop_constraint('ck_room_categories_hourly_rate_non_negative', type_='check')
        batch_op.drop_constraint('ck_room_categories_full_day_rate_non_negative', type_='check')
        batch_op.alter_column(
            'base_hourly_rate',
            existing_type=sa.Numeric(precision=10, scale=2),
            nullable=True,
        )
        batch_op.alter_column(
            'base_full_day_rate',
            existing_type=sa.Numeric(precision=10, scale=2),
            nullable=True,
        )
        batch_op.create_check_constraint(
            'ck_room_categories_hourly_rate_non_negative',
            'base_hourly_rate IS NULL OR base_hourly_rate >= 0',
        )
        batch_op.create_check_constraint(
            'ck_room_categories_full_day_rate_non_negative',
            'base_full_day_rate IS NULL OR base_full_day_rate >= 0',
        )


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        null_rate_count = bind.execute(
            sa.text(
                "SELECT COUNT(*) FROM room_categories "
                "WHERE base_hourly_rate IS NULL OR base_full_day_rate IS NULL"
            )
        ).scalar_one()
        if null_rate_count > 0:
            raise RuntimeError(
                f"Cannot downgrade migration e7b2a4c91f08: {null_rate_count} room_categorie(s) "
                "currently have NULL base_hourly_rate or base_full_day_rate. "
                "Configure non-null rates on those categories before downgrading."
            )

    with op.batch_alter_table('room_categories', schema=None) as batch_op:
        batch_op.drop_constraint('ck_room_categories_full_day_rate_non_negative', type_='check')
        batch_op.drop_constraint('ck_room_categories_hourly_rate_non_negative', type_='check')
        batch_op.alter_column(
            'base_hourly_rate',
            existing_type=sa.Numeric(precision=10, scale=2),
            nullable=False,
        )
        batch_op.alter_column(
            'base_full_day_rate',
            existing_type=sa.Numeric(precision=10, scale=2),
            nullable=False,
        )
        batch_op.create_check_constraint(
            'ck_room_categories_hourly_rate_non_negative',
            'base_hourly_rate >= 0',
        )
        batch_op.create_check_constraint(
            'ck_room_categories_full_day_rate_non_negative',
            'base_full_day_rate >= 0',
        )
