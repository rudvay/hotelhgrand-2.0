import sys
import unittest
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
from app.models import Booking, Branch, Room, RoomCategory, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestRoomsAPI(unittest.TestCase):
    """Isolated tests for room CRUD, status updates, RBAC, validation, and delete guards."""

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
            address="Banjara Hills",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001001",
            is_active=True,
        )
        self.branch_blr = Branch(
            name="HotelHGrand Bengaluru",
            code="HGR-BLR-01",
            address="Indiranagar",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            phone="+91-80-40002002",
            is_active=True,
        )
        self.branch_inactive = Branch(
            name="HotelHGrand Inactive",
            code="HGR-OFF-01",
            address="Closed Road",
            city="Pune",
            state="Maharashtra",
            country="India",
            phone="+91-20-40009999",
            is_active=False,
        )
        db.session.add_all([self.branch_hyd, self.branch_blr, self.branch_inactive])
        db.session.flush()

        self.cat_hyd = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Deluxe",
            base_hourly_rate=Decimal("700.00"),
            base_full_day_rate=Decimal("4200.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        self.cat_hyd_inactive = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Retired",
            base_hourly_rate=Decimal("500.00"),
            base_full_day_rate=Decimal("3000.00"),
            is_active=False,
        )
        self.cat_blr = RoomCategory(
            branch_id=self.branch_blr.id,
            name="Deluxe",
            base_hourly_rate=Decimal("850.00"),
            base_full_day_rate=Decimal("5100.00"),
            is_active=True,
        )
        db.session.add_all([self.cat_hyd, self.cat_hyd_inactive, self.cat_blr])
        db.session.flush()

        self.owner = self._create_user("owner@hotelhgrand.in", "owner")
        self.hyd_mgr = self._create_user("hyd@hotelhgrand.in", "branch_manager", self.branch_hyd.id)
        self.blr_mgr = self._create_user("blr@hotelhgrand.in", "branch_manager", self.branch_blr.id)
        self.customer = self._create_user("cust@example.com", "customer")
        db.session.commit()

        self.owner_token = self._login("owner@hotelhgrand.in")
        self.hyd_token = self._login("hyd@hotelhgrand.in")
        self.blr_token = self._login("blr@hotelhgrand.in")
        self.cust_token = self._login("cust@example.com")

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _create_user(self, email: str, role: str, branch_id=None) -> User:
        user = User(
            full_name=email.split("@")[0],
            email=email,
            role=role,
            branch_id=branch_id,
            is_active=True,
        )
        user.set_password("StrongPassword!1")
        db.session.add(user)
        db.session.flush()
        return user

    def _login(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": "StrongPassword!1"},
        )
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()["access_token"]

    def _auth(self, token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    def test_unauthenticated_and_customer_denied(self):
        self.assertEqual(self.client.get("/api/rooms").status_code, 401)
        self.assertEqual(
            self.client.get("/api/rooms", headers=self._auth(self.cust_token)).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/rooms",
                headers=self._auth(self.cust_token),
                json={
                    "branch_id": self.branch_hyd.id,
                    "category_id": self.cat_hyd.id,
                    "room_number": "101",
                },
            ).status_code,
            403,
        )

    def test_owner_room_crud_and_status_patch(self):
        r1 = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "101",
                "floor": 1,
                "notes": "Corner view",
            },
        )
        self.assertEqual(r1.status_code, 201)
        hyd_room = r1.get_json()["room"]
        self.assertEqual(hyd_room["status"], "available")
        self.assertEqual(hyd_room["category"]["name"], "Deluxe")

        # Same room_number allowed in a different branch
        r2 = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_blr.id,
                "category_id": self.cat_blr.id,
                "room_number": "101",
                "floor": 1,
            },
        )
        self.assertEqual(r2.status_code, 201)

        list_resp = self.client.get("/api/rooms", headers=self._auth(self.owner_token))
        self.assertEqual(list_resp.status_code, 200)
        self.assertEqual(len(list_resp.get_json()["rooms"]), 2)

        patch_resp = self.client.patch(
            f"/api/rooms/{hyd_room['id']}/status",
            headers=self._auth(self.owner_token),
            json={"status": "maintenance", "notes": "AC service"},
        )
        self.assertEqual(patch_resp.status_code, 200)
        self.assertEqual(patch_resp.get_json()["room"]["status"], "maintenance")
        self.assertEqual(patch_resp.get_json()["room"]["notes"], "AC service")

        put_resp = self.client.put(
            f"/api/rooms/{hyd_room['id']}",
            headers=self._auth(self.owner_token),
            json={"room_number": "101A", "floor": 2, "status": "available", "is_active": False},
        )
        self.assertEqual(put_resp.status_code, 200)
        self.assertEqual(put_resp.get_json()["room"]["room_number"], "101A")
        self.assertFalse(put_resp.get_json()["room"]["is_active"])

        del_resp = self.client.delete(
            f"/api/rooms/{hyd_room['id']}",
            headers=self._auth(self.owner_token),
        )
        self.assertEqual(del_resp.status_code, 200)

    def test_branch_manager_isolation_and_cross_branch_denial(self):
        created = self.client.post(
            "/api/rooms",
            headers=self._auth(self.hyd_token),
            json={
                "category_id": self.cat_hyd.id,
                "room_number": "201",
                "floor": 2,
            },
        )
        self.assertEqual(created.status_code, 201)
        hyd_room_id = created.get_json()["room"]["id"]

        # Manager cannot create in another branch
        cross_create = self.client.post(
            "/api/rooms",
            headers=self._auth(self.hyd_token),
            json={
                "branch_id": self.branch_blr.id,
                "category_id": self.cat_blr.id,
                "room_number": "202",
            },
        )
        self.assertEqual(cross_create.status_code, 403)

        # BLR manager cannot list HYD, view, update, patch status, or delete HYD room
        self.assertEqual(
            self.client.get(
                f"/api/rooms?branch_id={self.branch_hyd.id}",
                headers=self._auth(self.blr_token),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/rooms/{hyd_room_id}",
                headers=self._auth(self.blr_token),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.put(
                f"/api/rooms/{hyd_room_id}",
                headers=self._auth(self.blr_token),
                json={"floor": 5},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{hyd_room_id}/status",
                headers=self._auth(self.blr_token),
                json={"status": "out_of_service"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.delete(
                f"/api/rooms/{hyd_room_id}",
                headers=self._auth(self.blr_token),
            ).status_code,
            403,
        )

        # HYD manager can list & patch status of their own room
        hyd_list = self.client.get("/api/rooms", headers=self._auth(self.hyd_token))
        self.assertEqual(hyd_list.status_code, 200)
        self.assertEqual(len(hyd_list.get_json()["rooms"]), 1)

        hyd_patch = self.client.patch(
            f"/api/rooms/{hyd_room_id}/status",
            headers=self._auth(self.hyd_token),
            json={"status": "maintenance"},
        )
        self.assertEqual(hyd_patch.status_code, 200)

    def test_validation_duplicates_and_booking_delete_protection(self):
        # Cross-branch category rejected
        self.assertEqual(
            self.client.post(
                "/api/rooms",
                headers=self._auth(self.owner_token),
                json={
                    "branch_id": self.branch_hyd.id,
                    "category_id": self.cat_blr.id,
                    "room_number": "301",
                },
            ).status_code,
            400,
        )

        # Inactive branch or inactive category rejected
        self.assertEqual(
            self.client.post(
                "/api/rooms",
                headers=self._auth(self.owner_token),
                json={
                    "branch_id": self.branch_inactive.id,
                    "category_id": self.cat_hyd.id,
                    "room_number": "301",
                },
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.post(
                "/api/rooms",
                headers=self._auth(self.owner_token),
                json={
                    "branch_id": self.branch_hyd.id,
                    "category_id": self.cat_hyd_inactive.id,
                    "room_number": "301",
                },
            ).status_code,
            400,
        )

        # Invalid status rejected
        self.assertEqual(
            self.client.post(
                "/api/rooms",
                headers=self._auth(self.owner_token),
                json={
                    "branch_id": self.branch_hyd.id,
                    "category_id": self.cat_hyd.id,
                    "room_number": "301",
                    "status": "renovating",
                },
            ).status_code,
            400,
        )

        # 'cleaning' status is valid
        cleaning_resp = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "300C",
                "status": "cleaning",
            },
        )
        self.assertEqual(cleaning_resp.status_code, 201)
        self.assertEqual(cleaning_resp.get_json()["room"]["status"], "cleaning")

        created = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "301",
            },
        )
        self.assertEqual(created.status_code, 201)
        room_id = created.get_json()["room"]["id"]

        # Duplicate room_number within branch rejected (409)
        dup = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "301",
            },
        )
        self.assertEqual(dup.status_code, 409)

        # Invalid status on PATCH rejected
        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{room_id}/status",
                headers=self._auth(self.owner_token),
                json={"status": "invalid_status"},
            ).status_code,
            400,
        )

        # Room referenced by a booking cannot be deleted
        now = datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc)
        booking = Booking(
            booking_reference="HGR-BK-301",
            branch_id=self.branch_hyd.id,
            room_id=room_id,
            user_id=self.customer.id,
            booking_type="hourly",
            status="confirmed",
            check_in_at=now,
            check_out_at=now + timedelta(hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("700.00"),
            total_amount=Decimal("1400.00"),
        )
        db.session.add(booking)
        db.session.commit()

        blocked_delete = self.client.delete(
            f"/api/rooms/{room_id}",
            headers=self._auth(self.owner_token),
        )
        self.assertEqual(blocked_delete.status_code, 409)
        self.assertIsNotNone(db.session.get(Room, room_id))

    def test_booking_consistency_int_overflow_null_case_dup_and_inactive_branch_get(self):
        # Cannot create room with status='occupied'
        occ_create = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "401",
                "status": "occupied",
            },
        )
        self.assertEqual(occ_create.status_code, 409)

        # Explicit is_active: null rejected on POST; integer overflow rejected on floor
        null_post = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "401",
                "is_active": None,
            },
        )
        self.assertEqual(null_post.status_code, 400)

        overflow_floor = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "401",
                "floor": 999999999999,
            },
        )
        self.assertEqual(overflow_floor.status_code, 400)

        created = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "401A",
                "floor": 4,
            },
        )
        self.assertEqual(created.status_code, 201)
        room_id = created.get_json()["room"]["id"]

        # Case-insensitive duplicate room_number rejected (409)
        case_dup = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "401a",
            },
        )
        self.assertEqual(case_dup.status_code, 409)

        # Cannot set occupied without a checked-in booking (409)
        no_checkin_occ = self.client.patch(
            f"/api/rooms/{room_id}/status",
            headers=self._auth(self.owner_token),
            json={"status": "occupied"},
        )
        self.assertEqual(no_checkin_occ.status_code, 409)

        # Upcoming confirmed booking blocks out_of_service and deactivation (409)
        future_start = datetime.now(timezone.utc) + timedelta(hours=4)
        confirmed_booking = Booking(
            booking_reference="HGR-CONF-401",
            branch_id=self.branch_hyd.id,
            room_id=room_id,
            user_id=self.customer.id,
            booking_type="hourly",
            status="confirmed",
            check_in_at=future_start,
            check_out_at=future_start + timedelta(hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("700.00"),
            total_amount=Decimal("1400.00"),
        )
        db.session.add(confirmed_booking)
        db.session.commit()

        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{room_id}/status",
                headers=self._auth(self.owner_token),
                json={"status": "out_of_service"},
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.put(
                f"/api/rooms/{room_id}",
                headers=self._auth(self.owner_token),
                json={"is_active": False},
            ).status_code,
            409,
        )

        # Checked-in booking allows occupied, blocks changing away from occupied & deactivation
        confirmed_booking.status = "checked_in"
        db.session.commit()

        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{room_id}/status",
                headers=self._auth(self.owner_token),
                json={"status": "occupied"},
            ).status_code,
            200,
        )
        for unsafe_status in ("available", "maintenance", "out_of_service"):
            self.assertEqual(
                self.client.patch(
                    f"/api/rooms/{room_id}/status",
                    headers=self._auth(self.owner_token),
                    json={"status": unsafe_status},
                ).status_code,
                409,
            )
        self.assertEqual(
            self.client.put(
                f"/api/rooms/{room_id}",
                headers=self._auth(self.owner_token),
                json={"is_active": False},
            ).status_code,
            409,
        )

        # Once checked_out, room can transition back to available and be deactivated
        confirmed_booking.status = "checked_out"
        db.session.commit()
        self.assertEqual(
            self.client.put(
                f"/api/rooms/{room_id}",
                headers=self._auth(self.owner_token),
                json={"status": "available", "is_active": False},
            ).status_code,
            200,
        )

        # Owner can filter historical rooms in an inactive branch via GET
        hist_cat = RoomCategory(
            branch_id=self.branch_inactive.id,
            name="OldCat",
            base_hourly_rate=Decimal("300.00"),
            base_full_day_rate=Decimal("1800.00"),
        )
        db.session.add(hist_cat)
        db.session.flush()
        hist_room = Room(
            branch_id=self.branch_inactive.id,
            category_id=hist_cat.id,
            room_number="001",
        )
        db.session.add(hist_room)
        db.session.commit()

        owner_hist = self.client.get(
            f"/api/rooms?branch_id={self.branch_inactive.id}",
            headers=self._auth(self.owner_token),
        )
        self.assertEqual(owner_hist.status_code, 200)
        self.assertEqual(len(owner_hist.get_json()["rooms"]), 1)
        self.assertEqual(owner_hist.get_json()["rooms"][0]["room_number"], "001")

        self.assertEqual(
            self.client.get(
                f"/api/rooms?branch_id={self.branch_inactive.id}",
                headers=self._auth(self.hyd_token),
            ).status_code,
            403,
        )

    def test_ac_amenities_overrides_inheritance_and_validation(self):
        # 1. Room created without overrides inherits category defaults & defaults to AC / [] amenities
        base_resp = self.client.post(
            "/api/rooms",
            headers=self._auth(self.hyd_token),
            json={
                "category_id": self.cat_hyd.id,
                "room_number": "501",
                "floor": 5,
            },
        )
        self.assertEqual(base_resp.status_code, 201)
        base_room = base_resp.get_json()["room"]
        self.assertTrue(base_room["is_ac"])
        self.assertEqual(base_room["amenities"], [])
        self.assertIsNone(base_room["hourly_rate"])
        self.assertIsNone(base_room["full_day_rate"])
        self.assertIsNone(base_room["min_booking_hours"])
        self.assertIsNone(base_room["max_occupancy"])
        self.assertEqual(base_room["effective_hourly_rate"], 700.0)
        self.assertEqual(base_room["effective_full_day_rate"], 4200.0)
        self.assertEqual(base_room["effective_min_booking_hours"], 1)
        self.assertEqual(base_room["effective_max_occupancy"], 2)
        self.assertEqual(base_room["branch"]["code"], "HGR-HYD-01")

        # 2. Non-AC room with amenities (trimmed + case-insensitive dedup) and explicit overrides
        custom_resp = self.client.post(
            "/api/rooms",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "category_id": self.cat_hyd.id,
                "room_number": "502",
                "floor": 5,
                "is_ac": False,
                "amenities": ["  Wi-Fi ", "TV", "wi-fi", "Work Desk  "],
                "hourly_rate": "550.50",
                "full_day_rate": "3300.00",
                "min_booking_hours": 3,
                "max_occupancy": 4,
            },
        )
        self.assertEqual(custom_resp.status_code, 201)
        custom_room = custom_resp.get_json()["room"]
        self.assertFalse(custom_room["is_ac"])
        self.assertEqual(custom_room["amenities"], ["Wi-Fi", "TV", "Work Desk"])
        self.assertEqual(custom_room["hourly_rate"], 550.5)
        self.assertEqual(custom_room["full_day_rate"], 3300.0)
        self.assertEqual(custom_room["min_booking_hours"], 3)
        self.assertEqual(custom_room["max_occupancy"], 4)
        self.assertEqual(custom_room["effective_hourly_rate"], 550.5)
        self.assertEqual(custom_room["effective_full_day_rate"], 3300.0)
        self.assertEqual(custom_room["effective_min_booking_hours"], 3)
        self.assertEqual(custom_room["effective_max_occupancy"], 4)

        # 3. Updating category defaults propagates to inheriting room (501), not overridden room (502)
        cat_upd = self.client.put(
            f"/api/room-categories/{self.cat_hyd.id}",
            headers=self._auth(self.hyd_token),
            json={
                "base_hourly_rate": 800,
                "base_full_day_rate": 4800,
                "min_booking_hours": 2,
                "max_occupancy": 3,
            },
        )
        self.assertEqual(cat_upd.status_code, 200)

        r501 = self.client.get(
            f"/api/rooms/{base_room['id']}",
            headers=self._auth(self.hyd_token),
        ).get_json()["room"]
        self.assertEqual(r501["effective_hourly_rate"], 800.0)
        self.assertEqual(r501["effective_full_day_rate"], 4800.0)
        self.assertEqual(r501["effective_min_booking_hours"], 2)
        self.assertEqual(r501["effective_max_occupancy"], 3)

        r502 = self.client.get(
            f"/api/rooms/{custom_room['id']}",
            headers=self._auth(self.hyd_token),
        ).get_json()["room"]
        self.assertEqual(r502["effective_hourly_rate"], 550.5)
        self.assertEqual(r502["effective_full_day_rate"], 3300.0)
        self.assertEqual(r502["effective_min_booking_hours"], 3)
        self.assertEqual(r502["effective_max_occupancy"], 4)

        # 4. Clearing overrides on 502 via null restores category inheritance; partial updates work
        clear_resp = self.client.put(
            f"/api/rooms/{custom_room['id']}",
            headers=self._auth(self.hyd_token),
            json={
                "is_ac": True,
                "amenities": ["Wi-Fi", "Balcony"],
                "hourly_rate": None,
                "full_day_rate": None,
                "min_booking_hours": None,
                "max_occupancy": None,
            },
        )
        self.assertEqual(clear_resp.status_code, 200)
        cleared = clear_resp.get_json()["room"]
        self.assertTrue(cleared["is_ac"])
        self.assertEqual(cleared["amenities"], ["Wi-Fi", "Balcony"])
        self.assertIsNone(cleared["hourly_rate"])
        self.assertEqual(cleared["effective_hourly_rate"], 800.0)
        self.assertEqual(cleared["effective_full_day_rate"], 4800.0)
        self.assertEqual(cleared["effective_min_booking_hours"], 2)
        self.assertEqual(cleared["effective_max_occupancy"], 3)

        # 5. is_ac filtering on GET /api/rooms
        self.client.put(
            f"/api/rooms/{custom_room['id']}",
            headers=self._auth(self.hyd_token),
            json={"is_ac": False},
        )
        ac_only = self.client.get("/api/rooms?is_ac=true", headers=self._auth(self.hyd_token))
        non_ac_only = self.client.get("/api/rooms?is_ac=false", headers=self._auth(self.hyd_token))
        self.assertEqual([r["room_number"] for r in ac_only.get_json()["rooms"]], ["501"])
        self.assertEqual([r["room_number"] for r in non_ac_only.get_json()["rooms"]], ["502"])
        self.assertEqual(
            self.client.get("/api/rooms?is_ac=invalid", headers=self._auth(self.hyd_token)).status_code,
            400,
        )

        # 6. Branch manager cannot mutate another branch's room inventory fields
        self.assertEqual(
            self.client.put(
                f"/api/rooms/{custom_room['id']}",
                headers=self._auth(self.blr_token),
                json={"is_ac": True, "hourly_rate": 100},
            ).status_code,
            403,
        )

        # 7. Invalid amenities, rates, occupancy, min_booking_hours, and is_ac=null rejected (400)
        invalid_payloads = [
            {"is_ac": None},
            {"amenities": [""]},
            {"amenities": ["Wi-Fi", "   "]},
            {"amenities": "Wi-Fi"},
            {"amenities": ["X" * 51]},
            {"hourly_rate": -10},
            {"hourly_rate": "100.123"},
            {"full_day_rate": -1},
            {"min_booking_hours": 0},
            {"max_occupancy": 0},
            {"max_occupancy": 2147483648},
        ]
        for bad_payload in invalid_payloads:
            self.assertEqual(
                self.client.put(
                    f"/api/rooms/{custom_room['id']}",
                    headers=self._auth(self.hyd_token),
                    json=bad_payload,
                ).status_code,
                400,
                f"Expected 400 for {bad_payload}",
            )

    def test_room_status_patch_cleaning_notes_auth_and_conflict_edge_cases(self):
        created = self.client.post(
            "/api/rooms",
            headers=self._auth(self.hyd_token),
            json={
                "category_id": self.cat_hyd.id,
                "room_number": "601",
                "floor": 6,
                "status": "cleaning",
                "notes": "Post-checkout turnover",
            },
        )
        self.assertEqual(created.status_code, 201)
        room_id = created.get_json()["room"]["id"]

        # Unauthenticated PATCH returns 401
        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{room_id}/status",
                json={"status": "available"},
            ).status_code,
            401,
        )

        # Invalid non-string notes return 400
        for bad_notes in (123, ["note"], {"text": "note"}):
            self.assertEqual(
                self.client.patch(
                    f"/api/rooms/{room_id}/status",
                    headers=self._auth(self.hyd_token),
                    json={"status": "available", "notes": bad_notes},
                ).status_code,
                400,
            )

        # Create an upcoming confirmed booking on the room while it is still cleaning
        future_start = datetime.now(timezone.utc) + timedelta(hours=3)
        confirmed_booking = Booking(
            booking_reference="HGR-CONF-601",
            branch_id=self.branch_hyd.id,
            room_id=room_id,
            user_id=self.customer.id,
            booking_type="hourly",
            status="confirmed",
            check_in_at=future_start,
            check_out_at=future_start + timedelta(hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("700.00"),
            total_amount=Decimal("1400.00"),
        )
        db.session.add(confirmed_booking)
        db.session.commit()

        # cleaning -> maintenance is blocked by upcoming confirmed booking (409)
        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{room_id}/status",
                headers=self._auth(self.hyd_token),
                json={"status": "maintenance"},
            ).status_code,
            409,
        )

        # cleaning -> available succeeds even with upcoming confirmed booking; omitted notes preserved
        clean_done = self.client.patch(
            f"/api/rooms/{room_id}/status",
            headers=self._auth(self.hyd_token),
            json={"status": "available"},
        )
        self.assertEqual(clean_done.status_code, 200)
        clean_room = clean_done.get_json()["room"]
        self.assertEqual(clean_room["status"], "available")
        self.assertEqual(clean_room["notes"], "Post-checkout turnover")

        # available -> cleaning conflicts with upcoming confirmed booking (409)
        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{room_id}/status",
                headers=self._auth(self.hyd_token),
                json={"status": "cleaning"},
            ).status_code,
            409,
        )

        # Checked-in booking blocks changing occupied -> cleaning (409)
        confirmed_booking.status = "checked_in"
        db.session.get(Room, room_id).status = "occupied"
        db.session.commit()

        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{room_id}/status",
                headers=self._auth(self.hyd_token),
                json={"status": "cleaning"},
            ).status_code,
            409,
        )

        # Once checked_out, explicit notes update (trimmed) and explicit null clear notes
        confirmed_booking.status = "checked_out"
        db.session.commit()

        upd_notes = self.client.patch(
            f"/api/rooms/{room_id}/status",
            headers=self._auth(self.hyd_token),
            json={"status": "cleaning", "notes": "  Deep clean linen  "},
        )
        self.assertEqual(upd_notes.status_code, 200)
        self.assertEqual(upd_notes.get_json()["room"]["notes"], "Deep clean linen")

        clr_notes = self.client.patch(
            f"/api/rooms/{room_id}/status",
            headers=self._auth(self.hyd_token),
            json={"status": "available", "notes": None},
        )
        self.assertEqual(clr_notes.status_code, 200)
        self.assertEqual(clr_notes.get_json()["room"]["status"], "available")
        self.assertIsNone(clr_notes.get_json()["room"]["notes"])

    def test_unpriced_category_and_room_serialize_safely_in_rooms_and_availability(self):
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
            is_ac=False,
        )
        db.session.add(unpriced_room)
        db.session.commit()

        # Staff GET /api/rooms & GET /api/rooms/<id> return JSON null safely
        get_resp = self.client.get(
            f"/api/rooms/{unpriced_room.id}",
            headers=self._auth(self.hyd_token),
        )
        self.assertEqual(get_resp.status_code, 200)
        room_json = get_resp.get_json()["room"]
        self.assertIsNone(room_json["hourly_rate"])
        self.assertIsNone(room_json["full_day_rate"])
        self.assertIsNone(room_json["effective_hourly_rate"])
        self.assertIsNone(room_json["effective_full_day_rate"])
        self.assertIsNone(room_json["category"]["base_hourly_rate"])
        self.assertIsNone(room_json["category"]["base_full_day_rate"])

        list_resp = self.client.get(
            f"/api/rooms?category_id={unpriced_cat.id}",
            headers=self._auth(self.hyd_token),
        )
        self.assertEqual(list_resp.status_code, 200)
        self.assertEqual(len(list_resp.get_json()["rooms"]), 1)

        # Staff availability succeeds without estimate fields rather than crashing
        t_in = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)
        avail_resp = self.client.get(
            f"/api/rooms/availability?branch_id={self.branch_hyd.id}&booking_type=hourly"
            f"&room_id={unpriced_room.id}&check_in_at={t_in.isoformat().replace('+', '%2B')}"
            f"&check_out_at={(t_in + timedelta(hours=2)).isoformat().replace('+', '%2B')}",
            headers=self._auth(self.hyd_token),
        )
        self.assertEqual(avail_resp.status_code, 200)
        avail_rooms = avail_resp.get_json()["available_rooms"]
        self.assertEqual(len(avail_rooms), 1)
        self.assertIsNone(avail_rooms[0]["effective_hourly_rate"])
        self.assertIsNone(avail_rooms[0]["category"]["base_hourly_rate"])
        self.assertNotIn("estimated_total", avail_rooms[0])
        self.assertNotIn("unit_rate", avail_rooms[0])

    def test_room_mutations_and_delete_reset_snapshot_and_avoid_booking_range_for_update(self):
        from app.services import availability as avail_svc

        cat = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Snapshot Cat",
            base_hourly_rate=Decimal("500.00"),
            base_full_day_rate=Decimal("3000.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add(cat)
        db.session.flush()
        room = Room(
            branch_id=self.branch_hyd.id,
            category_id=cat.id,
            room_number="199",
            floor=1,
            status="available",
            is_active=True,
        )
        db.session.add(room)
        db.session.commit()
        room_id = room.id

        in_tx_at_lock = []
        orig_lock_room = avail_svc.lock_room_for_update

        def _spy_lock_room(rid):
            in_tx_at_lock.append(db.session().in_transaction())
            return orig_lock_room(rid)

        with patch("app.routes.rooms.lock_room_for_update", side_effect=_spy_lock_room):
            upd_resp = self.client.put(
                f"/api/rooms/{room_id}",
                headers=self._auth(self.hyd_token),
                json={"notes": "Clean check"},
            )
            self.assertEqual(upd_resp.status_code, 200)

            patch_resp = self.client.patch(
                f"/api/rooms/{room_id}/status",
                headers=self._auth(self.hyd_token),
                json={"status": "maintenance"},
            )
            self.assertEqual(patch_resp.status_code, 200)

            del_resp = self.client.delete(
                f"/api/rooms/{room_id}",
                headers=self._auth(self.hyd_token),
            )
            self.assertEqual(del_resp.status_code, 200)

        self.assertEqual(in_tx_at_lock, [False, False, False])


if __name__ == "__main__":
    unittest.main(verbosity=2)
