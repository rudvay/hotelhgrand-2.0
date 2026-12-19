"""Strictly development-only inventory verification and variable room seeder.

Safety invariants enforced by this script:
1. Standalone CLI tool only; never imported or invoked during application startup.
2. Refuses to run outside local/development environments or against non-local DB hosts.
3. Enforces the four approved HotelHGrand branches only:
   Hastinapuram (HGR-HYD-01), Panjagutta (HGR-HYD-02),
   Hayathnagar (HGR-HYD-03), and LB Nagar (HGR-HYD-04).
4. Never repurposes, renames, or mutates legacy/ambiguous branches or historical
   branch IDs/bookings; fails closed with dependency counts so an approved audit
   and ID mapping must happen first.
5. Never invents branch addresses, phone numbers, emails, room counts, or prices,
   and never creates hardcoded 40-room (101-140) inventories.
6. Preserves all existing branches, room inventory, historical bookings, and
   authoritative pricing rules/rates untouched.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
from typing import Any

from sqlalchemy.engine.url import make_url

from app import create_app
from app.extensions import db
from app.models import (
    ROOM_STATUSES,
    Booking,
    Branch,
    BranchPricingRule,
    CustomerFeedback,
    DashboardNotification,
    Expense,
    Payment,
    PricingAuditLog,
    Room,
    RoomCategory,
    User,
)

ALLOWED_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
ALLOWED_DEV_ENVS = frozenset({"development", "dev", "local", "testing"})
DISALLOWED_ENV_VALUES = frozenset({"production", "prod", "staging"})
STANDARD_CATEGORY_NAME = "Standard"

# Only the four approved HotelHGrand branches and their canonical identity fields.
# Contact details (phone, address, email) and variable room counts are intentionally
# omitted so they are never fabricated.
APPROVED_BRANCH_IDENTITIES: tuple[dict[str, str], ...] = (
    {
        "code": "HGR-HYD-01",
        "name": "Hastinapuram",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
    },
    {
        "code": "HGR-HYD-02",
        "name": "Panjagutta",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
    },
    {
        "code": "HGR-HYD-03",
        "name": "Hayathnagar",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
    },
    {
        "code": "HGR-HYD-04",
        "name": "LB Nagar",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
    },
)

APPROVED_BY_CODE = {item["code"].upper(): item for item in APPROVED_BRANCH_IDENTITIES}
APPROVED_BY_NAME = {item["name"].lower(): item for item in APPROVED_BRANCH_IDENTITIES}

FORBIDDEN_PRICING_KEYS = frozenset(
    {
        "hourly_rate",
        "full_day_rate",
        "base_hourly_rate",
        "base_full_day_rate",
        "price",
        "prices",
        "rate",
        "rates",
        "pricing",
        "pricing_rules",
    }
)
ALLOWED_BRANCH_MANIFEST_KEYS = frozenset(
    {"phone", "address", "email", "postal_code", "whatsapp", "google_maps_url", "is_active"}
)
ALLOWED_ROOM_MANIFEST_KEYS = frozenset(
    {"room_number", "is_ac", "floor", "category_name", "status", "is_active", "amenities", "notes"}
)


class DevInventorySeedError(RuntimeError):
    """Raised when environment, branch identity, dependency, or manifest checks fail."""


def _normalize_text(value: str | None) -> str:
    return (value or "").strip()


def validate_dev_environment(app) -> dict[str, str]:
    """Ensure execution happens strictly against an explicit local/dev/test target."""
    env_candidates = {
        "APP_ENV": _normalize_text(os.getenv("APP_ENV")).lower(),
        "FLASK_ENV": _normalize_text(os.getenv("FLASK_ENV")).lower(),
        "ENV": _normalize_text(os.getenv("ENV")).lower(),
        "app.config['ENV']": _normalize_text(str(app.config.get("ENV") or "")).lower(),
    }

    for source_name, value in env_candidates.items():
        if value in DISALLOWED_ENV_VALUES:
            raise DevInventorySeedError(
                f"Refusing to run in disallowed environment ({source_name}={value!r})."
            )
        if value and value not in ALLOWED_DEV_ENVS:
            raise DevInventorySeedError(
                f"Refusing to run with unrecognized environment ({source_name}={value!r}). "
                f"Allowed values: {sorted(ALLOWED_DEV_ENVS)}."
            )

    has_allowed_env = any(value in ALLOWED_DEV_ENVS for value in env_candidates.values())
    if not has_allowed_env and not bool(app.config.get("TESTING")) and not bool(app.debug):
        raise DevInventorySeedError(
            "Refusing to run without an explicit development/local/testing environment setting."
        )

    uri = _normalize_text(str(app.config.get("SQLALCHEMY_DATABASE_URI") or ""))
    if not uri:
        raise DevInventorySeedError("SQLALCHEMY_DATABASE_URI is not configured.")

    parsed = make_url(uri)
    backend_name = parsed.get_backend_name()
    db_name = _normalize_text(parsed.database)
    if "prod" in db_name.lower():
        raise DevInventorySeedError(
            "Refusing to run against a database whose name references 'prod'."
        )

    if backend_name == "sqlite":
        return {"backend": backend_name, "host": "local-sqlite", "database": db_name or ":memory:"}

    host = _normalize_text(parsed.host).strip("[]").lower()
    if host not in ALLOWED_LOCAL_HOSTS:
        raise DevInventorySeedError(
            f"Refusing to run against non-local database host {host!r}. "
            f"Allowed hosts: {sorted(ALLOWED_LOCAL_HOSTS)}."
        )

    return {"backend": backend_name, "host": host, "database": db_name or "(default)"}


def _count_branch_dependencies(branch_id: int) -> dict[str, int]:
    """Count all FK-protected operational/historical records attached to a branch."""
    counts = {
        "users": int(User.query.filter_by(branch_id=branch_id).count()),
        "room_categories": int(RoomCategory.query.filter_by(branch_id=branch_id).count()),
        "rooms": int(Room.query.filter_by(branch_id=branch_id).count()),
        "bookings": int(Booking.query.filter_by(branch_id=branch_id).count()),
        "payments": int(Payment.query.filter_by(branch_id=branch_id).count()),
        "branch_pricing_rules": int(
            BranchPricingRule.query.filter_by(branch_id=branch_id).count()
        ),
        "pricing_audit_logs": int(PricingAuditLog.query.filter_by(branch_id=branch_id).count()),
        "expenses": int(Expense.query.filter_by(branch_id=branch_id).count()),
        "customer_feedbacks": int(CustomerFeedback.query.filter_by(branch_id=branch_id).count()),
        "dashboard_notifications": int(
            DashboardNotification.query.filter_by(branch_id=branch_id).count()
        ),
    }
    return counts


def _validate_manifest(manifest: dict[str, Any] | None) -> tuple[dict[str, dict], dict[str, list[dict]]]:
    """Validate optional verified branch metadata and variable room inventory manifest."""
    if manifest is None:
        return {}, {}
    if not isinstance(manifest, dict):
        raise DevInventorySeedError("Inventory manifest must be a JSON object.")

    allowed_top_keys = frozenset({"branches", "rooms"})
    unknown_top = set(manifest.keys()) - allowed_top_keys
    if unknown_top:
        raise DevInventorySeedError(
            f"Unsupported top-level keys in inventory manifest: {sorted(unknown_top)}."
        )

    branch_meta: dict[str, dict[str, Any]] = {}
    raw_branches = manifest.get("branches")
    if raw_branches is not None:
        if not isinstance(raw_branches, dict):
            raise DevInventorySeedError("Manifest 'branches' must be a mapping keyed by branch code.")
        for raw_code, entry in raw_branches.items():
            code = _normalize_text(str(raw_code)).upper()
            if code not in APPROVED_BY_CODE:
                raise DevInventorySeedError(
                    f"Manifest branch code {raw_code!r} is not one of the four approved "
                    f"HotelHGrand branches ({sorted(APPROVED_BY_CODE)})."
                )
            if not isinstance(entry, dict):
                raise DevInventorySeedError(f"Manifest entry for branch {code} must be an object.")
            forbidden = set(entry.keys()) & FORBIDDEN_PRICING_KEYS
            if forbidden:
                raise DevInventorySeedError(
                    f"Manifest branch {code} cannot specify pricing fields {sorted(forbidden)}; "
                    "authoritative pricing rules must not be overwritten."
                )
            unknown_keys = set(entry.keys()) - ALLOWED_BRANCH_MANIFEST_KEYS
            if unknown_keys:
                raise DevInventorySeedError(
                    f"Unsupported fields for manifest branch {code}: {sorted(unknown_keys)}."
                )
            phone = _normalize_text(str(entry.get("phone") or ""))
            if not phone:
                raise DevInventorySeedError(
                    f"Manifest branch {code} requires a verified non-empty 'phone' value."
                )
            cleaned_entry = dict(entry)
            cleaned_entry["phone"] = phone
            branch_meta[code] = cleaned_entry

    room_lists: dict[str, list[dict[str, Any]]] = {}
    raw_rooms = manifest.get("rooms")
    if raw_rooms is not None:
        if not isinstance(raw_rooms, dict):
            raise DevInventorySeedError("Manifest 'rooms' must be a mapping keyed by branch code.")
        for raw_code, items in raw_rooms.items():
            code = _normalize_text(str(raw_code)).upper()
            if code not in APPROVED_BY_CODE:
                raise DevInventorySeedError(
                    f"Manifest room list references unapproved branch code {raw_code!r}."
                )
            if not isinstance(items, list):
                raise DevInventorySeedError(
                    f"Manifest rooms for branch {code} must be a list of room definitions."
                )
            seen_numbers: set[str] = set()
            normalized_items: list[dict[str, Any]] = []
            for idx, item in enumerate(items):
                if not isinstance(item, dict):
                    raise DevInventorySeedError(
                        f"Manifest room #{idx + 1} for branch {code} must be an object."
                    )
                forbidden = set(item.keys()) & FORBIDDEN_PRICING_KEYS
                if forbidden:
                    raise DevInventorySeedError(
                        f"Manifest room #{idx + 1} for branch {code} cannot set pricing fields "
                        f"{sorted(forbidden)}; room/category prices must remain unseeded or "
                        "controlled by authoritative BranchPricingRule records."
                    )
                unknown_keys = set(item.keys()) - ALLOWED_ROOM_MANIFEST_KEYS
                if unknown_keys:
                    raise DevInventorySeedError(
                        f"Unsupported fields on manifest room #{idx + 1} for branch {code}: "
                        f"{sorted(unknown_keys)}."
                    )
                room_number = _normalize_text(str(item.get("room_number") or ""))
                if not room_number or len(room_number) > 20:
                    raise DevInventorySeedError(
                        f"Manifest room #{idx + 1} for branch {code} requires a valid "
                        "1-20 char 'room_number'."
                    )
                lowered_number = room_number.lower()
                if lowered_number in seen_numbers:
                    raise DevInventorySeedError(
                        f"Duplicate room_number {room_number!r} in manifest for branch {code}."
                    )
                seen_numbers.add(lowered_number)

                if not isinstance(item.get("is_ac"), bool):
                    raise DevInventorySeedError(
                        f"Manifest room {room_number!r} for branch {code} must set explicit "
                        "boolean 'is_ac' (true or false)."
                    )
                status = _normalize_text(str(item.get("status") or "available")).lower()
                if status not in ROOM_STATUSES:
                    raise DevInventorySeedError(
                        f"Invalid status {status!r} on manifest room {room_number!r} for branch {code}."
                    )

                floor = item.get("floor")
                if floor is not None and (isinstance(floor, bool) or not isinstance(floor, int)):
                    raise DevInventorySeedError(
                        f"Manifest room {room_number!r} for branch {code} must have integer or null 'floor'."
                    )

                category_name = _normalize_text(
                    str(item.get("category_name") or STANDARD_CATEGORY_NAME)
                )
                if not category_name:
                    raise DevInventorySeedError(
                        f"Manifest room {room_number!r} for branch {code} cannot use empty category_name."
                    )

                normalized_items.append(
                    {
                        "room_number": room_number,
                        "is_ac": item["is_ac"],
                        "floor": floor,
                        "category_name": category_name,
                        "status": status,
                        "is_active": bool(item.get("is_active", True)),
                        "amenities": item.get("amenities") or [],
                        "notes": item.get("notes"),
                    }
                )
            room_lists[code] = normalized_items

    return branch_meta, room_lists


def _audit_existing_branches(branches: list[Branch]) -> dict[str, Branch]:
    """Fail safely on any legacy, duplicate, renamed, or ambiguous branch records."""
    seen_codes: dict[str, Branch] = {}
    seen_names: dict[str, Branch] = {}
    matched_by_code: dict[str, Branch] = {}

    for branch in branches:
        code_key = _normalize_text(branch.code).upper()
        name_key = _normalize_text(branch.name).lower()
        city_key = _normalize_text(branch.city).lower()

        if code_key in seen_codes:
            raise DevInventorySeedError(
                f"Ambiguous branch code {branch.code!r}: multiple branches share this code "
                f"(IDs {seen_codes[code_key].id} and {branch.id})."
            )
        seen_codes[code_key] = branch

        if name_key in seen_names:
            raise DevInventorySeedError(
                f"Ambiguous branch name {branch.name!r}: multiple branches share this name "
                f"(IDs {seen_names[name_key].id} and {branch.id})."
            )
        seen_names[name_key] = branch

        expected_by_code = APPROVED_BY_CODE.get(code_key)
        expected_by_name = APPROVED_BY_NAME.get(name_key)

        if expected_by_code is None and expected_by_name is None:
            deps = _count_branch_dependencies(branch.id)
            raise DevInventorySeedError(
                f"Unapproved/legacy branch detected (id={branch.id}, code={branch.code!r}, "
                f"name={branch.name!r}, dependencies={deps}). Automatic repurposing or "
                "renaming of legacy branches is prohibited before an approved database audit "
                "and primary-key ID mapping."
            )

        expected = expected_by_code or expected_by_name
        assert expected is not None
        if (
            code_key != expected["code"].upper()
            or name_key != expected["name"].lower()
            or city_key != expected["city"].lower()
        ):
            raise DevInventorySeedError(
                f"Ambiguous branch identity on id={branch.id}: found code={branch.code!r}, "
                f"name={branch.name!r}, city={branch.city!r}, which conflicts with approved "
                f"identity code={expected['code']!r}, name={expected['name']!r}, "
                f"city={expected['city']!r}. Resolve via approved audit before seeding."
            )

        matched_by_code[expected["code"].upper()] = branch

    return matched_by_code


def _ensure_unpriced_category(branch: Branch, category_name: str) -> tuple[RoomCategory, bool]:
    """Return existing category untouched, or create an unpriced category if absent."""
    existing = RoomCategory.query.filter_by(branch_id=branch.id, name=category_name).first()
    if existing is not None:
        return existing, False

    category = RoomCategory(
        branch_id=branch.id,
        name=category_name,
        description=(
            f"{category_name} category for {branch.name} branch "
            "(rates governed by authoritative BranchPricingRule; left NULL here)."
        ),
        base_hourly_rate=None,
        base_full_day_rate=None,
        max_occupancy=3,
        min_booking_hours=1,
        is_active=True,
    )
    db.session.add(category)
    db.session.flush()
    return category, True


def _apply_explicit_variable_rooms(
    branch: Branch,
    room_specs: list[dict[str, Any]],
) -> tuple[int, int]:
    """Insert only explicitly declared missing rooms; never alter existing rooms or prices."""
    existing_rooms = Room.query.filter_by(branch_id=branch.id).all()
    existing_by_number = {_normalize_text(room.room_number).lower(): room for room in existing_rooms}

    created_rooms = 0
    created_categories = 0
    for spec in room_specs:
        lowered_num = spec["room_number"].lower()
        if lowered_num in existing_by_number:
            continue

        category, cat_created = _ensure_unpriced_category(branch, spec["category_name"])
        if cat_created:
            created_categories += 1

        room = Room(
            branch_id=branch.id,
            category_id=category.id,
            room_number=spec["room_number"],
            floor=spec["floor"],
            status=spec["status"],
            is_active=spec["is_active"],
            is_ac=spec["is_ac"],
            amenities=spec["amenities"],
            hourly_rate=None,
            full_day_rate=None,
            min_booking_hours=None,
            max_occupancy=None,
            notes=spec["notes"],
        )
        db.session.add(room)
        existing_by_number[lowered_num] = room
        created_rooms += 1

    db.session.flush()
    return created_rooms, created_categories


def seed_dev_inventory(
    *,
    dry_run: bool = False,
    confirm: bool = False,
    inventory_manifest: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Verify approved branches and optionally seed explicit variable dev room inventory.

    Without an explicit `inventory_manifest`, this function creates zero rooms and
    never invents contact details or prices; it verifies branch identity integrity,
    preserves all existing primary keys, rooms, bookings, and authoritative prices,
    and reports current per-branch variable inventory counts.
    """
    if not dry_run and not confirm:
        raise DevInventorySeedError(
            "Explicit --confirm flag (or dry_run=True) is required before running dev inventory seeding."
        )

    app = db.get_app() if hasattr(db, "get_app") else None
    if app is None:
        from flask import current_app

        app = current_app

    target_info = validate_dev_environment(app)
    branch_meta, room_lists = _validate_manifest(inventory_manifest)

    existing_branches = Branch.query.order_by(Branch.id.asc()).all()
    matched_branches = _audit_existing_branches(existing_branches)

    branches_created = 0
    categories_created = 0
    rooms_created = 0
    branch_summaries: list[dict[str, Any]] = []

    try:
        for spec in APPROVED_BRANCH_IDENTITIES:
            code_key = spec["code"].upper()
            branch = matched_branches.get(code_key)

            if branch is None:
                meta = branch_meta.get(code_key)
                if meta is None:
                    raise DevInventorySeedError(
                        f"Approved branch {spec['name']} ({spec['code']}) does not exist yet, "
                        "and no verified branch metadata was provided. Refusing to invent "
                        "addresses, phone numbers, or emails."
                    )
                branch = Branch(
                    code=spec["code"],
                    name=spec["name"],
                    city=spec["city"],
                    state=spec["state"],
                    country=spec["country"],
                    phone=meta["phone"],
                    address=meta.get("address"),
                    postal_code=meta.get("postal_code"),
                    whatsapp=meta.get("whatsapp"),
                    email=meta.get("email"),
                    google_maps_url=meta.get("google_maps_url"),
                    is_active=bool(meta.get("is_active", True)),
                )
                db.session.add(branch)
                db.session.flush()
                branches_created += 1

            # Ensure at least one unpriced Standard category only if the branch has none,
            # preserving any existing category names/rates untouched.
            if RoomCategory.query.filter_by(branch_id=branch.id).count() == 0:
                _, cat_created = _ensure_unpriced_category(branch, STANDARD_CATEGORY_NAME)
                if cat_created:
                    categories_created += 1

            manifest_rooms = room_lists.get(code_key, [])
            if manifest_rooms:
                added_rooms, added_cats = _apply_explicit_variable_rooms(branch, manifest_rooms)
                rooms_created += added_rooms
                categories_created += added_cats

            current_rooms = Room.query.filter_by(branch_id=branch.id).order_by(Room.id.asc()).all()
            ac_count = sum(1 for r in current_rooms if bool(r.is_ac))
            non_ac_count = sum(1 for r in current_rooms if not bool(r.is_ac))
            branch_summaries.append(
                {
                    "id": branch.id,
                    "code": branch.code,
                    "name": branch.name,
                    "city": branch.city,
                    "total_rooms": len(current_rooms),
                    "ac_rooms": ac_count,
                    "non_ac_rooms": non_ac_count,
                    "pricing_rules_count": int(
                        BranchPricingRule.query.filter_by(branch_id=branch.id).count()
                    ),
                }
            )

        if dry_run:
            db.session.rollback()
        else:
            db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return {
        "dry_run": dry_run,
        "target": target_info,
        "branches_created": branches_created,
        "categories_created": categories_created,
        "rooms_created": rooms_created,
        "branches": branch_summaries,
    }


