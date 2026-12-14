import argparse
import os
import sys
from pathlib import Path

from sqlalchemy import func
from sqlalchemy.engine.url import make_url

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Booking, Branch, Payment, Room, RoomCategory, User

ALLOWED_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
ALLOWED_DEV_ENVS = frozenset({"development", "dev", "local", "testing"})
DISALLOWED_ENV_VALUES = frozenset({"production", "prod", "staging"})
STANDARD_CATEGORY_NAME = "Standard"
ROOM_NUMBER_START = 101
ROOM_NUMBER_END = 140
AC_CUTOFF_ROOM_NUMBER = 120

DEV_HYDERABAD_BRANCHES = (
    {
        "name": "HotelHGrand Vanasthalipuram",
        "code": "HGR-HYD-01",
        "address": "Temporary Dev Property, Vanasthalipuram",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
        "postal_code": "500070",
        "phone": "+91-40-40001001",
        "email": "vanasthalipuram@hotelhgrand.in",
        "is_active": True,
        "legacy_codes": ("HGR-HYD-01",),
        "legacy_names": ("HotelHGrand Hyderabad",),
    },
    {
        "name": "HotelHGrand LB Nagar",
        "code": "HGR-HYD-02",
        "address": "Temporary Dev Property, LB Nagar",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
        "postal_code": "500074",
        "phone": "+91-40-40001002",
        "email": "lbnagar@hotelhgrand.in",
        "is_active": True,
        "legacy_codes": ("HGR-BLR-01",),
        "legacy_names": ("HotelHGrand Bengaluru",),
    },
    {
        "name": "HotelHGrand Dilsukhnagar",
        "code": "HGR-HYD-03",
        "address": "Temporary Dev Property, Dilsukhnagar",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
        "postal_code": "500060",
        "phone": "+91-40-40001003",
        "email": "dilsukhnagar@hotelhgrand.in",
        "is_active": True,
        "legacy_codes": ("HGR-CHN-01",),
        "legacy_names": ("HotelHGrand Chennai",),
    },
    {
        "name": "HotelHGrand Kothapet",
        "code": "HGR-HYD-04",
        "address": "Temporary Dev Property, Kothapet",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
        "postal_code": "500035",
        "phone": "+91-40-40001004",
        "email": "kothapet@hotelhgrand.in",
        "is_active": True,
        "legacy_codes": ("HGR-VJA-01",),
        "legacy_names": ("HotelHGrand Vijayawada",),
    },
)


class DevInventorySeedError(RuntimeError):
    """Raised when environment, database host, conflict, or dependency guards fail."""


def validate_dev_environment(app) -> None:
    """Refuse execution outside local development/testing environments and local DB hosts."""
    for env_key in ("APP_ENV", "FLASK_ENV", "ENV"):
        raw_val = os.environ.get(env_key)
        if raw_val is not None and raw_val.strip():
            normalized = raw_val.strip().lower()
            if normalized in DISALLOWED_ENV_VALUES or normalized not in ALLOWED_DEV_ENVS:
                raise DevInventorySeedError(
                    f"Refusing to run dev inventory seed when {env_key}={raw_val!r}."
                )

    app_env = app.config.get("ENV")
    if isinstance(app_env, str) and app_env.strip():
        normalized_cfg_env = app_env.strip().lower()
        if (
            normalized_cfg_env in DISALLOWED_ENV_VALUES
            or normalized_cfg_env not in ALLOWED_DEV_ENVS
        ):
            raise DevInventorySeedError(
                f"Refusing to run dev inventory seed with Flask config ENV={app_env!r}."
            )

    db_uri = app.config.get("SQLALCHEMY_DATABASE_URI")
    if not db_uri:
        raise DevInventorySeedError("SQLALCHEMY_DATABASE_URI is not configured.")

    parsed = make_url(db_uri)
    backend_name = (parsed.get_backend_name() or "").lower()
    if backend_name != "sqlite":
        host = (parsed.host or "").strip().lower()
        if host not in ALLOWED_LOCAL_HOSTS:
            raise DevInventorySeedError(
                f"Refusing to run dev inventory seed against non-local database host {parsed.host!r}."
            )

    db_name = (parsed.database or "").lower()
    if "prod" in db_name:
        raise DevInventorySeedError(
            f"Refusing to run dev inventory seed against database {parsed.database!r}."
        )


