import json
from datetime import datetime, timezone
from decimal import Decimal

import sqlalchemy as sa

APPROVED_REAL_BRANCH_NAMES = (
    "Hastinapuram",
    "Panjagutta",
    "Hayathnagar",
    "LB Nagar",
)

APPROVED_INCLUDED_OCCUPANCY = 2
APPROVED_MAX_OCCUPANCY = None  # Never invent; pending explicit owner approval if capped above 2
APPROVED_EXTRA_PERSON_FEE = Decimal("300.00")
PHASE_2D5_AUDIT_NOTE = "Phase 2D.5 approved production pricing configuration"

STANDARD_NON_AC_PACKAGES: tuple[tuple[int, Decimal], ...] = (
    (1, Decimal("999.00")),
    (2, Decimal("599.00")),
    (4, Decimal("699.00")),
    (6, Decimal("799.00")),
    (12, Decimal("999.00")),
    (24, Decimal("1299.00")),
)

STANDARD_AC_PACKAGES: tuple[tuple[int, Decimal], ...] = (
    (2, Decimal("699.00")),
    (4, Decimal("799.00")),
    (6, Decimal("999.00")),
    (12, Decimal("1399.00")),
    (24, Decimal("1599.00")),
)

NON_AC_WEEKDAY_OFFERS: tuple[dict, ...] = (
    {
        "weekday": 0,  # Monday in Asia/Kolkata (IST)
        "duration_hours": 1,
        "package_price": Decimal("99.00"),
        "special_name": "Monday 1-Hour Non-AC Offer",
        "special_inclusions": None,
    },
    {
        "weekday": 3,  # Thursday in Asia/Kolkata (IST)
        "duration_hours": 2,
        "package_price": Decimal("299.00"),
        "special_name": "Thursday 2-Hour Non-AC Offer",
        "special_inclusions": "Includes chicken biryani and a cool drink",
    },
)


def build_approved_rule_specs() -> list[dict]:
    """Return the canonical list of 13 pricing rules applied per approved real branch."""
    specs: list[dict] = []
    for duration_hours, price in STANDARD_NON_AC_PACKAGES:
        specs.append(
            {
                "is_ac": False,
                "duration_hours": duration_hours,
                "package_price": price,
                "included_occupancy": APPROVED_INCLUDED_OCCUPANCY,
                "max_occupancy": APPROVED_MAX_OCCUPANCY,
                "extra_person_fee": APPROVED_EXTRA_PERSON_FEE,
                "weekday": None,
                "special_name": None,
                "special_inclusions": None,
            }
        )
    for duration_hours, price in STANDARD_AC_PACKAGES:
        specs.append(
            {
                "is_ac": True,
                "duration_hours": duration_hours,
                "package_price": price,
                "included_occupancy": APPROVED_INCLUDED_OCCUPANCY,
                "max_occupancy": APPROVED_MAX_OCCUPANCY,
                "extra_person_fee": APPROVED_EXTRA_PERSON_FEE,
                "weekday": None,
                "special_name": None,
                "special_inclusions": None,
            }
        )
    for offer in NON_AC_WEEKDAY_OFFERS:
        specs.append(
            {
                "is_ac": False,
                "duration_hours": offer["duration_hours"],
                "package_price": offer["package_price"],
                "included_occupancy": APPROVED_INCLUDED_OCCUPANCY,
                "max_occupancy": APPROVED_MAX_OCCUPANCY,
                "extra_person_fee": APPROVED_EXTRA_PERSON_FEE,
                "weekday": offer["weekday"],
                "special_name": offer["special_name"],
                "special_inclusions": offer["special_inclusions"],
            }
        )
    return specs


