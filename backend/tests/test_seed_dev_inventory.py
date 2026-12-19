from datetime import datetime, timezone
from decimal import Decimal
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app import create_app
from app.extensions import db
from app.models import (
    Booking,
    Branch,
    BranchPricingRule,
    CustomerFeedback,
    Expense,
    Room,
    RoomCategory,
    User,
)
from seed_dev_inventory import (
    APPROVED_BRANCH_IDENTITIES,
    DevInventorySeedError,
    main,
    seed_dev_inventory,
    validate_dev_environment,
)


def _create_test_app(*, testing: bool = True, uri: str = "sqlite:///:memory:"):
    app = create_app(
        {
            "TESTING": testing,
            "SQLALCHEMY_DATABASE_URI": uri,
            "SQLALCHEMY_ENGINE_OPTIONS": {},
            "SECRET_KEY": "test-secret-key-at-least-32-chars-long!",
        }
    )
    with app.app_context():
        db.create_all()
    return app


def _seed_four_approved_branches_only():
    branches = []
    contacts = {
        "HGR-HYD-01": "+91-9000000001",
        "HGR-HYD-02": "+91-9000000002",
        "HGR-HYD-03": "+91-9000000003",
        "HGR-HYD-04": "+91-9000000004",
    }
    for idx, spec in enumerate(APPROVED_BRANCH_IDENTITIES, start=1):
        branch = Branch(
            id=idx,
            code=spec["code"],
            name=spec["name"],
            city=spec["city"],
            state=spec["state"],
            country=spec["country"],
            phone=contacts[spec["code"]],
            is_active=True,
        )
        db.session.add(branch)
        branches.append(branch)
    db.session.flush()
    return branches


