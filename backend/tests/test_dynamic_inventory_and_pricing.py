import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

from unittest.mock import patch

from flask_jwt_extended import create_access_token
from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import (
    Booking,
    Branch,
    BranchPricingRule,
    PricingAuditLog,
    Room,
    RoomCategory,
    User,
)
from app.services import availability as avail_svc


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestDynamicInventoryAndPricing(unittest.TestCase):
    """Tests for Phase 2D.4 dynamic AC/Non-AC inventory, branch package pricing, snapshots, and audit logs."""

    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        # 4 real HotelHGrand branches with unequal dynamic room counts (not 20/20).
        self.branches = [
            Branch(name="Hastinapuram", code="HGR-HST", city="Hyderabad", country="India", phone="8328441629", is_active=True),
            Branch(name="Panjagutta", code="HGR-PJG", city="Hyderabad", country="India", phone="8712831554", is_active=True),
            Branch(name="Hayathnagar", code="HGR-HYT", city="Hyderabad", country="India", phone="8374973439", is_active=True),
            Branch(name="LB Nagar", code="HGR-LBN", city="Hyderabad", country="India", phone="9963868833", is_active=True),
        ]
        db.session.add_all(self.branches)
        db.session.flush()

        self.categories = [
            RoomCategory(branch_id=b.id, name="Standard", max_occupancy=2, min_booking_hours=1, is_active=True)
            for b in self.branches
        ]
        db.session.add_all(self.categories)
        db.session.flush()

        # Asymmetric AC / Non-AC inventory across all 4 branches:
        # Hastinapuram: 1 AC, 2 Non-AC
        # Panjagutta: 3 AC, 1 Non-AC
        # Hayathnagar: 0 AC, 2 Non-AC
        # LB Nagar: 2 AC, 0 Non-AC
        rooms = [
            Room(branch_id=self.branches[0].id, category_id=self.categories[0].id, room_number="H101", is_ac=True, status="available", is_active=True),
            Room(branch_id=self.branches[0].id, category_id=self.categories[0].id, room_number="H102", is_ac=False, status="available", is_active=True),
            Room(branch_id=self.branches[0].id, category_id=self.categories[0].id, room_number="H103", is_ac=False, status="available", is_active=True),
            Room(branch_id=self.branches[1].id, category_id=self.categories[1].id, room_number="P201", is_ac=True, status="available", is_active=True),
            Room(branch_id=self.branches[1].id, category_id=self.categories[1].id, room_number="P202", is_ac=True, status="available", is_active=True),
            Room(branch_id=self.branches[1].id, category_id=self.categories[1].id, room_number="P203", is_ac=True, status="cleaning", is_active=True),
            Room(branch_id=self.branches[1].id, category_id=self.categories[1].id, room_number="P204", is_ac=False, status="available", is_active=True),
            Room(branch_id=self.branches[2].id, category_id=self.categories[2].id, room_number="Y301", is_ac=False, status="available", is_active=True),
            Room(branch_id=self.branches[2].id, category_id=self.categories[2].id, room_number="Y302", is_ac=False, status="available", is_active=True),
            Room(branch_id=self.branches[3].id, category_id=self.categories[3].id, room_number="L401", is_ac=True, status="available", is_active=True),
            Room(branch_id=self.branches[3].id, category_id=self.categories[3].id, room_number="L402", is_ac=True, status="available", is_active=True),
        ]
        db.session.add_all(rooms)

        self.owner = User(
            full_name="Srikanth",
            email="owner@hotelhgrand.test",
            role="owner",
            is_active=True,
        )
        self.owner.set_password("OwnerPass#123")
        self.manager_hst = User(
            full_name="Hastinapuram Manager",
            email="mgr.hst@hotelhgrand.test",
            role="branch_manager",
            branch_id=self.branches[0].id,
            is_active=True,
        )
        self.manager_hst.set_password("ManagerPass#123")
        db.session.add_all([self.owner, self.manager_hst])
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _auth_headers(self, user: User) -> dict[str, str]:
        token = create_access_token(
            identity=str(user.id),
            additional_claims={"role": user.role, "branch_id": user.branch_id},
        )
        return {"Authorization": f"Bearer {token}"}

    def _future_tuesday_ist_window(self, duration_hours: int) -> tuple[str, str]:
        ist = timezone(timedelta(hours=5, minutes=30))
        now_ist = datetime.now(timezone.utc).astimezone(ist)
        days_ahead = (1 - now_ist.weekday()) % 7 + 7  # Always next week's Tuesday
        start_ist = (now_ist + timedelta(days=days_ahead)).replace(
            hour=14, minute=0, second=0, microsecond=0
        )
        end_ist = start_ist + timedelta(hours=duration_hours)
        return (
            start_ist.astimezone(timezone.utc).isoformat(),
            end_ist.astimezone(timezone.utc).isoformat(),
        )

    def _future_monday_ist_window(self, duration_hours: int) -> tuple[str, str]:
        ist = timezone(timedelta(hours=5, minutes=30))
        now_ist = datetime.now(timezone.utc).astimezone(ist)
        days_ahead = (0 - now_ist.weekday()) % 7 + 7  # Always next week's Monday
        start_ist = (now_ist + timedelta(days=days_ahead)).replace(
            hour=11, minute=0, second=0, microsecond=0
        )
        end_ist = start_ist + timedelta(hours=duration_hours)
        return (
            start_ist.astimezone(timezone.utc).isoformat(),
            end_ist.astimezone(timezone.utc).isoformat(),
        )

    def test_dynamic_ac_non_ac_inventory_across_branches_and_manager_mutations(self):
        # Owner sees accurate dynamic AC/Non-AC counts across all 4 branches (not hardcoded 20/20).
        res_owner = self.client.get(
            "/api/rooms/inventory-summary",
            headers=self._auth_headers(self.owner),
        )
        self.assertEqual(res_owner.status_code, 200)
        summary_by_branch = {item["branch_name"]: item for item in res_owner.get_json()["summary"]}
        self.assertEqual(summary_by_branch["Hastinapuram"]["active_ac_rooms"], 1)
        self.assertEqual(summary_by_branch["Hastinapuram"]["active_non_ac_rooms"], 2)
        self.assertEqual(summary_by_branch["Panjagutta"]["active_ac_rooms"], 3)
        self.assertEqual(summary_by_branch["Panjagutta"]["available_ac_rooms"], 2)
        self.assertEqual(summary_by_branch["Panjagutta"]["cleaning_ac_rooms"], 1)
        self.assertEqual(summary_by_branch["Hayathnagar"]["active_ac_rooms"], 0)
        self.assertEqual(summary_by_branch["LB Nagar"]["active_non_ac_rooms"], 0)

        # Branch Manager can view only their own branch and is forbidden on other branches.
        res_mgr = self.client.get(
            "/api/rooms/inventory-summary",
            headers=self._auth_headers(self.manager_hst),
        )
        self.assertEqual(res_mgr.status_code, 200)
        self.assertEqual(len(res_mgr.get_json()["summary"]), 1)
        self.assertEqual(res_mgr.get_json()["summary"][0]["branch_id"], self.branches[0].id)

        res_mgr_other = self.client.get(
            f"/api/rooms/inventory-summary?branch_id={self.branches[1].id}",
            headers=self._auth_headers(self.manager_hst),
        )
        self.assertEqual(res_mgr_other.status_code, 403)

        # Manager adds a new AC room and switches one Non-AC room to AC -> counts update immediately.
        create_res = self.client.post(
            "/api/rooms",
            headers=self._auth_headers(self.manager_hst),
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "room_number": "H104",
                "floor": 1,
                "status": "available",
                "is_active": True,
                "is_ac": True,
                "amenities": ["WiFi"],
            },
        )
        self.assertEqual(create_res.status_code, 201)

        room_h102 = db.session.execute(
            db.select(Room).where(Room.room_number == "H102")
        ).scalar_one()
        update_res = self.client.put(
            f"/api/rooms/{room_h102.id}",
            headers=self._auth_headers(self.manager_hst),
            json={"is_ac": True},
        )
        self.assertEqual(update_res.status_code, 200)

        res_after = self.client.get(
            "/api/rooms/inventory-summary",
            headers=self._auth_headers(self.manager_hst),
        )
        item = res_after.get_json()["summary"][0]
        self.assertEqual(item["active_ac_rooms"], 3)
        self.assertEqual(item["active_non_ac_rooms"], 1)

        # Manager safely deactivates H104 -> active counts immediately drop to 2 AC / 1 Non-AC.
        h104_id = create_res.get_json()["room"]["id"]
        deact_res = self.client.put(
            f"/api/rooms/{h104_id}",
            headers=self._auth_headers(self.manager_hst),
            json={"is_active": False},
        )
        self.assertEqual(deact_res.status_code, 200)

        res_deact = self.client.get(
            "/api/rooms/inventory-summary",
            headers=self._auth_headers(self.manager_hst),
        )
        item_deact = res_deact.get_json()["summary"][0]
        self.assertEqual(item_deact["active_ac_rooms"], 2)
        self.assertEqual(item_deact["active_non_ac_rooms"], 1)
        self.assertEqual(item_deact["inactive_rooms_total"], 1)

        # Public category endpoint reflects real dynamic counts without leaking physical room numbers.
        pub_cats = self.client.get(
            f"/api/public/categories?branch_id={self.branches[0].id}"
        )
        self.assertEqual(pub_cats.status_code, 200)
        pub_payload_text = pub_cats.get_data(as_text=True)
        self.assertNotIn("H101", pub_payload_text)
        self.assertNotIn("H102", pub_payload_text)
        opts = {o["is_ac"]: o for o in pub_cats.get_json()["categories"]}
        self.assertEqual(opts[True]["available_rooms_count"], 2)
        self.assertEqual(opts[False]["available_rooms_count"], 1)
        # No rates configured yet -> public booking remains disabled!
        self.assertFalse(opts[True]["is_price_configured"])
        self.assertFalse(opts[True]["is_bookable"])

    def test_branch_package_pricing_specials_extra_person_audit_and_immutable_snapshots(self):
        # Branch Manager cannot create or modify pricing rules (Owner only).
        mgr_create = self.client.post(
            "/api/pricing/rules",
            headers=self._auth_headers(self.manager_hst),
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "duration_hours": 2,
                "package_price": 750,
            },
        )
        self.assertEqual(mgr_create.status_code, 403)

        # Owner creates non-linear branch-specific package rules for Hastinapuram AC & Panjagutta AC,
        # plus an expired rule and a Monday special.
        r1 = self.client.post(
            "/api/pricing/rules",
            headers=self._auth_headers(self.owner),
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "duration_hours": 2,
                "package_price": 800,
                "included_occupancy": 2,
                "max_occupancy": 3,
                "extra_person_fee": 250,
                "reason": "Initial 2h AC tariff",
            },
        )
        self.assertEqual(r1.status_code, 201)
        rule_2h_id = r1.get_json()["rule"]["id"]

        # Duplicate overlapping active rule rejected with 409 conflict.
        dup_res = self.client.post(
            "/api/pricing/rules",
            headers=self._auth_headers(self.owner),
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "duration_hours": 2,
                "package_price": 900,
            },
        )
        self.assertEqual(dup_res.status_code, 409)

        # 4h package is non-linear (1300 instead of 2 * 800 = 1600).
        r2 = self.client.post(
            "/api/pricing/rules",
            headers=self._auth_headers(self.owner),
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "duration_hours": 4,
                "package_price": 1300,
                "included_occupancy": 2,
                "max_occupancy": 3,
                "extra_person_fee": 250,
            },
        )
        self.assertEqual(r2.status_code, 201)

        # Panjagutta 4h AC has a DIFFERENT branch-specific rate (1500).
        r_pjg = self.client.post(
            "/api/pricing/rules",
            headers=self._auth_headers(self.owner),
            json={
                "branch_id": self.branches[1].id,
                "category_id": self.categories[1].id,
                "is_ac": True,
                "duration_hours": 4,
                "package_price": 1500,
                "included_occupancy": 2,
                "max_occupancy": 2,
            },
        )
        self.assertEqual(r_pjg.status_code, 201)

        # Monday special for Hastinapuram 2h AC (650 with welcome tea)
        r_mon = self.client.post(
            "/api/pricing/rules",
            headers=self._auth_headers(self.owner),
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "duration_hours": 2,
                "package_price": 650,
                "included_occupancy": 2,
                "max_occupancy": 3,
                "extra_person_fee": 200,
                "weekday": 0,
                "special_name": "Monday Welcome Offer",
                "special_inclusions": "Complimentary tea",
            },
        )
        self.assertEqual(r_mon.status_code, 201)

        # Expired 6h rule must NOT be selected by customer discovery or booking.
        past_end = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
        r_exp = self.client.post(
            "/api/pricing/rules",
            headers=self._auth_headers(self.owner),
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "duration_hours": 6,
                "package_price": 1700,
                "valid_until": past_end,
            },
        )
        self.assertEqual(r_exp.status_code, 201)

        # Check Tuesday 4h quote for 3 guests at Hastinapuram -> 1300 + 250 = 1550 (never 4 * hourly).
        tue_ci, tue_co = self._future_tuesday_ist_window(4)
        cat_tue = self.client.get(
            f"/api/public/categories?branch_id={self.branches[0].id}&is_ac=true"
            f"&booking_type=hourly&check_in_at={tue_ci.replace('+', '%2B')}"
            f"&check_out_at={tue_co.replace('+', '%2B')}&guest_count=3"
        )
        self.assertEqual(cat_tue.status_code, 200)
        opt_tue = cat_tue.get_json()["categories"][0]
        self.assertEqual(opt_tue["pricing_mode"], "package")
        self.assertTrue(opt_tue["is_bookable"])
        self.assertEqual(opt_tue["estimated_total"], 1550.0)
        self.assertEqual(opt_tue["matched_package"]["extra_person_fee_total"], 250.0)
        # Expired 6h package must NOT appear in pricing_packages
        self.assertEqual([p["duration_hours"] for p in opt_tue["pricing_packages"]], [2, 4])

        # Booking an unconfigured duration (3h) fails with pricing_not_configured!
        tue_3ci, tue_3co = self._future_tuesday_ist_window(3)
        res_unconf = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": tue_3ci,
                "check_out_at": tue_3co,
                "guest_count": 2,
                "full_name": "Test Guest",
                "email": "guest3h@example.com",
                "phone": "9876543210",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_unconf.status_code, 400)
        self.assertEqual(res_unconf.get_json()["error"], "pricing_not_configured")

        # Booking guest_count=4 exceeds max_occupancy=3 -> rejected 400 validation_error.
        res_occ = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": tue_ci,
                "check_out_at": tue_co,
                "guest_count": 4,
                "full_name": "Test Guest",
                "email": "guest4p@example.com",
                "phone": "9876543210",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_occ.status_code, 400)

        # Create booking for Monday 2h + 3 guests -> uses Monday Special (650 + 200 = 850).
        mon_ci, mon_co = self._future_monday_ist_window(2)
        res_mon_book = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": self.categories[0].id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": mon_ci,
                "check_out_at": mon_co,
                "guest_count": 3,
                "full_name": "Asha Rao",
                "email": "asha@example.com",
                "phone": "9876543211",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_mon_book.status_code, 201)
        b_data = res_mon_book.get_json()["booking"]
        self.assertEqual(b_data["pricing_mode"], "package")
        self.assertEqual(b_data["base_package_price"], 650.0)
        self.assertEqual(b_data["extra_person_count"], 1)
        self.assertEqual(b_data["extra_person_fee_total"], 200.0)
        self.assertEqual(b_data["total_amount"], 850.0)
        self.assertEqual(b_data["pricing_snapshot"]["special_name"], "Monday Welcome Offer")

        # Update & deactivate Hastinapuram rules -> historical booking snapshot remains immutable!
        upd = self.client.put(
            f"/api/pricing/rules/{rule_2h_id}",
            headers=self._auth_headers(self.owner),
            json={"package_price": 999, "reason": "Seasonal update"},
        )
        self.assertEqual(upd.status_code, 200)
        deact = self.client.patch(
            f"/api/pricing/rules/{r_mon.get_json()['rule']['id']}/status",
            headers=self._auth_headers(self.owner),
            json={"is_active": False, "reason": "Promo ended"},
        )
        self.assertEqual(deact.status_code, 200)

        persisted_booking = db.session.execute(
            db.select(Booking).where(Booking.booking_reference == b_data["booking_reference"])
        ).scalar_one()
        self.assertEqual(Decimal(str(persisted_booking.total_amount)), Decimal("850.00"))
        self.assertEqual(Decimal(str(persisted_booking.base_package_price)), Decimal("650.00"))

        # Audit logs reflect created, updated, deactivated actions, scoped cleanly by branch.
        audit_hst = self.client.get(
            f"/api/pricing/audit-logs?branch_id={self.branches[0].id}",
            headers=self._auth_headers(self.manager_hst),
        )
        self.assertEqual(audit_hst.status_code, 200)
        actions = [a["action"] for a in audit_hst.get_json()["audit_logs"]]
        self.assertIn("updated", actions)
        self.assertIn("deactivated", actions)
        self.assertIn("created", actions)

        # Branch manager cannot read Panjagutta audit logs.
        audit_other = self.client.get(
            f"/api/pricing/audit-logs?branch_id={self.branches[1].id}",
            headers=self._auth_headers(self.manager_hst),
        )
        self.assertEqual(audit_other.status_code, 403)


