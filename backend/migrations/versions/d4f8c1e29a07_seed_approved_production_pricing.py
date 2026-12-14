"""Seed owner-approved HotelHGrand production pricing rules across all four real branches

Revision ID: d4f8c1e29a07
Revises: c2e7b4a9d810
Create Date: 2026-12-14 16:56:00.000000

"""
from alembic import context, op
import sqlalchemy as sa

from app.services.production_pricing_seed import (
    PHASE_2D5_AUDIT_NOTE,
    seed_approved_production_pricing_core,
)

# revision identifiers, used by Alembic.
revision = "d4f8c1e29a07"
down_revision = "c2e7b4a9d810"
branch_labels = None
depends_on = None


def upgrade():
    if context.is_offline_mode():
        return
    bind = op.get_bind()
    seed_approved_production_pricing_core(bind)


def downgrade():
    if context.is_offline_mode():
        return
    bind = op.get_bind()
    rule_ids = [
        row[0]
        for row in bind.execute(
            sa.text(
                "SELECT pricing_rule_id FROM pricing_audit_logs "
                "WHERE change_note = :note AND pricing_rule_id IS NOT NULL"
            ),
            {"note": PHASE_2D5_AUDIT_NOTE},
        ).all()
    ]
    if rule_ids:
        booking_refs = bind.execute(
            sa.text("SELECT COUNT(*) FROM bookings WHERE pricing_rule_id IN :ids").bindparams(
                sa.bindparam("ids", expanding=True)
            ),
            {"ids": rule_ids},
        ).scalar_one()
        if booking_refs > 0:
            raise RuntimeError(
                "Cannot downgrade migration d4f8c1e29a07 while bookings reference Phase 2D.5 pricing rules."
            )
        bind.execute(
            sa.text("DELETE FROM pricing_audit_logs WHERE change_note = :note"),
            {"note": PHASE_2D5_AUDIT_NOTE},
        )
        bind.execute(
            sa.text("DELETE FROM branch_pricing_rules WHERE id IN :ids").bindparams(
                sa.bindparam("ids", expanding=True)
            ),
            {"ids": rule_ids},
        )