def _count_branch_dependencies(branch_id: int) -> dict[str, int]:
    """Count all dependent rows referencing a branch across FK-restricted child tables."""
    return {
        "users": int(
            db.session.execute(
                db.select(func.count(User.id)).where(User.branch_id == branch_id)
            ).scalar_one()
        ),
        "room_categories": int(
            db.session.execute(
                db.select(func.count(RoomCategory.id)).where(RoomCategory.branch_id == branch_id)
            ).scalar_one()
        ),
        "rooms": int(
            db.session.execute(
                db.select(func.count(Room.id)).where(Room.branch_id == branch_id)
            ).scalar_one()
        ),
        "bookings": int(
            db.session.execute(
                db.select(func.count(Booking.id)).where(Booking.branch_id == branch_id)
            ).scalar_one()
        ),
        "payments": int(
            db.session.execute(
                db.select(func.count(Payment.id)).where(Payment.branch_id == branch_id)
            ).scalar_one()
        ),
    }


def _assert_no_branch_dependencies(branch: Branch, action_desc: str) -> None:
    deps = _count_branch_dependencies(branch.id)
    non_zero = {k: v for k, v in deps.items() if v > 0}
    if non_zero:
        detail = ", ".join(f"{k}={v}" for k, v in non_zero.items())
        raise DevInventorySeedError(
            f"Aborting {action_desc} for branch id={branch.id} ({branch.code} / {branch.name!r}) "
            f"because dependent records exist: {detail}."
        )


def _resolve_or_prepare_branch(spec: dict) -> tuple[Branch, str]:
    """Resolve an existing Hyderabad branch, safely repurpose a clean legacy row, or create one."""
    target_code = spec["code"].strip().upper()
    target_name = spec["name"].strip()

    by_code = db.session.execute(
        db.select(Branch).where(Branch.code == target_code)
    ).scalar_one_or_none()
    by_name = db.session.execute(
        db.select(Branch).where(func.lower(Branch.name) == target_name.lower())
    ).scalar_one_or_none()

    if by_code is not None and by_name is not None and by_code.id != by_name.id:
        raise DevInventorySeedError(
            f"Branch conflict for {target_code}: code matches id={by_code.id} "
            f"while name {target_name!r} matches id={by_name.id}."
        )

    if by_code is not None:
        existing_name_norm = (by_code.name or "").strip().lower()
        target_name_norm = target_name.lower()
        legacy_names_norm = {n.strip().lower() for n in spec["legacy_names"]}

        if existing_name_norm == target_name_norm:
            if (by_code.city or "").strip().lower() != spec["city"].lower():
                raise DevInventorySeedError(
                    f"Branch code conflict on {target_code}: existing branch id={by_code.id} "
                    f"({by_code.name!r}) is in city {by_code.city!r}, expected {spec['city']!r}."
                )
            return by_code, "existing"

        if existing_name_norm in legacy_names_norm:
            _assert_no_branch_dependencies(by_code, f"relabeling to {target_name!r}")
            _apply_branch_spec(by_code, spec)
            db.session.flush()
            return by_code, "updated"

        raise DevInventorySeedError(
            f"Branch code conflict on {target_code}: existing branch id={by_code.id} "
            f"has name {by_code.name!r} (city {by_code.city!r}), expected {target_name!r}. "
            "Resolve the conflicting branch record before running dev inventory seed."
        )

    if by_name is not None:
        raise DevInventorySeedError(
            f"Branch name conflict: {target_name!r} already exists on id={by_name.id} "
            f"with unexpected code {by_name.code!r} (expected {target_code})."
        )

    # Check if a clean legacy branch slot can be repurposed in place while preserving its primary key.
    legacy_branch = db.session.execute(
        db.select(Branch).where(
            Branch.code.in_(spec["legacy_codes"])
            | func.lower(Branch.name).in_([n.lower() for n in spec["legacy_names"]])
        )
    ).scalar_one_or_none()

    if legacy_branch is not None:
        _assert_no_branch_dependencies(
            legacy_branch,
            f"updating legacy branch {legacy_branch.code} -> {target_code}",
        )
        _apply_branch_spec(legacy_branch, spec)
        db.session.flush()
        return legacy_branch, "updated"

    branch = Branch(
        name=target_name,
        code=target_code,
        address=spec["address"],
        city=spec["city"],
        state=spec["state"],
        country=spec["country"],
        postal_code=spec["postal_code"],
        phone=spec["phone"],
        email=spec["email"],
        is_active=spec["is_active"],
    )
    db.session.add(branch)
    db.session.flush()
    return branch, "created"


def _apply_branch_spec(branch: Branch, spec: dict) -> None:
    branch.name = spec["name"]
    branch.code = spec["code"]
    branch.address = spec["address"]
    branch.city = spec["city"]
    branch.state = spec["state"]
    branch.country = spec["country"]
    branch.postal_code = spec["postal_code"]
    branch.phone = spec["phone"]
    branch.email = spec["email"]
    branch.is_active = spec["is_active"]


