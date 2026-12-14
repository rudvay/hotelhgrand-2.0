"""Add branch pricing rules, audit logs, and booking price snapshot columns

Revision ID: c2e7b4a9d810
Revises: a9d4e2f18c03
Create Date: 2026-12-14 15:56:00.000000

"""
from alembic import context, op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "c2e7b4a9d810"
down_revision = "a9d4e2f18c03"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "branch_pricing_rules",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("branch_id", sa.Integer(), nullable=False),
        sa.Column("category_id", sa.Integer(), nullable=True),
        sa.Column("is_ac", sa.Boolean(), nullable=False),
        sa.Column("duration_hours", sa.Integer(), nullable=False),
        sa.Column("package_price", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column(
            "included_occupancy",
            sa.Integer(),
            server_default=sa.text("2"),
            nullable=False,
        ),
        sa.Column("max_occupancy", sa.Integer(), nullable=True),
        sa.Column("extra_person_fee", sa.Numeric(precision=10, scale=2), nullable=True),
        sa.Column(
            "weekday",
            sa.Integer(),
            nullable=True,
            comment="0=Monday .. 6=Sunday in Asia/Kolkata; NULL applies to all days unless a weekday special overrides.",
        ),
        sa.Column("special_name", sa.String(length=120), nullable=True),
        sa.Column("special_inclusions", sa.String(length=255), nullable=True),
        sa.Column("valid_from", sa.DateTime(timezone=True), nullable=True),
        sa.Column("valid_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "is_active",
            sa.Boolean(),
            server_default=sa.text("1"),
            nullable=False,
        ),
        sa.Column("created_by_user_id", sa.Integer(), nullable=True),
        sa.Column("updated_by_user_id", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.CheckConstraint("duration_hours >= 1", name="ck_bpr_duration_hours_positive"),
        sa.CheckConstraint("package_price > 0", name="ck_bpr_package_price_positive"),
        sa.CheckConstraint("included_occupancy >= 1", name="ck_bpr_included_occ_positive"),
        sa.CheckConstraint(
            "max_occupancy IS NULL OR max_occupancy >= included_occupancy",
            name="ck_bpr_max_occ_valid",
        ),
        sa.CheckConstraint(
            "extra_person_fee IS NULL OR extra_person_fee >= 0",
            name="ck_bpr_extra_person_fee_non_negative",
        ),
        sa.CheckConstraint(
            "weekday IS NULL OR (weekday >= 0 AND weekday <= 6)",
            name="ck_bpr_weekday_range",
        ),
        sa.CheckConstraint(
            "valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from",
            name="ck_bpr_validity_window",
        ),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["category_id"], ["room_categories.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["updated_by_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("branch_pricing_rules", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_branch_pricing_rules_branch_id"), ["branch_id"], unique=False)
        batch_op.create_index(batch_op.f("ix_branch_pricing_rules_category_id"), ["category_id"], unique=False)
        batch_op.create_index(
            "ix_bpr_lookup",
            ["branch_id", "is_ac", "duration_hours", "is_active", "weekday"],
            unique=False,
        )

    op.create_table(
        "pricing_audit_logs",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("pricing_rule_id", sa.Integer(), nullable=True),
        sa.Column("branch_id", sa.Integer(), nullable=False),
        sa.Column("actor_user_id", sa.Integer(), nullable=True),
        sa.Column("action", sa.String(length=32), nullable=False),
        sa.Column("previous_snapshot", sa.JSON(), nullable=True),
        sa.Column("new_snapshot", sa.JSON(), nullable=True),
        sa.Column("change_note", sa.String(length=255), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "action IN ('created', 'updated', 'activated', 'deactivated', 'deleted')",
            name="ck_pricing_audit_action_valid",
        ),
        sa.ForeignKeyConstraint(["actor_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["pricing_rule_id"], ["branch_pricing_rules.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("pricing_audit_logs", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_pricing_audit_logs_branch_id"), ["branch_id"], unique=False)
        batch_op.create_index(batch_op.f("ix_pricing_audit_logs_pricing_rule_id"), ["pricing_rule_id"], unique=False)
        batch_op.create_index("ix_pricing_audit_branch_created", ["branch_id", "created_at"], unique=False)

    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.add_column(sa.Column("pricing_rule_id", sa.Integer(), nullable=True))
        batch_op.add_column(
            sa.Column(
                "pricing_mode",
                sa.String(length=24),
                server_default="hourly",
                nullable=False,
            )
        )
        batch_op.add_column(sa.Column("base_package_price", sa.Numeric(precision=10, scale=2), nullable=True))
        batch_op.add_column(
            sa.Column(
                "extra_person_count",
                sa.Integer(),
                server_default=sa.text("0"),
                nullable=False,
            )
        )
        batch_op.add_column(
            sa.Column(
                "extra_person_fee_total",
                sa.Numeric(precision=10, scale=2),
                server_default=sa.text("0.00"),
                nullable=False,
            )
        )
        batch_op.add_column(sa.Column("pricing_snapshot", sa.JSON(), nullable=True))
        batch_op.create_index(batch_op.f("ix_bookings_pricing_rule_id"), ["pricing_rule_id"], unique=False)
        batch_op.create_foreign_key(
            "fk_bookings_pricing_rule_id",
            "branch_pricing_rules",
            ["pricing_rule_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade():
    if not context.is_offline_mode():
        bind = op.get_bind()
        bpr_count = bind.execute(sa.text("SELECT COUNT(*) FROM branch_pricing_rules")).scalar_one()
        audit_count = bind.execute(sa.text("SELECT COUNT(*) FROM pricing_audit_logs")).scalar_one()
        booking_ref_count = bind.execute(
            sa.text("SELECT COUNT(*) FROM bookings WHERE pricing_rule_id IS NOT NULL")
        ).scalar_one()
        if bpr_count > 0 or audit_count > 0 or booking_ref_count > 0:
            raise RuntimeError(
                "Cannot downgrade migration c2e7b4a9d810 while pricing rules, pricing audit logs, "
                "or booking pricing references exist."
            )

    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.drop_constraint("fk_bookings_pricing_rule_id", type_="foreignkey")
        batch_op.drop_index(batch_op.f("ix_bookings_pricing_rule_id"))
        batch_op.drop_column("pricing_snapshot")
        batch_op.drop_column("extra_person_fee_total")
        batch_op.drop_column("extra_person_count")
        batch_op.drop_column("base_package_price")
        batch_op.drop_column("pricing_mode")
        batch_op.drop_column("pricing_rule_id")

    with op.batch_alter_table("pricing_audit_logs", schema=None) as batch_op:
        batch_op.drop_index("ix_pricing_audit_branch_created")
        batch_op.drop_index(batch_op.f("ix_pricing_audit_logs_pricing_rule_id"))
        batch_op.drop_index(batch_op.f("ix_pricing_audit_logs_branch_id"))
    op.drop_table("pricing_audit_logs")

    with op.batch_alter_table("branch_pricing_rules", schema=None) as batch_op:
        batch_op.drop_index("ix_bpr_lookup")
        batch_op.drop_index(batch_op.f("ix_branch_pricing_rules_category_id"))
        batch_op.drop_index(batch_op.f("ix_branch_pricing_rules_branch_id"))
    op.drop_table("branch_pricing_rules")