def seed_approved_production_pricing_core(bind) -> dict:
    """Idempotently seed approved HotelHGrand pricing across real branches using a Core connection."""
    branches_rows = bind.execute(
        sa.text(
            "SELECT id, name FROM branches "
            "WHERE name IN ('Hastinapuram', 'Panjagutta', 'Hayathnagar', 'LB Nagar') "
            "ORDER BY id ASC"
        )
    ).all()

    if not branches_rows:
        return {"branches_matched": 0, "rules_created": 0, "rules_skipped": 0}

    owner_row = bind.execute(
        sa.text("SELECT id FROM users WHERE role = 'owner' ORDER BY id ASC LIMIT 1")
    ).first()
    owner_id = int(owner_row[0]) if owner_row is not None else None

    specs = build_approved_rule_specs()
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    rules_created = 0
    rules_skipped = 0

    meta = sa.MetaData()
    rules_table = sa.Table(
        "branch_pricing_rules",
        meta,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("branch_id", sa.Integer),
        sa.Column("category_id", sa.Integer),
        sa.Column("is_ac", sa.Boolean),
        sa.Column("duration_hours", sa.Integer),
        sa.Column("package_price", sa.Numeric(10, 2)),
        sa.Column("included_occupancy", sa.Integer),
        sa.Column("max_occupancy", sa.Integer),
        sa.Column("extra_person_fee", sa.Numeric(10, 2)),
        sa.Column("weekday", sa.Integer),
        sa.Column("special_name", sa.String(120)),
        sa.Column("special_inclusions", sa.String(255)),
        sa.Column("valid_from", sa.DateTime),
        sa.Column("valid_until", sa.DateTime),
        sa.Column("is_active", sa.Boolean),
        sa.Column("created_by_user_id", sa.Integer),
        sa.Column("updated_by_user_id", sa.Integer),
        sa.Column("created_at", sa.DateTime),
        sa.Column("updated_at", sa.DateTime),
    )
    audit_table = sa.Table(
        "pricing_audit_logs",
        meta,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("pricing_rule_id", sa.Integer),
        sa.Column("branch_id", sa.Integer),
        sa.Column("actor_user_id", sa.Integer),
        sa.Column("action", sa.String(32)),
        sa.Column("previous_snapshot", sa.JSON),
        sa.Column("new_snapshot", sa.JSON),
        sa.Column("change_note", sa.String(255)),
        sa.Column("created_at", sa.DateTime),
    )

    for branch_id, _branch_name in branches_rows:
        cat_row = bind.execute(
            sa.text(
                "SELECT id FROM room_categories "
                "WHERE branch_id = :branch_id AND LOWER(name) = 'standard' "
                "ORDER BY id ASC LIMIT 1"
            ),
            {"branch_id": branch_id},
        ).first()
        category_id = int(cat_row[0]) if cat_row is not None else None

        for spec in specs:
            if spec["weekday"] is None:
                existing = bind.execute(
                    sa.text(
                        "SELECT id FROM branch_pricing_rules "
                        "WHERE branch_id = :branch_id "
                        "AND (:category_id IS NULL AND category_id IS NULL OR category_id = :category_id) "
                        "AND is_ac = :is_ac AND duration_hours = :duration_hours "
                        "AND weekday IS NULL AND is_active = 1 LIMIT 1"
                    ),
                    {
                        "branch_id": branch_id,
                        "category_id": category_id,
                        "is_ac": spec["is_ac"],
                        "duration_hours": spec["duration_hours"],
                    },
                ).first()
            else:
                existing = bind.execute(
                    sa.text(
                        "SELECT id FROM branch_pricing_rules "
                        "WHERE branch_id = :branch_id "
                        "AND (:category_id IS NULL AND category_id IS NULL OR category_id = :category_id) "
                        "AND is_ac = :is_ac AND duration_hours = :duration_hours "
                        "AND weekday = :weekday AND is_active = 1 LIMIT 1"
                    ),
                    {
                        "branch_id": branch_id,
                        "category_id": category_id,
                        "is_ac": spec["is_ac"],
                        "duration_hours": spec["duration_hours"],
                        "weekday": spec["weekday"],
                    },
                ).first()

            if existing is not None:
                rules_skipped += 1
                continue

            insert_res = bind.execute(
                rules_table.insert().values(
                    branch_id=branch_id,
                    category_id=category_id,
                    is_ac=spec["is_ac"],
                    duration_hours=spec["duration_hours"],
                    package_price=spec["package_price"],
                    included_occupancy=spec["included_occupancy"],
                    max_occupancy=spec["max_occupancy"],
                    extra_person_fee=spec["extra_person_fee"],
                    weekday=spec["weekday"],
                    special_name=spec["special_name"],
                    special_inclusions=spec["special_inclusions"],
                    valid_from=None,
                    valid_until=None,
                    is_active=True,
                    created_by_user_id=owner_id,
                    updated_by_user_id=owner_id,
                    created_at=now_utc,
                    updated_at=now_utc,
                )
            )
            rule_id = int(insert_res.inserted_primary_key[0])
            snapshot = {
                "id": rule_id,
                "branch_id": branch_id,
                "category_id": category_id,
                "is_ac": bool(spec["is_ac"]),
                "duration_hours": spec["duration_hours"],
                "package_price": float(spec["package_price"]),
                "included_occupancy": spec["included_occupancy"],
                "max_occupancy": spec["max_occupancy"],
                "extra_person_fee": float(spec["extra_person_fee"]),
                "weekday": spec["weekday"],
                "special_name": spec["special_name"],
                "special_inclusions": spec["special_inclusions"],
                "valid_from": None,
                "valid_until": None,
                "is_active": True,
            }
            bind.execute(
                audit_table.insert().values(
                    pricing_rule_id=rule_id,
                    branch_id=branch_id,
                    actor_user_id=owner_id,
                    action="created",
                    previous_snapshot=None,
                    new_snapshot=snapshot,
                    change_note=PHASE_2D5_AUDIT_NOTE,
                    created_at=now_utc,
                )
            )
            rules_created += 1

    return {
        "branches_matched": len(branches_rows),
        "rules_created": rules_created,
        "rules_skipped": rules_skipped,
    }


def seed_approved_production_pricing(session) -> dict:
    """Convenience wrapper executing approved pricing seed against an active SQLAlchemy session."""
    return seed_approved_production_pricing_core(session.connection())
