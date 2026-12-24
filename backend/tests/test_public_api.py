import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlencode

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Booking, Branch, Payment, Room, RoomCategory, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestPublicCatalogAndAvailabilityAPI(unittest.TestCase):
    """Isolated tests for Day 8 Phase 2A public read-only catalog and availability APIs."""

    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branch_hyd = Branch(
            name="HotelHGrand Hyderabad",
            code="HGR-HYD-01",
            address="Plot 42, Banjara Hills",
            city="Hyderabad",
            state="Telangana",
            country="India",
            postal_code="500034",
            phone="+91-40-40001001",
            email="hyderabad@hotelhgrand.in",
            is_active=True,
        )
        self.branch_blr = Branch(
            name="HotelHGrand Bengaluru",
            code="HGR-BLR-01",
            address="88, Indiranagar",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            postal_code="560038",
            phone="+91-80-40002002",
            email="bengaluru@hotelhgrand.in",
            is_active=True,
        )
        self.branch_inactive = Branch(
            name="HotelHGrand Closed",
            code="HGR-OLD-01",
            address="99 Old Road",
            city="Pune",
            state="Maharashtra",
            country="India",
            postal_code="411001",
            phone="+91-20-40009999",
            email="closed@hotelhgrand.in",
            is_active=False,
        )
        db.session.add_all([self.branch_hyd, self.branch_blr, self.branch_inactive])
        db.session.flush()

        self.cat_hyd_deluxe = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Deluxe",
            description="Spacious deluxe room",
            base_hourly_rate=Decimal("750.00"),
            base_full_day_rate=Decimal("4500.00"),
            max_occupancy=3,
            min_booking_hours=2,
            is_active=True,
        )
        self.cat_hyd_std = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Standard",
            description="Cozy standard room",
            base_hourly_rate=Decimal("500.00"),
            base_full_day_rate=Decimal("3000.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        self.cat_hyd_inactive = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Retired",
            description="Retired category",
            base_hourly_rate=Decimal("400.00"),
            base_full_day_rate=Decimal("2400.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=False,
        )
        self.cat_blr_suite = RoomCategory(
            branch_id=self.branch_blr.id,
            name="Suite",
            description="Executive suite",
            base_hourly_rate=Decimal("1200.00"),
            base_full_day_rate=Decimal("7000.00"),
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        self.cat_inactive_branch = RoomCategory(
            branch_id=self.branch_inactive.id,
            name="Legacy",
            description="Inactive branch category",
            base_hourly_rate=Decimal("300.00"),
            base_full_day_rate=Decimal("1800.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add_all(
            [
                self.cat_hyd_deluxe,
                self.cat_hyd_std,
                self.cat_hyd_inactive,
                self.cat_blr_suite,
                self.cat_inactive_branch,
            ]
        )
        db.session.flush()

        self.room_hyd_101 = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="101",
            floor=1,
            status="available",
            is_active=True,
            notes="SECRET INTERNAL NOTE: VIP alarm code 9999",
        )
        self.room_hyd_102 = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_std.id,
            room_number="102",
            floor=1,
            status="available",
            is_active=True,
            notes="Internal housekeeping note",
        )
        self.room_hyd_maint = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="103",
            floor=1,
            status="maintenance",
            is_active=True,
            notes="AC repair",
        )
        self.room_hyd_inactive = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="104",
            floor=1,
            status="available",
            is_active=False,
        )
        self.room_hyd_bad_cat = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_inactive.id,
            room_number="105",
            floor=1,
            status="available",
            is_active=True,
        )
        self.room_blr_201 = Room(
            branch_id=self.branch_blr.id,
            category_id=self.cat_blr_suite.id,
            room_number="201",
            floor=2,
            status="available",
            is_active=True,
        )
        self.room_inactive_branch = Room(
            branch_id=self.branch_inactive.id,
            category_id=self.cat_inactive_branch.id,
            room_number="901",
            floor=9,
            status="available",
            is_active=True,
        )
        db.session.add_all(
            [
                self.room_hyd_101,
                self.room_hyd_102,
                self.room_hyd_maint,
                self.room_hyd_inactive,
                self.room_hyd_bad_cat,
                self.room_blr_201,
                self.room_inactive_branch,
            ]
        )
        db.session.flush()

        self.customer = User(
            full_name="Asha Customer",
            email="asha@example.com",
            phone="+91-9000000001",
            role="customer",
            is_active=True,
        )
        self.customer.set_password("StrongPassword!1")
        self.hyd_mgr = User(
            full_name="HYD Manager",
            email="hyd@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.branch_hyd.id,
            is_active=True,
        )
        self.hyd_mgr.set_password("StrongPassword!1")
        db.session.add_all([self.customer, self.hyd_mgr])
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _login(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": "StrongPassword!1"},
        )
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()["access_token"]

    def _pub_avail_url(self, **params) -> str:
        return f"/api/public/availability?{urlencode(params)}"

    def _auth_avail_url(self, **params) -> str:
        return f"/api/rooms/availability?{urlencode(params)}"

    def test_public_branches_list_detail_and_exclusion_of_inactive_or_internal_fields(self):
        # Anonymous user lists active branches only, ordered by id
        resp = self.client.get("/api/public/branches")
        self.assertEqual(resp.status_code, 200)
        branches = resp.get_json()["branches"]
        self.assertEqual([b["id"] for b in branches], [self.branch_hyd.id, self.branch_blr.id])

        expected_keys = {
            "id",
            "name",
            "code",
            "address",
            "city",
            "state",
            "country",
            "postal_code",
            "phone",
            "whatsapp",
            "email",
            "google_maps_url",
            "latitude",
            "longitude",
        }
        for b in branches:
            self.assertEqual(set(b.keys()), expected_keys)
            self.assertNotIn("is_active", b)
            self.assertNotIn("created_at", b)
            self.assertNotIn("updated_at", b)

        # Active branch detail succeeds
        detail = self.client.get(f"/api/public/branches/{self.branch_hyd.id}")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.get_json()["branch"]["code"], "HGR-HYD-01")
        self.assertEqual(set(detail.get_json()["branch"].keys()), expected_keys)

        # Inactive and nonexistent branches return 404
        self.assertEqual(
            self.client.get(f"/api/public/branches/{self.branch_inactive.id}").status_code,
            404,
        )
        self.assertEqual(self.client.get("/api/public/branches/999999").status_code, 404)

        # If placeholder dev address is present, _serialize_public_branch omits it cleanly
        self.branch_hyd.address = "Temporary Dev Property, Test"
        self.branch_hyd.whatsapp = "8328441629"
        self.branch_hyd.google_maps_url = (
            "https://www.google.com/maps/place/HOTEL+H+GRAND/@17.3257908,78.5574845,17z/"
        )
        self.branch_hyd.email = None
        db.session.commit()
        sanitized_detail = self.client.get(f"/api/public/branches/{self.branch_hyd.id}")
        self.assertEqual(sanitized_detail.status_code, 200)
        b_payload = sanitized_detail.get_json()["branch"]
        self.assertIsNone(b_payload["address"])
        self.assertIsNone(b_payload["email"])
        self.assertEqual(b_payload["whatsapp"], "8328441629")
        self.assertIn("google.com/maps", b_payload["google_maps_url"])

        # If all branches are deactivated, returns empty list cleanly
        self.branch_hyd.is_active = False
        self.branch_blr.is_active = False
        db.session.commit()
        empty_resp = self.client.get("/api/public/branches")
        self.assertEqual(empty_resp.status_code, 200)
        self.assertEqual(empty_resp.get_json(), {"branches": []})

    def test_public_rooms_list_filters_detail_and_safe_fields(self):
        # Anonymous user sees active, operationally bookable rooms under active branches and categories
        resp = self.client.get("/api/public/rooms")
        self.assertEqual(resp.status_code, 200)
        rooms = resp.get_json()["rooms"]
        self.assertEqual(
            {r["id"] for r in rooms},
            {self.room_hyd_101.id, self.room_hyd_102.id, self.room_blr_201.id},
        )
        # Verify excluded ineligible and operationally unbookable rooms
        room_ids = {r["id"] for r in rooms}
        self.assertNotIn(self.room_hyd_maint.id, room_ids)
        self.assertNotIn(self.room_hyd_inactive.id, room_ids)
        self.assertNotIn(self.room_hyd_bad_cat.id, room_ids)
        self.assertNotIn(self.room_inactive_branch.id, room_ids)

        for r in rooms:
            self.assertEqual(
                set(r.keys()),
                {
                    "id",
                    "branch_id",
                    "category_id",
                    "room_number",
                    "floor",
                    "is_ac",
                    "is_operationally_bookable",
                    "amenities",
                    "effective_hourly_rate",
                    "effective_full_day_rate",
                    "effective_min_booking_hours",
                    "effective_max_occupancy",
                    "category",
                    "branch",
                },
            )
            self.assertIs(r["is_operationally_bookable"], True)
            self.assertNotIn("notes", r)
            self.assertNotIn("status", r)
            self.assertNotIn("is_active", r)
            self.assertNotIn("created_at", r)
            self.assertNotIn("updated_at", r)
            self.assertNotIn("hourly_rate", r)
            self.assertNotIn("full_day_rate", r)
            self.assertNotIn("min_booking_hours", r)
            self.assertNotIn("max_occupancy", r)
            self.assertEqual(
                set(r["category"].keys()),
                {
                    "id",
                    "name",
                    "description",
                    "max_occupancy",
                    "min_booking_hours",
                    "base_hourly_rate",
                    "base_full_day_rate",
                },
            )
            self.assertEqual(set(r["branch"].keys()), {"id", "name", "city"})

        # Branch filtering
        blr_rooms = self.client.get(f"/api/public/rooms?branch_id={self.branch_blr.id}")
        self.assertEqual(blr_rooms.status_code, 200)
        self.assertEqual([r["id"] for r in blr_rooms.get_json()["rooms"]], [self.room_blr_201.id])

        # Category filtering
        std_rooms = self.client.get(f"/api/public/rooms?category_id={self.cat_hyd_std.id}")
        self.assertEqual(std_rooms.status_code, 200)
        self.assertEqual([r["id"] for r in std_rooms.get_json()["rooms"]], [self.room_hyd_102.id])

        # Invalid filter values rejected with 400
        for bad_q in ("branch_id=abc", "branch_id=0", "category_id=-1", "category_id=xyz"):
            self.assertEqual(self.client.get(f"/api/public/rooms?{bad_q}").status_code, 400)

        # Room detail succeeds for eligible room and hides internal notes/status
        detail = self.client.get(f"/api/public/rooms/{self.room_hyd_101.id}")
        self.assertEqual(detail.status_code, 200)
        room_data = detail.get_json()["room"]
        self.assertEqual(room_data["room_number"], "101")
        self.assertIs(room_data["is_operationally_bookable"], True)
        self.assertEqual(room_data["category"]["base_hourly_rate"], 750.0)
        self.assertEqual(room_data["category"]["base_full_day_rate"], 4500.0)
        self.assertNotIn("notes", room_data)
        self.assertNotIn("status", room_data)
        self.assertNotIn("SECRET", detail.get_data(as_text=True))

        # Operationally unbookable room stays hidden in listings, returns safe flag on detail
        maint_detail = self.client.get(f"/api/public/rooms/{self.room_hyd_maint.id}")
        self.assertEqual(maint_detail.status_code, 200)
        maint_data = maint_detail.get_json()["room"]
        self.assertIs(maint_data["is_operationally_bookable"], False)
        self.assertNotIn("notes", maint_data)
        self.assertNotIn("status", maint_data)
        self.assertNotIn("SECRET", maint_detail.get_data(as_text=True))

        # Ineligible or nonexistent rooms return 404
        for hidden_id in (
            self.room_hyd_inactive.id,
            self.room_hyd_bad_cat.id,
            self.room_inactive_branch.id,
            999999,
        ):
            self.assertEqual(
                self.client.get(f"/api/public/rooms/{hidden_id}").status_code,
                404,
            )

    def test_public_availability_validation_filtering_overlaps_and_pricing_match(self):
        t_in = datetime.now(timezone.utc).replace(
            minute=0, second=0, microsecond=0
            ) + timedelta(days=1)
        t_out = t_in + timedelta(hours=2)

        # Validation failures (400 / 404)
        self.assertEqual(self.client.get("/api/public/availability").status_code, 400)
        self.assertEqual(
            self.client.get(
                self._pub_avail_url(
                    check_in_at="2026-12-18T10:00:00",
                    check_out_at="2026-12-18T12:00:00",
                )
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.get(
                self._pub_avail_url(
                    check_in_at="not-a-timestamp",
                    check_out_at=t_out.isoformat(),
                )
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.get(
                self._pub_avail_url(
                    check_in_at=t_out.isoformat(),
                    check_out_at=t_in.isoformat(),
                )
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.get(
                self._pub_avail_url(
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                    booking_type="weekly",
                )
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.get(
                self._pub_avail_url(
                    check_in_at=t_in.isoformat(),
                    check_out_at=(t_in + timedelta(minutes=90)).isoformat(),
                    booking_type="hourly",
                )
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.get(
                self._pub_avail_url(
                    check_in_at=t_in.isoformat(),
                    check_out_at=(t_in + timedelta(hours=36)).isoformat(),
                    booking_type="full_day",
                )
            ).status_code,
            400,
        )
        for bad_param in (
            {"guest_count": 0},
            {"guest_count": "two"},
            {"branch_id": 0},
            {"category_id": "abc"},
            {"room_id": -5},
            {"branch_id": self.branch_inactive.id},
        ):
            self.assertEqual(
                self.client.get(
                    self._pub_avail_url(
                        check_in_at=t_in.isoformat(),
                        check_out_at=t_out.isoformat(),
                        **bad_param,
                    )
                ).status_code,
                400,
            )
        self.assertEqual(
            self.client.get(
                self._pub_avail_url(
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                    branch_id=999999,
                )
            ).status_code,
            404,
        )

        # Create a confirmed booking on room_hyd_101 [10:00Z, 12:00Z) and a pending booking on room_hyd_102
        confirmed_b = Booking(
            booking_reference="HGR-PUB-CONF-1",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_101.id,
            user_id=self.customer.id,
            booking_type="hourly",
            status="confirmed",
            check_in_at=t_in,
            check_out_at=t_out,
            guest_count=2,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        pending_b = Booking(
            booking_reference="HGR-PUB-PEND-1",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_102.id,
            user_id=self.customer.id,
            booking_type="hourly",
            status="pending",
            check_in_at=t_in,
            check_out_at=t_out,
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("500.00"),
            total_amount=Decimal("1000.00"),
        )
        db.session.add_all([confirmed_b, pending_b])
        db.session.flush()
        db.session.add(
            Payment(
                booking_id=confirmed_b.id,
                branch_id=self.branch_hyd.id,
                user_id=self.customer.id,
                amount=Decimal("1500.00"),
                payment_method="upi",
                status="completed",
                transaction_reference="PUB-SECRET-TXN",
            )
        )
        db.session.commit()

        # Public availability for [10:00Z, 12:00Z):
        # Excludes room_hyd_101 (confirmed), room_hyd_maint (maintenance), inactive room/cat/branch;
        # Includes room_hyd_102 (pending does not block) and room_blr_201.
        pub_resp = self.client.get(
            self._pub_avail_url(
                check_in_at=t_in.isoformat(),
                check_out_at=t_out.isoformat(),
                booking_type="hourly",
            )
        )
        self.assertEqual(pub_resp.status_code, 200)
        pub_json = pub_resp.get_json()
        self.assertEqual(
            {r["id"] for r in pub_json["available_rooms"]},
            {self.room_hyd_102.id, self.room_blr_201.id},
        )
        # Ensure zero leakage of bookings, customer PII, payment refs, or internal notes
        raw_text = pub_resp.get_data(as_text=True)
        for sensitive in ("HGR-PUB-CONF-1", "asha@example.com", "PUB-SECRET-TXN", "SECRET INTERNAL NOTE"):
            self.assertNotIn(sensitive, raw_text)

        # Matches authenticated GET /api/rooms/availability room IDs and estimated_total
        cust_tok = self._login("asha@example.com")
        auth_resp = self.client.get(
            self._auth_avail_url(
                check_in_at=t_in.isoformat(),
                check_out_at=t_out.isoformat(),
                booking_type="hourly",
            ),
            headers={"Authorization": f"Bearer {cust_tok}"},
        )
        self.assertEqual(auth_resp.status_code, 200)
        auth_json = auth_resp.get_json()
        self.assertEqual(
            [r["id"] for r in pub_json["available_rooms"]],
            [r["id"] for r in auth_json["available_rooms"]],
        )
        self.assertEqual(
            [r["estimated_total"] for r in pub_json["available_rooms"]],
            [r["estimated_total"] for r in auth_json["available_rooms"]],
        )

        # Full-day overlap & pricing check
        fd_resp = self.client.get(
            self._pub_avail_url(
                branch_id=self.branch_blr.id,
                booking_type="full_day",
                guest_count=4,
                check_in_at=t_in.isoformat(),
                check_out_at=(t_in + timedelta(days=2)).isoformat(),
            )
        )
        self.assertEqual(fd_resp.status_code, 200)
        fd_rooms = fd_resp.get_json()["available_rooms"]
        self.assertEqual(len(fd_rooms), 1)
        self.assertEqual(fd_rooms[0]["duration_units"], 2)
        self.assertEqual(fd_rooms[0]["unit_rate"], 7000.0)
        self.assertEqual(fd_rooms[0]["estimated_total"], 14000.0)

        # Adjacent back-to-back slot [12:00Z, 14:00Z) on room_hyd_101 IS available
        adj_resp = self.client.get(
            self._pub_avail_url(
                room_id=self.room_hyd_101.id,
                check_in_at=t_out.isoformat(),
                check_out_at=(t_out + timedelta(hours=2)).isoformat(),
            )
        )
        self.assertEqual(adj_resp.status_code, 200)
        self.assertEqual(adj_resp.get_json()["available_count"], 1)

        # Private routes remain strictly protected
        for private_url in (
            "/api/rooms",
            f"/api/rooms/{self.room_hyd_101.id}",
            "/api/room-categories",
            f"/api/room-categories/{self.cat_hyd_deluxe.id}",
            f"/api/rooms/availability?check_in_at={t_in.isoformat()}&check_out_at={t_out.isoformat()}",
        ):
            self.assertEqual(self.client.get(private_url).status_code, 401)

        for staff_only_url in (
            "/api/rooms",
            f"/api/rooms/{self.room_hyd_101.id}",
            "/api/room-categories",
            f"/api/room-categories/{self.cat_hyd_deluxe.id}",
        ):
            self.assertEqual(
                self.client.get(
                    staff_only_url,
                    headers={"Authorization": f"Bearer {cust_tok}"},
                ).status_code,
                403,
            )

    def test_public_catalog_and_availability_reflect_ac_amenities_and_room_overrides(self):
        # Configure room_hyd_101 as Non-AC with amenities and custom rate/occupancy/min_hours overrides
        self.room_hyd_101.is_ac = False
        self.room_hyd_101.amenities = ["Wi-Fi", "Work Desk"]
        self.room_hyd_101.hourly_rate = Decimal("600.00")
        self.room_hyd_101.full_day_rate = Decimal("3600.00")
        self.room_hyd_101.min_booking_hours = 3
        self.room_hyd_101.max_occupancy = 5
        self.room_hyd_102.is_ac = True
        self.room_hyd_102.amenities = ["Wi-Fi", "TV"]
        db.session.commit()

        # Public room detail exposes effective values, is_ac, and amenities without staff notes
        detail_101 = self.client.get(f"/api/public/rooms/{self.room_hyd_101.id}").get_json()["room"]
        self.assertFalse(detail_101["is_ac"])
        self.assertEqual(detail_101["amenities"], ["Wi-Fi", "Work Desk"])
        self.assertEqual(detail_101["effective_hourly_rate"], 600.0)
        self.assertEqual(detail_101["effective_full_day_rate"], 3600.0)
        self.assertEqual(detail_101["effective_min_booking_hours"], 3)
        self.assertEqual(detail_101["effective_max_occupancy"], 5)

        # Public room list supports is_ac filtering and rejects invalid is_ac values
        non_ac_list = self.client.get("/api/public/rooms?is_ac=false").get_json()["rooms"]
        self.assertEqual([r["id"] for r in non_ac_list], [self.room_hyd_101.id])
        ac_list = self.client.get(
            f"/api/public/rooms?branch_id={self.branch_hyd.id}&is_ac=true"
        ).get_json()["rooms"]
        self.assertEqual({r["id"] for r in ac_list}, {self.room_hyd_102.id})
        self.assertEqual(self.client.get("/api/public/rooms?is_ac=bad").status_code, 400)

        t_in = (datetime.now(timezone.utc) + timedelta(days=3)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        # 2-hour window excludes room_hyd_101 due to room override min_booking_hours=3
        short_avail = self.client.get(
            self._pub_avail_url(
                branch_id=self.branch_hyd.id,
                booking_type="hourly",
                check_in_at=t_in.isoformat(),
                check_out_at=(t_in + timedelta(hours=2)).isoformat(),
            )
        ).get_json()
        self.assertEqual([r["id"] for r in short_avail["available_rooms"]], [self.room_hyd_102.id])

        # 3-hour window with guest_count=5 includes room_hyd_101 using effective hourly_rate (600 * 3 = 1800)
        long_avail = self.client.get(
            self._pub_avail_url(
                branch_id=self.branch_hyd.id,
                booking_type="hourly",
                guest_count=5,
                is_ac="false",
                check_in_at=t_in.isoformat(),
                check_out_at=(t_in + timedelta(hours=3)).isoformat(),
            )
        ).get_json()
        self.assertEqual(len(long_avail["available_rooms"]), 1)
        r_avail = long_avail["available_rooms"][0]
        self.assertEqual(r_avail["id"], self.room_hyd_101.id)
        self.assertEqual(r_avail["unit_rate"], 600.0)
        self.assertEqual(r_avail["estimated_total"], 1800.0)
        self.assertFalse(r_avail["is_ac"])
        self.assertEqual(r_avail["amenities"], ["Wi-Fi", "Work Desk"])

    def test_public_listings_and_availability_work_safely_for_unpriced_inventory(self):
        unpriced_cat = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Unpriced Standard",
            base_hourly_rate=None,
            base_full_day_rate=None,
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add(unpriced_cat)
        db.session.flush()

        unpriced_room = Room(
            branch_id=self.branch_hyd.id,
            category_id=unpriced_cat.id,
            room_number="140",
            floor=4,
            status="available",
            is_active=True,
            is_ac=True,
        )
        db.session.add(unpriced_room)
        db.session.commit()

        list_resp = self.client.get(f"/api/public/rooms?category_id={unpriced_cat.id}")
        self.assertEqual(list_resp.status_code, 200)
        rooms_json = list_resp.get_json()["rooms"]
        self.assertEqual(len(rooms_json), 1)
        self.assertIsNone(rooms_json[0]["effective_hourly_rate"])
        self.assertIsNone(rooms_json[0]["effective_full_day_rate"])
        self.assertIsNone(rooms_json[0]["category"]["base_hourly_rate"])
        self.assertIsNone(rooms_json[0]["category"]["base_full_day_rate"])

        detail_resp = self.client.get(f"/api/public/rooms/{unpriced_room.id}")
        self.assertEqual(detail_resp.status_code, 200)
        self.assertIsNone(detail_resp.get_json()["room"]["category"]["base_hourly_rate"])

        # Phase 2D.8: Legacy public availability must never present unpriced rooms as bookable inventory
        t_in = (datetime.now(timezone.utc) + timedelta(days=4)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        for query_params in (
            {
                "branch_id": self.branch_hyd.id,
                "room_id": unpriced_room.id,
                "booking_type": "hourly",
                "check_in_at": t_in.isoformat(),
                "check_out_at": (t_in + timedelta(hours=2)).isoformat(),
            },
            {
                "branch_id": self.branch_hyd.id,
                "room_id": unpriced_room.id,
                "check_in_at": t_in.isoformat(),
                "check_out_at": (t_in + timedelta(hours=2)).isoformat(),
            },
        ):
            avail_resp = self.client.get(self._pub_avail_url(**query_params))
            self.assertEqual(avail_resp.status_code, 200)
            avail_data = avail_resp.get_json()
            self.assertEqual(avail_data["available_count"], 0)
            self.assertEqual(avail_data["available_rooms"], [])

    def test_public_listing_detail_and_availability_operational_status_matrix(self):
        room_hyd_cleaning = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="114",
            floor=1,
            status="cleaning",
            is_active=True,
            is_ac=True,
            notes="SECRET CLEANING NOTE",
        )
        room_hyd_oos = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="115",
            floor=1,
            status="out_of_service",
            is_active=True,
            is_ac=True,
            notes="SECRET OOS NOTE",
        )
        room_hyd_occupied = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="116",
            floor=1,
            status="occupied",
            is_active=True,
            is_ac=True,
            notes="SECRET OCCUPIED NOTE",
        )
        db.session.add_all([room_hyd_cleaning, room_hyd_oos, room_hyd_occupied])
        db.session.commit()

        # Public listing excludes cleaning, maintenance, out_of_service; retains available & occupied
        list_resp = self.client.get("/api/public/rooms")
        self.assertEqual(list_resp.status_code, 200)
        listed_ids = {r["id"] for r in list_resp.get_json()["rooms"]}
        self.assertIn(self.room_hyd_101.id, listed_ids)
        self.assertIn(self.room_hyd_102.id, listed_ids)
        self.assertIn(room_hyd_occupied.id, listed_ids)
        self.assertIn(self.room_blr_201.id, listed_ids)
        self.assertNotIn(room_hyd_cleaning.id, listed_ids)
        self.assertNotIn(self.room_hyd_maint.id, listed_ids)
        self.assertNotIn(room_hyd_oos.id, listed_ids)

        # Direct room details expose is_operationally_bookable accurately without notes or raw status
        expected_bookable = [
            (self.room_hyd_101.id, True),
            (room_hyd_occupied.id, True),
            (room_hyd_cleaning.id, False),
            (self.room_hyd_maint.id, False),
            (room_hyd_oos.id, False),
        ]
        for rid, is_bookable in expected_bookable:
            detail_resp = self.client.get(f"/api/public/rooms/{rid}")
            self.assertEqual(detail_resp.status_code, 200)
            payload = detail_resp.get_json()["room"]
            self.assertIs(payload["is_operationally_bookable"], is_bookable)
            self.assertNotIn("status", payload)
            self.assertNotIn("notes", payload)
            self.assertNotIn("SECRET", detail_resp.get_data(as_text=True))

        # Public availability excludes cleaning, maintenance, out_of_service; retains available & occupied
        t_in = (datetime.now(timezone.utc) + timedelta(days=5)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        t_out = t_in + timedelta(hours=2)
        avail_resp = self.client.get(
            self._pub_avail_url(
                branch_id=self.branch_hyd.id,
                booking_type="hourly",
                check_in_at=t_in.isoformat(),
                check_out_at=t_out.isoformat(),
            )
        )
        self.assertEqual(avail_resp.status_code, 200)
        avail_ids = {r["id"] for r in avail_resp.get_json()["available_rooms"]}
        self.assertIn(self.room_hyd_101.id, avail_ids)
        self.assertIn(self.room_hyd_102.id, avail_ids)
        self.assertIn(room_hyd_occupied.id, avail_ids)
        self.assertNotIn(room_hyd_cleaning.id, avail_ids)
        self.assertNotIn(self.room_hyd_maint.id, avail_ids)
        self.assertNotIn(room_hyd_oos.id, avail_ids)

    def test_public_booking_retrieve_and_gateway_configured_flag(self):
        t_in = (datetime.now(timezone.utc) + timedelta(days=6)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        t_out = t_in + timedelta(hours=2)
        create_resp = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": t_in.isoformat(),
                "check_out_at": t_out.isoformat(),
                "guest_count": 2,
                "full_name": "Lookup Guest",
                "email": "lookup.guest@example.com",
                "phone": "+919876543210",
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        ref = create_resp.get_json()["booking"]["booking_reference"]
        token = create_resp.get_json()["guest_token"]

        orig_enabled = self.app.config.get("ONLINE_PAYMENTS_ENABLED")
        orig_key_id = self.app.config.get("RAZORPAY_KEY_ID")
        orig_key_secret = self.app.config.get("RAZORPAY_KEY_SECRET")
        self.app.config["ONLINE_PAYMENTS_ENABLED"] = False
        self.app.config["RAZORPAY_KEY_ID"] = "rzp_test_unit_check"
        self.app.config["RAZORPAY_KEY_SECRET"] = "secret_unit_check"
        try:
            paused_with_keys = self.client.get(
                f"/api/public/bookings/{ref}/payments/status",
                headers={"X-Guest-Token": token},
            )
            self.assertEqual(paused_with_keys.status_code, 200)
            self.assertIs(paused_with_keys.get_json()["gateway_configured"], False)
            self.assertIs(paused_with_keys.get_json()["payments_enabled"], False)
            self.assertEqual(paused_with_keys.get_json()["payment_status"], "unpaid")

            order_blocked = self.client.post(
                f"/api/public/bookings/{ref}/payments/order",
                headers={"X-Guest-Token": token},
                json={},
            )
            self.assertEqual(order_blocked.status_code, 503)
            self.assertEqual(order_blocked.get_json()["error"], "online_payments_paused")

            self.app.config["ONLINE_PAYMENTS_ENABLED"] = True
            self.app.config["RAZORPAY_KEY_ID"] = ""
            self.app.config["RAZORPAY_KEY_SECRET"] = ""
            paused_no_keys = self.client.get(
                f"/api/public/bookings/{ref}/payments/status",
                headers={"X-Guest-Token": token},
            )
            self.assertEqual(paused_no_keys.status_code, 200)
            self.assertIs(paused_no_keys.get_json()["gateway_configured"], False)

            self.app.config["RAZORPAY_KEY_ID"] = "rzp_test_unit_check"
            self.app.config["RAZORPAY_KEY_SECRET"] = "secret_unit_check"
            ready_resp = self.client.get(
                f"/api/public/bookings/{ref}/payments/status",
                headers={"X-Guest-Token": token},
            )
            self.assertEqual(ready_resp.status_code, 200)
            self.assertIs(ready_resp.get_json()["gateway_configured"], True)
            self.assertIs(ready_resp.get_json()["payments_enabled"], True)
        finally:
            self.app.config["ONLINE_PAYMENTS_ENABLED"] = orig_enabled
            self.app.config["RAZORPAY_KEY_ID"] = orig_key_id
            self.app.config["RAZORPAY_KEY_SECRET"] = orig_key_secret

        bad_email = self.client.post(
            "/api/public/bookings/retrieve",
            json={
                "booking_reference": ref,
                "email": "wrong@example.com",
                "phone": "+919876543210",
            },
        )
        self.assertEqual(bad_email.status_code, 404)

        bad_phone = self.client.post(
            "/api/public/bookings/retrieve",
            json={
                "booking_reference": ref,
                "email": "lookup.guest@example.com",
                "phone": "+919111111111",
            },
        )
        self.assertEqual(bad_phone.status_code, 404)

        ok_resp = self.client.post(
            "/api/public/bookings/retrieve",
            json={
                "booking_reference": ref.lower(),
                "email": "  LOOKUP.GUEST@example.com ",
                "phone": "9876543210",
                "phone_country": "IN",
            },
        )
        self.assertEqual(ok_resp.status_code, 200)
        body = ok_resp.get_json()
        self.assertEqual(body["booking"]["booking_reference"], ref)
        self.assertTrue(body.get("guest_token"))

    def test_public_category_sanitizes_placeholder_dev_description(self):
        self.cat_hyd_deluxe.description = (
            "Temporary development room category (pricing not configured)."
        )
        db.session.commit()

        cats_resp = self.client.get(f"/api/public/categories?branch_id={self.branch_hyd.id}")
        self.assertEqual(cats_resp.status_code, 200)
        for item in cats_resp.get_json()["categories"]:
            if item["category_id"] == self.cat_hyd_deluxe.id:
                self.assertIsNone(item["description"])

        detail_resp = self.client.get(f"/api/public/categories/{self.cat_hyd_deluxe.id}")
        self.assertEqual(detail_resp.status_code, 200)
        self.assertIsNone(detail_resp.get_json()["category"]["description"])
        for variant in detail_resp.get_json()["variants"]:
            self.assertIsNone(variant["description"])

        rooms_resp = self.client.get(f"/api/public/rooms?branch_id={self.branch_hyd.id}")
        self.assertEqual(rooms_resp.status_code, 200)
        for rm in rooms_resp.get_json()["rooms"]:
            if rm["category"]["id"] == self.cat_hyd_deluxe.id:
                self.assertIsNone(rm["category"]["description"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
