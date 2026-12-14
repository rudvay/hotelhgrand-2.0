import os
import sys
import unittest
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import func

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Booking, Branch, Payment, Room, RoomCategory, User
from seed_branches import SAMPLE_BRANCHES
from seed_dev_inventory import (
    DEV_HYDERABAD_BRANCHES,
    DevInventorySeedError,
    main as seed_dev_main,
    seed_dev_inventory,
    validate_dev_environment,
)


class TestSeedDevInventory(unittest.TestCase):
    """Isolated tests for development-only inventory seeding, guards, idempotency, and safety."""

    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
            }
        )
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _seed_legacy_sample_branches(self) -> list[int]:
        ids: list[int] = []
        for branch_data in SAMPLE_BRANCHES:
            branch = Branch(**branch_data)
            db.session.add(branch)
            db.session.flush()
            ids.append(branch.id)
        db.session.commit()
        return ids

    def test_environment_and_db_host_guards(self):
        # 1. Local SQLite and local MySQL hosts are accepted in dev/unset env
        validate_dev_environment(self.app)
        self.app.config["SQLALCHEMY_DATABASE_URI"] = (
            "mysql+pymysql://user:pw@127.0.0.1:3306/hotelhgrand"
        )
        validate_dev_environment(self.app)
        self.app.config["SQLALCHEMY_DATABASE_URI"] = (
            "mysql+pymysql://user:pw@localhost:3306/hotelhgrand_dev"
        )
        validate_dev_environment(self.app)

        # 2. Non-local host rejected
        self.app.config["SQLALCHEMY_DATABASE_URI"] = (
            "mysql+pymysql://user:pw@rds.prod.internal:3306/hotelhgrand"
        )
        with self.assertRaisesRegex(DevInventorySeedError, "non-local database host"):
            validate_dev_environment(self.app)

        # 3. Local host with 'prod' DB name rejected
        self.app.config["SQLALCHEMY_DATABASE_URI"] = (
            "mysql+pymysql://user:pw@127.0.0.1:3306/hotelhgrand_prod"
        )
        with self.assertRaisesRegex(DevInventorySeedError, "hotelhgrand_prod"):
            validate_dev_environment(self.app)

        # 4. Production / staging environment flags rejected even for local SQLite
        self.app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite:///:memory:"
        for env_key in ("APP_ENV", "FLASK_ENV", "ENV"):
            with patch.dict(os.environ, {env_key: "production"}, clear=False):
                with self.assertRaises(DevInventorySeedError):
                    validate_dev_environment(self.app)

    def test_confirmation_required_and_dry_run_rolls_back_all_writes(self):
        legacy_ids = self._seed_legacy_sample_branches()

        with self.assertRaisesRegex(DevInventorySeedError, "--confirm"):
            seed_dev_inventory(dry_run=False, confirm=False)

        with patch("seed_dev_inventory.create_app", return_value=self.app):
            self.assertEqual(seed_dev_main([]), 2)
            self.assertEqual(seed_dev_main(["--dry-run"]), 0)

        # Database remains completely untouched after refused run and --dry-run
        self.assertEqual(db.session.execute(db.select(func.count(Room.id))).scalar_one(), 0)
        self.assertEqual(
            db.session.execute(db.select(func.count(RoomCategory.id))).scalar_one(), 0
        )
        branches = db.session.execute(db.select(Branch).order_by(Branch.id)).scalars().all()
        self.assertEqual([b.id for b in branches], legacy_ids)
        self.assertEqual(
            [b.code for b in branches],
            ["HGR-HYD-01", "HGR-BLR-01", "HGR-CHN-01", "HGR-VJA-01"],
        )

    def test_seed_preserves_branch_ids_creates_unpriced_inventory_and_is_idempotent(self):
        legacy_ids = self._seed_legacy_sample_branches()

        summary = seed_dev_inventory(dry_run=False, confirm=True)
        self.assertEqual(summary["branches_updated"], 4)
        self.assertEqual(summary["categories_created"], 4)
        self.assertEqual(summary["rooms_created"], 160)

        branches = db.session.execute(db.select(Branch).order_by(Branch.id)).scalars().all()
        self.assertEqual([b.id for b in branches], legacy_ids)
        self.assertEqual(
            [(b.code, b.name, b.city) for b in branches],
            [(s["code"], s["name"], "Hyderabad") for s in DEV_HYDERABAD_BRANCHES],
        )

        categories = db.session.execute(db.select(RoomCategory)).scalars().all()
        self.assertEqual(len(categories), 4)
        for cat in categories:
            self.assertEqual(cat.name, "Standard")
            self.assertTrue(cat.is_active)
            self.assertIsNone(cat.base_hourly_rate)
            self.assertIsNone(cat.base_full_day_rate)

        rooms = db.session.execute(db.select(Room)).scalars().all()
        self.assertEqual(len(rooms), 160)
        for branch in branches:
            branch_rooms = [r for r in rooms if r.branch_id == branch.id]
            self.assertEqual(len(branch_rooms), 40)
            self.assertEqual(sum(1 for r in branch_rooms if r.is_ac), 20)
            self.assertEqual(sum(1 for r in branch_rooms if not r.is_ac), 20)
            self.assertEqual(
                sorted(r.room_number for r in branch_rooms),
                [str(n) for n in range(101, 141)],
            )
            for room in branch_rooms:
                self.assertEqual(room.status, "available")
                self.assertTrue(room.is_active)
                self.assertIsNone(room.hourly_rate)
                self.assertIsNone(room.full_day_rate)

        self.assertEqual(db.session.execute(db.select(func.count(User.id))).scalar_one(), 0)
        self.assertEqual(db.session.execute(db.select(func.count(Booking.id))).scalar_one(), 0)
        self.assertEqual(db.session.execute(db.select(func.count(Payment.id))).scalar_one(), 0)

        # Simulate later manual edits and rerun -> must be idempotent and never overwrite edits
        cat_one = categories[0]
        cat_one.base_hourly_rate = Decimal("600.00")
        room_101 = db.session.execute(
            db.select(Room).where(Room.branch_id == branches[0].id, Room.room_number == "101")
        ).scalar_one()
        room_101.status = "maintenance"
        room_101.hourly_rate = Decimal("700.00")
        room_101.notes = "Manual override kept"
        db.session.commit()

        rerun_summary = seed_dev_inventory(dry_run=False, confirm=True)
        self.assertEqual(rerun_summary["branches_existing"], 4)
        self.assertEqual(rerun_summary["branches_created"], 0)
        self.assertEqual(rerun_summary["branches_updated"], 0)
        self.assertEqual(rerun_summary["categories_existing"], 4)
        self.assertEqual(rerun_summary["rooms_created"], 0)
        self.assertEqual(rerun_summary["rooms_existing"], 160)

        db.session.expire_all()
        self.assertEqual(db.session.get(RoomCategory, cat_one.id).base_hourly_rate, Decimal("600.00"))
        refreshed_101 = db.session.get(Room, room_101.id)
        self.assertEqual(refreshed_101.status, "maintenance")
        self.assertEqual(refreshed_101.hourly_rate, Decimal("700.00"))
        self.assertEqual(refreshed_101.notes, "Manual override kept")

    def test_aborts_if_legacy_branch_has_dependencies_or_target_code_conflicts(self):
        self._seed_legacy_sample_branches()

        # Attach a branch_manager user to legacy HGR-BLR-01 -> relabeling MUST abort & roll back
        blr_branch = db.session.execute(
            db.select(Branch).where(Branch.code == "HGR-BLR-01")
        ).scalar_one()
        mgr = User(
            full_name="BLR Manager",
            email="blr_mgr_guard@hotelhgrand.in",
            role="branch_manager",
            branch_id=blr_branch.id,
        )
        mgr.set_password("StrongPassword!1")
        db.session.add(mgr)
        db.session.commit()

        with self.assertRaisesRegex(DevInventorySeedError, "dependent records exist: users=1"):
            seed_dev_inventory(dry_run=False, confirm=True)

        # Ensure rollback prevented earlier slot (HGR-HYD-01) from being partially relabeled
        hyd_branch = db.session.execute(
            db.select(Branch).where(Branch.code == "HGR-HYD-01")
        ).scalar_one()
        self.assertEqual(hyd_branch.name, "HotelHGrand Hyderabad")
        self.assertEqual(db.session.execute(db.select(func.count(Room.id))).scalar_one(), 0)

        # Conflict check: unrelated branch in another city OR same city (Hyderabad) using target code HGR-HYD-02 must abort
        db.session.delete(mgr)
        blr_branch.code = "HGR-HYD-02"
        blr_branch.name = "HotelHGrand Conflict Branch"
        db.session.commit()
        with self.assertRaisesRegex(DevInventorySeedError, "Branch code conflict"):
            seed_dev_inventory(dry_run=False, confirm=True)

        blr_branch.city = "Hyderabad"
        blr_branch.name = "HotelHGrand Unrelated Banjara"
        db.session.commit()
        with self.assertRaisesRegex(DevInventorySeedError, "Branch code conflict"):
            seed_dev_inventory(dry_run=False, confirm=True)

        # Ensure rollback kept slot 1 untouched after conflict abort
        hyd_after_conflict = db.session.execute(
            db.select(Branch).where(Branch.code == "HGR-HYD-01")
        ).scalar_one()
        self.assertEqual(hyd_after_conflict.name, "HotelHGrand Hyderabad")
        self.assertEqual(db.session.execute(db.select(func.count(Room.id))).scalar_one(), 0)

    def test_accepts_correctly_named_target_and_handles_case_variant_legacy_names(self):
        legacy_ids = self._seed_legacy_sample_branches()

        # Pre-set HGR-HYD-02 with expected target name & preserve its ID; vary casing on legacy names
        hyd_01 = db.session.get(Branch, legacy_ids[0])
        hyd_01.name = "hotelhgrand hyderabad"
        blr_02 = db.session.get(Branch, legacy_ids[1])
        blr_02.code = "HGR-HYD-02"
        blr_02.name = "HotelHGrand LB Nagar"
        blr_02.city = "Hyderabad"
        chn_03 = db.session.get(Branch, legacy_ids[2])
        chn_03.name = "HOTELHGRAND CHENNAI"
        db.session.commit()

        # Dependency protection still blocks case-variant legacy relabeling when users exist
        mgr = User(
            full_name="HYD Legacy Manager",
            email="hyd_legacy_case@hotelhgrand.in",
            role="branch_manager",
            branch_id=hyd_01.id,
        )
        mgr.set_password("StrongPassword!1")
        db.session.add(mgr)
        db.session.commit()

        with self.assertRaisesRegex(DevInventorySeedError, "dependent records exist: users=1"):
            seed_dev_inventory(dry_run=False, confirm=True)

        db.session.delete(mgr)
        db.session.commit()

        summary = seed_dev_inventory(dry_run=False, confirm=True)
        self.assertEqual(summary["branches_existing"], 1)
        self.assertEqual(summary["branches_updated"], 3)
        self.assertEqual(summary["branches_created"], 0)
        self.assertEqual(summary["categories_created"], 4)
        self.assertEqual(summary["rooms_created"], 160)

        branches = db.session.execute(db.select(Branch).order_by(Branch.id)).scalars().all()
        self.assertEqual([b.id for b in branches], legacy_ids)
        self.assertEqual(
            [(b.code, b.name, b.city) for b in branches],
            [(s["code"], s["name"], "Hyderabad") for s in DEV_HYDERABAD_BRANCHES],
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