def _ensure_unpriced_standard_category(branch: Branch) -> tuple[RoomCategory, str]:
    """Create the branch's unpriced Standard category if missing, without altering existing rows."""
    existing = db.session.execute(
        db.select(RoomCategory).where(
            RoomCategory.branch_id == branch.id,
            func.lower(RoomCategory.name) == STANDARD_CATEGORY_NAME.lower(),
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing, "existing"

    category = RoomCategory(
        branch_id=branch.id,
        name=STANDARD_CATEGORY_NAME,
        description="Temporary development room category (pricing not configured).",
        base_hourly_rate=None,
        base_full_day_rate=None,
        max_occupancy=2,
        min_booking_hours=1,
        is_active=True,
    )
    db.session.add(category)
    db.session.flush()
    return category, "created"


def _seed_branch_rooms(branch: Branch, category: RoomCategory) -> tuple[int, int]:
    """Idempotently create rooms 101-140 (20 AC, 20 Non-AC) with unconfigured prices."""
    existing_numbers = {
        rn.strip().lower()
        for rn in db.session.execute(
            db.select(Room.room_number).where(Room.branch_id == branch.id)
        )
        .scalars()
        .all()
    }

    created_count = 0
    existing_count = 0

    for num in range(ROOM_NUMBER_START, ROOM_NUMBER_END + 1):
        room_number = str(num)
        if room_number.lower() in existing_numbers:
            existing_count += 1
            continue

        is_ac = num <= AC_CUTOFF_ROOM_NUMBER
        floor = ((num - ROOM_NUMBER_START) // 10) + 1
        room = Room(
            branch_id=branch.id,
            category_id=category.id,
            room_number=room_number,
            floor=floor,
            status="available",
            is_active=True,
            is_ac=is_ac,
            amenities=[],
            hourly_rate=None,
            full_day_rate=None,
            min_booking_hours=None,
            max_occupancy=None,
            notes=None,
        )
        room.branch = branch
        room.category = category
        db.session.add(room)
        created_count += 1

    db.session.flush()
    return created_count, existing_count


def seed_dev_inventory(*, dry_run: bool = False, confirm: bool = False) -> dict[str, int | bool]:
    """Safely seed temporary Hyderabad dev branches, unpriced Standard categories, and 160 rooms."""
    if not dry_run and not confirm:
        raise DevInventorySeedError(
            "Confirmation required: pass --confirm to commit dev inventory changes, or --dry-run to preview safely."
        )

    summary = {
        "dry_run": dry_run,
        "branches_created": 0,
        "branches_updated": 0,
        "branches_existing": 0,
        "categories_created": 0,
        "categories_existing": 0,
        "rooms_created": 0,
        "rooms_existing": 0,
    }

    try:
        for spec in DEV_HYDERABAD_BRANCHES:
            branch, branch_action = _resolve_or_prepare_branch(spec)
            summary[f"branches_{branch_action}"] += 1

            category, cat_action = _ensure_unpriced_standard_category(branch)
            summary[f"categories_{cat_action}"] += 1

            rooms_created, rooms_existing = _seed_branch_rooms(branch, category)
            summary["rooms_created"] += rooms_created
            summary["rooms_existing"] += rooms_existing

            print(
                f"[{branch_action.upper()}] {branch.code} (id={branch.id}, {branch.name}) | "
                f"category={category.name} ({cat_action}, rates=None) | "
                f"rooms: +{rooms_created} created, {rooms_existing} existing"
            )

        if dry_run:
            db.session.rollback()
            print("[DRY-RUN] Rolled back all planned changes; database was not modified.")
        else:
            db.session.commit()
            print("[COMMITTED] Development inventory seed completed.")
    except Exception:
        db.session.rollback()
        raise

    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Development-only temporary inventory seeder (4 Hyderabad branches, "
            "unpriced Standard categories, 160 rooms 101-140)."
        )
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate safety checks and preview changes, then roll back without committing.",
    )
    parser.add_argument(
        "--confirm",
        action="store_true",
        help="Explicitly confirm committing temporary development inventory changes.",
    )
    args = parser.parse_args(argv)

    app = create_app()
    with app.app_context():
        try:
            validate_dev_environment(app)
            summary = seed_dev_inventory(dry_run=args.dry_run, confirm=args.confirm)
        except DevInventorySeedError as exc:
            print(f"[ABORTED] {exc}", file=sys.stderr)
            return 2

    print(
        "Summary: "
        f"branches(created={summary['branches_created']}, updated={summary['branches_updated']}, existing={summary['branches_existing']}), "
        f"categories(created={summary['categories_created']}, existing={summary['categories_existing']}), "
        f"rooms(created={summary['rooms_created']}, existing={summary['rooms_existing']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