class SeedDevInventorySafetyTestCase(unittest.TestCase):
    def test_approved_branch_identities_match_four_intended_branches(self):
        self.assertEqual(len(APPROVED_BRANCH_IDENTITIES), 4)
        self.assertEqual(
            [(b["code"], b["name"], b["city"]) for b in APPROVED_BRANCH_IDENTITIES],
            [
                ("HGR-HYD-01", "Hastinapuram", "Hyderabad"),
                ("HGR-HYD-02", "Panjagutta", "Hyderabad"),
                ("HGR-HYD-03", "Hayathnagar", "Hyderabad"),
                ("HGR-HYD-04", "LB Nagar", "Hyderabad"),
            ],
        )

    def test_startup_modules_never_import_or_invoke_dev_seeder(self):
        backend_dir = Path(__file__).resolve().parent.parent
        init_source = (backend_dir / "app" / "__init__.py").read_text(encoding="utf-8")
        cli_source = (backend_dir / "app" / "cli.py").read_text(encoding="utf-8")
        self.assertNotIn("seed_dev_inventory", init_source)
        self.assertNotIn("seed_dev_inventory", cli_source)

    def test_environment_guards_reject_prod_staging_remote_and_ambiguous_env(self):
        app = _create_test_app(testing=True)
        with app.app_context():
            with patch.dict("os.environ", {"APP_ENV": "production"}, clear=False):
                with self.assertRaises(DevInventorySeedError):
                    validate_dev_environment(app)

            with patch.dict("os.environ", {"FLASK_ENV": "staging"}, clear=False):
                with self.assertRaises(DevInventorySeedError):
                    validate_dev_environment(app)

            with patch.dict("os.environ", {"APP_ENV": "development"}, clear=False):
                app.config["SQLALCHEMY_DATABASE_URI"] = (
                    "postgresql+psycopg://user:secret@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres"
                )
                with self.assertRaises(DevInventorySeedError):
                    validate_dev_environment(app)

                app.config["SQLALCHEMY_DATABASE_URI"] = (
                    "mysql+pymysql://user:secret@127.0.0.1:3306/hotelhgrand_prod"
                )
                with self.assertRaises(DevInventorySeedError):
                    validate_dev_environment(app)

                app.config["SQLALCHEMY_DATABASE_URI"] = (
                    "mysql+pymysql://user:secret@127.0.0.1:3306/hotelhgrand_dev"
                )
                target = validate_dev_environment(app)
                self.assertEqual(target["host"], "127.0.0.1")

        non_test_app = _create_test_app(testing=False)
        with non_test_app.app_context():
            with patch.dict(
                "os.environ",
                {"APP_ENV": "", "FLASK_ENV": "", "ENV": ""},
                clear=False,
            ):
                with self.assertRaises(DevInventorySeedError):
                    validate_dev_environment(non_test_app)

    def test_requires_confirm_or_dry_run(self):
        app = _create_test_app()
        with app.app_context():
            with patch.dict("os.environ", {"APP_ENV": "development"}, clear=False):
                with self.assertRaises(DevInventorySeedError):
                    seed_dev_inventory(dry_run=False, confirm=False)

        exit_code = main([])
        self.assertEqual(exit_code, 2)

    def test_never_invents_branch_contacts_for_missing_branches(self):
        app = _create_test_app()
        with app.app_context():
            with patch.dict("os.environ", {"APP_ENV": "development"}, clear=False):
                with self.assertRaises(DevInventorySeedError) as ctx:
                    seed_dev_inventory(confirm=True)
                self.assertIn("Refusing to invent addresses, phone numbers, or emails", str(ctx.exception))
                self.assertEqual(Branch.query.count(), 0)

    def test_never_creates_hardcoded_40_rooms_and_preserves_variable_inventory_pks_and_pricing(self):
        app = _create_test_app()
        with app.app_context():
            branches = _seed_four_approved_branches_only()
            # Give each branch a different variable room inventory, historical booking,
            # and an authoritative pricing rule.
            variable_counts = [
                (branches[0], [("H-101", True), ("H-102", False), ("H-103", True)]),
                (branches[1], [("P-201", False), ("P-202", False)]),
                (branches[2], [("HY-1", True)]),
                (branches[3], [("LB-01", True), ("LB-02", False), ("LB-03", False), ("LB-04", True)]),
            ]
            for branch, rooms_spec in variable_counts:
                cat = RoomCategory(
                    branch_id=branch.id,
                    name="Standard",
                    base_hourly_rate=Decimal("600.00"),
                    base_full_day_rate=Decimal("1800.00"),
                )
                db.session.add(cat)
                db.session.flush()
                for num, is_ac in rooms_spec:
                    db.session.add(
                        Room(
                            branch_id=branch.id,
                            category_id=cat.id,
                            room_number=num,
                            is_ac=is_ac,
                            status="available",
                        )
                    )
                db.session.add(
                    BranchPricingRule(
                        branch_id=branch.id,
                        duration_hours=3,
                        is_ac=True,
                        package_price=Decimal("699.00"),
                        is_active=True,
                    )
                )

            customer = User(
                full_name="Historical Guest",
                email="historical-guest@hotelhgrand.local",
                role="customer",
                password_hash="not-a-real-hash",
                is_active=True,
            )
            db.session.add(customer)
            db.session.flush()

            first_room = Room.query.filter_by(branch_id=branches[0].id).first()
            booking = Booking(
                booking_reference="HGR-HIST-0001",
                branch_id=branches[0].id,
                room_id=first_room.id,
                user_id=customer.id,
                booking_type="hourly",
                booking_source="walk_in",
                status="checked_out",
                guest_count=2,
                duration_units=3,
                check_in_at=datetime(2026, 1, 10, 8, 0, tzinfo=timezone.utc),
                check_out_at=datetime(2026, 1, 10, 11, 0, tzinfo=timezone.utc),
                unit_rate=Decimal("699.00"),
                total_amount=Decimal("699.00"),
            )
            db.session.add(booking)
            db.session.commit()

            with patch.dict("os.environ", {"APP_ENV": "development"}, clear=False):
                summary = seed_dev_inventory(confirm=True)

            self.assertEqual(summary["branches_created"], 0)
            self.assertEqual(summary["categories_created"], 0)
            self.assertEqual(summary["rooms_created"], 0)
            self.assertEqual(Room.query.count(), 10)
            self.assertEqual(
                [(b["id"], b["name"], b["total_rooms"], b["ac_rooms"], b["non_ac_rooms"]) for b in summary["branches"]],
                [
                    (1, "Hastinapuram", 3, 2, 1),
                    (2, "Panjagutta", 2, 0, 2),
                    (3, "Hayathnagar", 1, 1, 0),
                    (4, "LB Nagar", 4, 2, 2),
                ],
            )
            # Authoritative pricing and historical booking preserved untouched.
            self.assertEqual(
                RoomCategory.query.filter_by(branch_id=1, name="Standard").one().base_hourly_rate,
                Decimal("600.00"),
            )
            self.assertEqual(
                BranchPricingRule.query.filter_by(branch_id=1).one().package_price,
                Decimal("699.00"),
            )
            self.assertEqual(
                Booking.query.filter_by(booking_reference="HGR-HIST-0001").one().branch_id,
                1,
            )

    def test_refuses_legacy_branch_repurposing_and_reports_dependencies(self):
        app = _create_test_app()
        with app.app_context():
            legacy = Branch(
                id=1,
                code="HGR-BLR-01",
                name="Bengaluru",
                city="Bengaluru",
                country="India",
                phone="+91-80-00000000",
            )
            db.session.add(legacy)
            db.session.flush()
            cat = RoomCategory(branch_id=legacy.id, name="Standard")
            db.session.add(cat)
            db.session.flush()
            room = Room(branch_id=legacy.id, category_id=cat.id, room_number="101", is_ac=True)
            db.session.add(room)
            db.session.flush()
            owner = User(
                full_name="Audit Owner",
                email="audit-owner@hotelhgrand.local",
                role="owner",
                password_hash="not-a-real-hash",
                is_active=True,
            )
            guest = User(
                full_name="Legacy Guest",
                email="legacy-guest@hotelhgrand.local",
                role="customer",
                password_hash="not-a-real-hash",
                is_active=True,
            )
            db.session.add_all([owner, guest])
            db.session.flush()
            db.session.add(
                Expense(
                    expense_name="Audit expense",
                    category="Electricity & Utilities",
                    expense_type="branch",
                    branch_id=legacy.id,
                    amount=Decimal("500.00"),
                    expense_date=datetime(2026, 2, 1, tzinfo=timezone.utc).date(),
                    payment_method="Cash",
                    created_by=owner.id,
                )
            )
            db.session.add(
                Booking(
                    booking_reference="HGR-LEG-001",
                    branch_id=legacy.id,
                    room_id=room.id,
                    user_id=guest.id,
                    booking_type="hourly",
                    booking_source="walk_in",
                    status="checked_out",
                    guest_count=1,
                    duration_units=3,
                    check_in_at=datetime(2026, 2, 1, 9, 0, tzinfo=timezone.utc),
                    check_out_at=datetime(2026, 2, 1, 12, 0, tzinfo=timezone.utc),
                    unit_rate=Decimal("500.00"),
                    total_amount=Decimal("500.00"),
                )
            )
            db.session.flush()
            booking = Booking.query.filter_by(booking_reference="HGR-LEG-001").one()
            db.session.add(
                CustomerFeedback(
                    booking_id=booking.id,
                    branch_id=legacy.id,
                    rating=5,
                    comment="Preserved",
                )
            )
            db.session.commit()

            with patch.dict("os.environ", {"APP_ENV": "development"}, clear=False):
                with self.assertRaises(DevInventorySeedError) as ctx:
                    seed_dev_inventory(confirm=True)

            msg = str(ctx.exception)
            self.assertIn("HGR-BLR-01", msg)
            self.assertIn("bookings", msg)
            self.assertIn("expenses", msg)
            self.assertIn("customer_feedbacks", msg)
            # Legacy branch identity and PK preserved untouched.
            preserved = db.session.get(Branch, 1)
            self.assertEqual(preserved.code, "HGR-BLR-01")
            self.assertEqual(preserved.name, "Bengaluru")

    def test_refuses_ambiguous_renamed_or_mismatched_branch_identity(self):
        app = _create_test_app()
        with app.app_context():
            db.session.add(
                Branch(
                    id=2,
                    code="HGR-HYD-02",
                    name="Dilsukhnagar",
                    city="Hyderabad",
                    country="India",
                    phone="+91-9000000099",
                )
            )
            db.session.commit()

            with patch.dict("os.environ", {"APP_ENV": "development"}, clear=False):
                with self.assertRaises(DevInventorySeedError) as ctx:
                    seed_dev_inventory(confirm=True)
            self.assertIn("Ambiguous branch identity", str(ctx.exception))

    def test_explicit_variable_manifest_seeds_without_prices_and_honors_dry_run(self):
        app = _create_test_app()
        manifest = {
            "branches": {
                "HGR-HYD-01": {"phone": "+91-9000000001"},
                "HGR-HYD-02": {"phone": "+91-9000000002"},
                "HGR-HYD-03": {"phone": "+91-9000000003"},
                "HGR-HYD-04": {"phone": "+91-9000000004"},
            },
            "rooms": {
                "HGR-HYD-01": [
                    {"room_number": "A-1", "is_ac": True, "floor": 1},
                    {"room_number": "N-1", "is_ac": False, "floor": 1},
                ],
                "HGR-HYD-02": [
                    {"room_number": "201", "is_ac": False, "floor": 2},
                ],
                "HGR-HYD-03": [],
                "HGR-HYD-04": [
                    {"room_number": "401", "is_ac": True, "floor": 4},
                    {"room_number": "402", "is_ac": True, "floor": 4},
                    {"room_number": "403", "is_ac": False, "floor": 4},
                ],
            },
        }
        with app.app_context():
            with patch.dict("os.environ", {"APP_ENV": "development"}, clear=False):
                dry_summary = seed_dev_inventory(dry_run=True, inventory_manifest=manifest)
                self.assertTrue(dry_summary["dry_run"])
                self.assertEqual(Branch.query.count(), 0)
                self.assertEqual(Room.query.count(), 0)

                real_summary = seed_dev_inventory(confirm=True, inventory_manifest=manifest)
                self.assertEqual(real_summary["branches_created"], 4)
                self.assertEqual(real_summary["rooms_created"], 6)
                self.assertEqual(Room.query.count(), 6)
                for room in Room.query.all():
                    self.assertIsNone(room.hourly_rate)
                    self.assertIsNone(room.full_day_rate)
                for cat in RoomCategory.query.all():
                    self.assertIsNone(cat.base_hourly_rate)
                    self.assertIsNone(cat.base_full_day_rate)

                # Reject manifest trying to inject placeholder prices
                bad_manifest = {
                    "rooms": {
                        "HGR-HYD-01": [
                            {"room_number": "X-99", "is_ac": True, "hourly_rate": "499.00"}
                        ]
                    }
                }
                with self.assertRaises(DevInventorySeedError):
                    seed_dev_inventory(confirm=True, inventory_manifest=bad_manifest)

    def test_cli_reads_inventory_file_with_confirm(self):
        app = _create_test_app()
        manifest = {
            "branches": {
                "HGR-HYD-01": {"phone": "+91-9000000001"},
                "HGR-HYD-02": {"phone": "+91-9000000002"},
                "HGR-HYD-03": {"phone": "+91-9000000003"},
                "HGR-HYD-04": {"phone": "+91-9000000004"},
            },
            "rooms": {
                "HGR-HYD-01": [{"room_number": "DEV-1", "is_ac": True}],
            },
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            manifest_path = Path(tmpdir) / "dev_inventory.json"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            with patch("seed_dev_inventory.create_app", return_value=app):
                with patch.dict("os.environ", {"APP_ENV": "development"}, clear=False):
                    rc = main(["--confirm", "--inventory-file", str(manifest_path)])
            self.assertEqual(rc, 0)
            with app.app_context():
                self.assertEqual(Branch.query.count(), 4)
                self.assertEqual(Room.query.count(), 1)
                self.assertEqual(Room.query.one().room_number, "DEV-1")


if __name__ == "__main__":
    unittest.main()