def _load_manifest_file(manifest_path: str | None) -> dict[str, Any] | None:
    if not manifest_path:
        return None
    path = Path(manifest_path)
    if not path.is_file():
        raise DevInventorySeedError(f"Inventory manifest file not found: {manifest_path}")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise DevInventorySeedError(f"Invalid JSON in inventory manifest {manifest_path}: {exc}") from exc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Development-only HotelHGrand branch identity verification and "
            "optional variable room inventory seeder."
        )
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run all safety checks and simulated writes, then roll back without committing.",
    )
    parser.add_argument(
        "--confirm",
        action="store_true",
        help="Explicitly confirm committing changes in this local/development database.",
    )
    parser.add_argument(
        "--inventory-file",
        dest="inventory_file",
        default=None,
        help=(
            "Optional path to a JSON manifest supplying verified missing branch contact "
            "fields and/or explicit per-branch variable room inventory."
        ),
    )
    args = parser.parse_args(argv)

    if not args.dry_run and not args.confirm:
        print(
            "Refusing to commit without --confirm. Pass --dry-run to preview or --confirm to apply.",
            file=sys.stderr,
        )
        return 2

    app = create_app()
    with app.app_context():
        try:
            manifest = _load_manifest_file(args.inventory_file)
            summary = seed_dev_inventory(
                dry_run=bool(args.dry_run),
                confirm=bool(args.confirm),
                inventory_manifest=manifest,
            )
        except DevInventorySeedError as exc:
            print(f"Aborted: {exc}", file=sys.stderr)
            return 1

    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
