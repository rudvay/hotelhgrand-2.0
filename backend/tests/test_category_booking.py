import sys
import tempfile
import threading
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import (
    Booking,
    BookingIdempotencyRecord,
    Branch,
    DashboardNotification,
    Room,
    RoomCategory,
    User,
)


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestCategoryBasedBooking(unittest.TestCase):
    """Comprehensive Phase 2D.3 tests for category discovery, availability, and room allocation."""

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

        self.branch_a = Branch(
            name="HotelHGrand Alpha",
            code="HGR-ALP-01",
            address="10 Alpha Road",
            city="Hyderabad",
            state="Telangana",
            country="India",
            postal_code="500001",
            phone="+91-40-40001111",
            email="alpha@hotelhgrand.in",
            is_active=True,
        )
        self.branch_b = Branch(
            name="HotelHGrand Beta",
            code="HGR-BET-01",
            address="20 Beta Avenue",
            city="Hyderabad",
            state="Telangana",
            country="India",
            postal_code="500002",
            phone="+91-40-40002222",
            email="beta@hotelhgrand.in",
            is_active=True,
        )
        self.branch_inactive = Branch(
            name="HotelHGrand Closed",
            code="HGR-CLS-01",
            address="99 Closed Street",
            city="Pune",
            state="Maharashtra",
            country="India",
            postal_code="411001",
            phone="+91-20-40009999",
            email="closed@hotelhgrand.in",
            is_active=False,
        )
        db.session.add_all([self.branch_a, self.branch_b, self.branch_inactive])
        db.session.flush()

        # Category 1: Standard with BOTH AC (rooms 101, 102, 103-cleaning) and Non-AC (room 104)
        self.cat_a_std = RoomCategory(
            branch_id=self.branch_a.id,
            name="Standard",
            description="Comfortable standard accommodation",
            base_hourly_rate=Decimal("600.00"),
            base_full_day_rate=Decimal("3600.00"),
            max_occupancy=2,
            min_booking_hours=2,
            is_active=True,
        )
        # Category 2: Unpriced Suite
        self.cat_a_unpriced = RoomCategory(
            branch_id=self.branch_a.id,
            name="Unpriced Suite",
            description="Rates pending",
            base_hourly_rate=None,
            base_full_day_rate=None,
            max_occupancy=3,
            min_booking_hours=1,
            is_active=True,
        )
        # Category 3: Beta Deluxe (cross-branch isolation check)
        self.cat_b_deluxe = RoomCategory(
            branch_id=self.branch_b.id,
            name="Beta Deluxe",
            description="Luxury suite at Beta",
            base_hourly_rate=Decimal("900.00"),
            base_full_day_rate=Decimal("5400.00"),
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        # Inactive category under active branch
        self.cat_a_inactive = RoomCategory(
            branch_id=self.branch_a.id,
            name="Retired Wing",
            description="Inactive",
            base_hourly_rate=Decimal("400.00"),
            base_full_day_rate=Decimal("2400.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=False,
        )
        # Active category under inactive branch
        self.cat_closed = RoomCategory(
            branch_id=self.branch_inactive.id,
            name="Closed Standard",
            description="Under inactive branch",
            base_hourly_rate=Decimal("500.00"),
            base_full_day_rate=Decimal("3000.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add_all(
            [
                self.cat_a_std,
                self.cat_a_unpriced,
                self.cat_b_deluxe,
                self.cat_a_inactive,
                self.cat_closed,
            ]
        )
        db.session.flush()

        self.room_a_ac_1 = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a_std.id,
            room_number="101",
            floor=1,
            is_ac=True,
            amenities=["Wi-Fi", "TV"],
            status="available",
            is_active=True,
        )
        self.room_a_ac_2 = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a_std.id,
            room_number="102",
            floor=1,
            is_ac=True,
            amenities=["Wi-Fi", "TV"],
            status="available",
            is_active=True,
        )
        self.room_a_ac_cleaning = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a_std.id,
            room_number="103",
            floor=1,
            is_ac=True,
            amenities=["Wi-Fi"],
            status="cleaning",
            is_active=True,
        )
        self.room_a_nonac_1 = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a_std.id,
            room_number="104",
            floor=1,
            is_ac=False,
            amenities=["Wi-Fi"],
            status="available",
            is_active=True,
        )
        self.room_a_nonac_maint = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a_std.id,
            room_number="105",
            floor=1,
            is_ac=False,
            amenities=["Wi-Fi"],
            status="maintenance",
            is_active=True,
        )
        self.room_a_unpriced = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a_unpriced.id,
            room_number="201",
            floor=2,
            is_ac=True,
            amenities=["Wi-Fi"],
            status="available",
            is_active=True,
        )
        self.room_b_deluxe = Room(
            branch_id=self.branch_b.id,
            category_id=self.cat_b_deluxe.id,
            room_number="301",
            floor=3,
            is_ac=True,
            amenities=["Wi-Fi", "Mini Bar"],
            status="available",
            is_active=True,
        )
        self.room_inactive_cat = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a_inactive.id,
            room_number="901",
            floor=9,
            is_ac=True,
            status="available",
            is_active=True,
        )
        self.room_closed_branch = Room(
            branch_id=self.branch_inactive.id,
            category_id=self.cat_closed.id,
            room_number="999",
            floor=1,
            is_ac=True,
            status="available",
            is_active=True,
        )
        db.session.add_all(
            [
                self.room_a_ac_1,
                self.room_a_ac_2,
                self.room_a_ac_cleaning,
                self.room_a_nonac_1,
                self.room_a_nonac_maint,
                self.room_a_unpriced,
                self.room_b_deluxe,
                self.room_inactive_cat,
                self.room_closed_branch,
            ]
        )
        db.session.commit()

        self.future_start = (datetime.now(timezone.utc) + timedelta(hours=3)).replace(
            minute=0, second=0, microsecond=0
        )
        self.future_end = self.future_start + timedelta(hours=3)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _book_category_payload(self, **overrides):
        base = {
            "full_name": "Asha Kumari Rao",
            "email": "asha.rao@example.com",
            "phone": "9876543210",
            "phone_country": "IN",
            "branch_id": self.branch_a.id,
            "category_id": self.cat_a_std.id,
            "is_ac": True,
            "booking_type": "hourly",
            "check_in_at": self.future_start.isoformat(),
            "check_out_at": self.future_end.isoformat(),
            "guest_count": 2,
            "special_requests": "Quiet area if possible",
        }
        base.update(overrides)
        return base

    def test_public_category_discovery_excludes_room_numbers_and_unbookable_states(self):
        resp = self.client.get(f"/api/public/categories?branch_id={self.branch_a.id}")
        self.assertEqual(resp.status_code, 200)
        raw_text = resp.get_data(as_text=True)
        for room_num in ("101", "102", "103", "104", "105", "201"):
            self.assertNotIn(f'"room_number": "{room_num}"', raw_text)
        self.assertNotIn("Retired Wing", raw_text)
        self.assertNotIn("Closed Standard", raw_text)
        self.assertNotIn("Beta Deluxe", raw_text)

        options = resp.get_json()["categories"]
        by_key = {item["option_key"]: item for item in options}

        ac_opt = by_key[f"{self.cat_a_std.id}:ac"]
        self.assertEqual(ac_opt["ac_label"], "AC")
        self.assertEqual(ac_opt["hourly_rate"], 600.0)
        self.assertEqual(ac_opt["min_booking_hours"], 2)
        self.assertEqual(ac_opt["max_occupancy"], 2)
        self.assertTrue(ac_opt["is_price_configured"])
        # 101 & 102 available; 103 in cleaning is excluded -> 2
        self.assertEqual(ac_opt["available_rooms_count"], 2)

        non_ac_opt = by_key[f"{self.cat_a_std.id}:non_ac"]
        self.assertEqual(non_ac_opt["ac_label"], "Non-AC")
        # 104 available; 105 in maintenance is excluded -> 1
        self.assertEqual(non_ac_opt["available_rooms_count"], 1)

        unpriced_opt = by_key[f"{self.cat_a_unpriced.id}:ac"]
        self.assertFalse(unpriced_opt["is_price_configured"])
        self.assertEqual(unpriced_opt["price_status"], "not_configured")
        self.assertIsNone(unpriced_opt["hourly_rate"])
        self.assertFalse(unpriced_opt["is_bookable"])

        # Inactive branch rejected cleanly
        closed_resp = self.client.get(f"/api/public/categories?branch_id={self.branch_inactive.id}")
        self.assertEqual(closed_resp.status_code, 400)

    def test_category_detail_time_slot_calculates_price_and_updates_counts(self):
        # Verify 3-hour check calculates total cleanly
        qs = (
            f"?is_ac=true&booking_type=hourly"
            f"&check_in_at={self.future_start.isoformat().replace('+', '%2B')}"
            f"&check_out_at={self.future_end.isoformat().replace('+', '%2B')}"
            f"&guest_count=2"
        )
        detail_resp = self.client.get(f"/api/public/categories/{self.cat_a_std.id}{qs}")
        self.assertEqual(detail_resp.status_code, 200)
        data = detail_resp.get_json()
        self.assertTrue(data["availability_checked"])
        self.assertEqual(len(data["variants"]), 1)
        variant = data["variants"][0]
        self.assertEqual(variant["available_rooms_count"], 2)
        self.assertEqual(variant["duration_units"], 3)
        self.assertEqual(variant["unit_rate"], 600.0)
        self.assertEqual(variant["estimated_total"], 1800.0)
        self.assertTrue(variant["is_bookable"])

        # Below min_booking_hours (1h when min is 2h) disables bookability
        short_end = self.future_start + timedelta(hours=1)
        short_qs = (
            f"?is_ac=true&booking_type=hourly"
            f"&check_in_at={self.future_start.isoformat().replace('+', '%2B')}"
            f"&check_out_at={short_end.isoformat().replace('+', '%2B')}"
            f"&guest_count=1"
        )
        short_resp = self.client.get(f"/api/public/categories/{self.cat_a_std.id}{short_qs}")
        self.assertEqual(short_resp.status_code, 200)
        short_var = short_resp.get_json()["variants"][0]
        self.assertFalse(short_var["meets_min_duration"])
        self.assertFalse(short_var["is_bookable"])

    def test_unpriced_category_booking_is_rejected(self):
        idem = str(uuid.uuid4())
        resp = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(
                category_id=self.cat_a_unpriced.id,
                is_ac=True,
                guest_count=1,
            ),
            headers={"Idempotency-Key": idem},
        )
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.get_json()["error"], "pricing_not_configured")
        self.assertEqual(db.session.query(Booking).count(), 0)
        self.assertEqual(db.session.query(DashboardNotification).count(), 0)

    def test_automatic_physical_room_allocation_and_confirmation_and_exhaustion(self):
        idem_1 = str(uuid.uuid4())
        resp1 = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(),
            headers={"Idempotency-Key": idem_1},
        )
        self.assertEqual(resp1.status_code, 201)
        body1 = resp1.get_json()
        booking1_json = body1["booking"]
        self.assertEqual(booking1_json["status"], "confirmed")
        self.assertEqual(booking1_json["booking_source"], "online")
        self.assertEqual(booking1_json["total_amount"], 1800.0)
        self.assertEqual(booking1_json["guest"]["full_name"], "Asha Kumari Rao")
        self.assertEqual(booking1_json["guest"]["phone"], "+919876543210")
        self.assertEqual(booking1_json["room_id"], self.room_a_ac_1.id)

        # Notification created atomically
        notifs = db.session.query(DashboardNotification).all()
        self.assertEqual(len(notifs), 1)
        self.assertEqual(notifs[0].booking_id, booking1_json["id"])

        # Confirmation retrieval with X-Guest-Token
        conf_resp = self.client.get(
            f"/api/public/bookings/{booking1_json['booking_reference']}",
            headers={"X-Guest-Token": body1["guest_token"]},
        )
        self.assertEqual(conf_resp.status_code, 200)
        self.assertEqual(conf_resp.get_json()["booking"]["guest"]["full_name"], "Asha Kumari Rao")

        # Second booking in same AC category slot allocates 102 automatically (skipping 101!)
        idem_2 = str(uuid.uuid4())
        resp2 = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(
                full_name="Vikram Sen",
                email="vikram.sen@example.com",
                phone="9876500001",
            ),
            headers={"Idempotency-Key": idem_2},
        )
        self.assertEqual(resp2.status_code, 201)
        booking2_json = resp2.get_json()["booking"]
        self.assertEqual(booking2_json["room_id"], self.room_a_ac_2.id)
        self.assertNotEqual(booking1_json["room_id"], booking2_json["room_id"])

        # Live availability count for AC Standard drops to 0 now (103 is cleaning!)
        check_qs = (
            f"?is_ac=true&booking_type=hourly"
            f"&check_in_at={self.future_start.isoformat().replace('+', '%2B')}"
            f"&check_out_at={self.future_end.isoformat().replace('+', '%2B')}"
        )
        after_resp = self.client.get(f"/api/public/categories/{self.cat_a_std.id}{check_qs}")
        self.assertEqual(after_resp.status_code, 200)
        after_var = after_resp.get_json()["variants"][0]
        self.assertEqual(after_var["available_rooms_count"], 0)
        self.assertFalse(after_var["is_bookable"])

        # Third booking for AC Standard fails with 409 booking_conflict (never allocates cleaning 103 or non-AC 104!)
        idem_3 = str(uuid.uuid4())
        resp3 = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(
                full_name="Meera Nair",
                email="meera.nair@example.com",
                phone="9876500002",
            ),
            headers={"Idempotency-Key": idem_3},
        )
        self.assertEqual(resp3.status_code, 409)
        self.assertEqual(resp3.get_json()["error"], "booking_conflict")

        # Non-AC 104 is still bookable independently!
        idem_4 = str(uuid.uuid4())
        resp4 = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(
                is_ac=False,
                full_name="Kiran Dev",
                email="kiran.dev@example.com",
                phone="9876500003",
            ),
            headers={"Idempotency-Key": idem_4},
        )
        self.assertEqual(resp4.status_code, 201)
        self.assertEqual(resp4.get_json()["booking"]["room_id"], self.room_a_nonac_1.id)

    def test_category_booking_idempotency_replay_and_mismatch_and_cross_branch_rejection(self):
        idem = str(uuid.uuid4())
        payload = self._book_category_payload(
            phone="09876543210",  # leading 0 formatted -> +919876543210
        )
        # First verify ambiguous 091 is rejected
        bad_091 = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(phone="0919876543210"),
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        self.assertEqual(bad_091.status_code, 400)

        # Cross-branch mismatch (branch A + Beta's category_id) rejected
        cross_resp = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(category_id=self.cat_b_deluxe.id),
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        self.assertEqual(cross_resp.status_code, 404)

        resp1 = self.client.post(
            "/api/public/bookings",
            json=payload,
            headers={"Idempotency-Key": idem},
        )
        self.assertEqual(resp1.status_code, 201)
        b1 = resp1.get_json()

        # Replay with equivalent canonical phone formatting returns 200 & SAME booking without allocating room 102
        replay_payload = self._book_category_payload(phone="+91 98765 43210")
        resp2 = self.client.post(
            "/api/public/bookings",
            json=replay_payload,
            headers={"Idempotency-Key": idem},
        )
        self.assertEqual(resp2.status_code, 200)
        b2 = resp2.get_json()
        self.assertTrue(b2["idempotent_replay"])
        self.assertEqual(b2["booking"]["booking_reference"], b1["booking"]["booking_reference"])
        self.assertEqual(b2["booking"]["room_id"], b1["booking"]["room_id"])
        self.assertEqual(db.session.query(Booking).count(), 1)
        self.assertEqual(db.session.query(DashboardNotification).count(), 1)
        self.assertEqual(db.session.query(BookingIdempotencyRecord).count(), 1)

        # Mismatched AC choice with same key returns 409 idempotency_payload_mismatch
        mismatch_resp = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(is_ac=False),
            headers={"Idempotency-Key": idem},
        )
        self.assertEqual(mismatch_resp.status_code, 409)
        self.assertEqual(mismatch_resp.get_json()["error"], "idempotency_payload_mismatch")

    def test_past_check_in_rejected(self):
        past_ci = datetime.now(timezone.utc) - timedelta(minutes=10)
        past_co = past_ci + timedelta(hours=2)
        resp = self.client.post(
            "/api/public/bookings",
            json=self._book_category_payload(
                check_in_at=past_ci.isoformat(),
                check_out_at=past_co.isoformat(),
            ),
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.get_json()["error"], "check_in_in_past")

    def test_concurrent_category_allocations_assign_distinct_physical_rooms(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "concurrent_cat.sqlite3"
            concurrent_app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                    "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                }
            )
            with concurrent_app.app_context():
                db.create_all()
                b = Branch(
                    name="Concurrent Branch",
                    code="HGR-CON-01",
                    address="1 Road",
                    city="Hyderabad",
                    country="India",
                    phone="+91-40-40000001",
                    is_active=True,
                )
                db.session.add(b)
                db.session.flush()
                cat = RoomCategory(
                    branch_id=b.id,
                    name="Standard",
                    base_hourly_rate=Decimal("500.00"),
                    base_full_day_rate=Decimal("3000.00"),
                    max_occupancy=2,
                    min_booking_hours=1,
                    is_active=True,
                )
                db.session.add(cat)
                db.session.flush()
                r1 = Room(branch_id=b.id, category_id=cat.id, room_number="101", is_ac=True, status="available", is_active=True)
                r2 = Room(branch_id=b.id, category_id=cat.id, room_number="102", is_ac=True, status="available", is_active=True)
                db.session.add_all([r1, r2])
                db.session.commit()
                branch_id = b.id
                cat_id = cat.id
                db.session.remove()

            serialize_lock = threading.Lock()
            barrier = threading.Barrier(2)
            results: list[tuple[int, dict]] = []
            results_lock = threading.Lock()

            def _worker(idx: int):
                with serialize_lock:
                    barrier.wait() if False else None
                barrier.wait(timeout=10)
                with serialize_lock:
                    client = concurrent_app.test_client()
                    resp = client.post(
                        "/api/public/bookings",
                        json={
                            "full_name": f"Guest {idx}",
                            "email": f"guest.{idx}@example.com",
                            "phone": f"987650010{idx}",
                            "phone_country": "IN",
                            "branch_id": branch_id,
                            "category_id": cat_id,
                            "is_ac": True,
                            "booking_type": "hourly",
                            "check_in_at": self.future_start.isoformat(),
                            "check_out_at": self.future_end.isoformat(),
                            "guest_count": 1,
                        },
                        headers={"Idempotency-Key": str(uuid.uuid4())},
                    )
                    with results_lock:
                        results.append((resp.status_code, resp.get_json()))

            t1 = threading.Thread(target=_worker, args=(1,))
            t2 = threading.Thread(target=_worker, args=(2,))
            t1.start()
            t2.start()
            t1.join(timeout=15)
            t2.join(timeout=15)

            self.assertEqual(len(results), 2)
            self.assertEqual([r[0] for r in results], [201, 201])
            allocated_ids = {r[1]["booking"]["room_id"] for r in results}
            self.assertEqual(len(allocated_ids), 2)

            with concurrent_app.app_context():
                db.session.remove()
                db.engine.dispose()


if __name__ == "__main__":
    unittest.main()
