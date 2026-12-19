"""Add PostgreSQL case-insensitive functional unique indexes

Revision ID: b3f9d2a18c44
Revises: f8c2d9a14e70
Create Date: 2026-12-15 10:50:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "b3f9d2a18c44"
down_revision = "f8c2d9a14e70"
branch_labels = None
depends_on = None


_COLLISION_CHECKS: tuple[tuple[str, str], ...] = (
    (
        "users (LOWER(email))",
        "SELECT COUNT(*) FROM (SELECT LOWER(email) FROM users GROUP BY LOWER(email) HAVING COUNT(*) > 1) AS dup",
    ),
    (
        "branches (UPPER(code))",
        "SELECT COUNT(*) FROM (SELECT UPPER(code) FROM branches GROUP BY UPPER(code) HAVING COUNT(*) > 1) AS dup",
    ),
    (
        "room_categories (branch_id, LOWER(name))",
        "SELECT COUNT(*) FROM (SELECT branch_id, LOWER(name) FROM room_categories GROUP BY branch_id, LOWER(name) HAVING COUNT(*) > 1) AS dup",
    ),
    (
        "rooms (branch_id, LOWER(room_number))",
        "SELECT COUNT(*) FROM (SELECT branch_id, LOWER(room_number) FROM rooms GROUP BY branch_id, LOWER(room_number) HAVING COUNT(*) > 1) AS dup",
    ),
)

_PG_CREATE_INDEX_STATEMENTS: tuple[str, ...] = (
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON users (LOWER(email))",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_code_upper ON branches (UPPER(code))",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_room_categories_branch_name_lower ON room_categories (branch_id, LOWER(name))",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_rooms_branch_room_number_lower ON rooms (branch_id, LOWER(room_number))",
)

_PG_DROP_INDEX_STATEMENTS: tuple[str, ...] = (
    "DROP INDEX IF EXISTS uq_rooms_branch_room_number_lower",
    "DROP INDEX IF EXISTS uq_room_categories_branch_name_lower",
    "DROP INDEX IF EXISTS uq_branches_code_upper",
    "DROP INDEX IF EXISTS uq_users_email_lower",
)


def upgrade():
    if context.is_offline_mode():
        if context.get_context().dialect.name == "postgresql":
            for stmt in _PG_CREATE_INDEX_STATEMENTS:
                op.execute(sa.text(stmt))
        return

    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        # MySQL uses utf8mb4_unicode_ci; leave existing MySQL production schema untouched.
        return

    for label, check_sql in _COLLISION_CHECKS:
        dup_groups = bind.execute(sa.text(check_sql)).scalar_one()
        if dup_groups > 0:
            raise RuntimeError(
                f"Cannot create PostgreSQL functional unique index for {label}: "
                f"{dup_groups} case-insensitive duplicate group(s) detected."
            )

    for stmt in _PG_CREATE_INDEX_STATEMENTS:
        op.execute(sa.text(stmt))


def downgrade():
    if context.is_offline_mode():
        if context.get_context().dialect.name == "postgresql":
            for stmt in _PG_DROP_INDEX_STATEMENTS:
                op.execute(sa.text(stmt))
        return

    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    for stmt in _PG_DROP_INDEX_STATEMENTS:
        op.execute(sa.text(stmt))