class TestConcurrentCategoryPackageAllocation(unittest.TestCase):
    """Concurrent category allocation test using file-backed SQLite to verify zero double-booking."""

    def test_concurrent_package_category_booking_prevents_double_allocation(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "concurrent_pkg.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}?timeout=30",
                    "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                    "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                }
            )
            try:
                with app.app_context():
                    db.create_all()
                    branch = Branch(name="Hastinapuram", code="HST", city="Hyderabad", country="India", phone="8328441629", is_active=True)
                    db.session.add(branch)
                    db.session.flush()
                    cat = RoomCategory(branch_id=branch.id, name="Standard", max_occupancy=2, is_active=True)
                    db.session.add(cat)
                    db.session.flush()
                    room = Room(
                        branch_id=branch.id,
                        category_id=cat.id,
                        room_number="101",
                        is_ac=True,
                        status="available",
                        is_active=True,
                    )
                    db.session.add(room)
                    db.session.flush()
                    rule = BranchPricingRule(
                        branch_id=branch.id,
                        category_id=cat.id,
                        is_ac=True,
                        duration_hours=2,
                        package_price=Decimal("750.00"),
                        included_occupancy=2,
                        max_occupancy=2,
                        is_active=True,
                    )
                    db.session.add(rule)
                    db.session.commit()
                    branch_id, cat_id = branch.id, cat.id
                    db.session.remove()

                check_in = (datetime.now(timezone.utc) + timedelta(days=5)).replace(minute=0, second=0, microsecond=0)
                check_out = check_in + timedelta(hours=2)
                barrier = threading.Barrier(2)
                serialize_lock = threading.Lock()
                orig_lock_room = avail_svc.lock_room_for_update
                statuses: list[int] = []
                lock = threading.Lock()

                def locked_room_sqlite(rid):
                    serialize_lock.acquire()
                    return orig_lock_room(rid)

                def _book(idx: int):
                    with app.test_client() as client:
                        barrier.wait(timeout=5)
                        try:
                            resp = client.post(
                                "/api/public/bookings",
                                json={
                                    "branch_id": branch_id,
                                    "category_id": cat_id,
                                    "is_ac": True,
                                    "booking_type": "hourly",
                                    "check_in_at": check_in.isoformat(),
                                    "check_out_at": check_out.isoformat(),
                                    "guest_count": 1,
                                    "full_name": f"Guest {idx}",
                                    "email": f"g{idx}@example.com",
                                    "phone": f"987654321{idx}",
                                    "phone_country": "IN",
                                },
                            )
                            with lock:
                                statuses.append(resp.status_code)
                        finally:
                            if serialize_lock.locked():
                                serialize_lock.release()

                with patch(
                    "app.services.availability.lock_room_for_update",
                    side_effect=locked_room_sqlite,
                ):
                    t1 = threading.Thread(target=_book, args=(1,))
                    t2 = threading.Thread(target=_book, args=(2,))
                    t1.start()
                    t2.start()
                    t1.join(timeout=10)
                    t2.join(timeout=10)

                self.assertEqual(sorted(statuses), [201, 409])
                with app.app_context():
                    self.assertEqual(db.session.query(Booking).count(), 1)
            finally:
                with app.app_context():
                    db.session.remove()
                    db.engine.dispose()


if __name__ == "__main__":
    unittest.main()
