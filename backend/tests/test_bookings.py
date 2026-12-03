import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import event
from sqlalchemy.dialects import mysql
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Branch, Room, RoomCategory, User
from app.services import availability as avail_svc


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestBookingsAPI(unittest.TestCase):
    """Isolated tests for Day 5 booking management APIs."""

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
        db.session.add_all([self.branch_hyd, self.branch_blr])
        db.session.flush()

        self.cat_hyd = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Deluxe",
            base_hourly_rate=Decimal("750.00"),
            base_full_day_rate=Decimal("4500.00"),
            max_occupancy=3,
            min_booking_hours=2,
            is_active=True,
        )
        self.cat_blr = RoomCategory(
            branch_id=self.branch_blr.id,
            name="Suite",
            base_hourly_rate=Decimal("1200.00"),
            base_full_day_rate=Decimal("7000.00"),
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add_all([self.cat_hyd, self.cat_blr])
        db.session.flush()

        self.room_hyd_1 = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd.id,
            room_number="101",
            floor=1,
            status="available",
            is_active=True,
        )
        self.room_hyd_maint = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd.id,
            room_number="102",
            floor=1,
            status="maintenance",
            is_active=True,
        )
        self.room_blr_1 = Room(
            branch_id=self.branch_blr.id,
            category_id=self.cat_blr.id,
            room_number="201",
            floor=2,
            status="available",
            is_active=True,
        )
        db.session.add_all([self.room_hyd_1, self.room_hyd_maint, self.room_blr_1])
        db.session.flush()

        self.owner = self._create_user("owner@hotelhgrand.in", "owner")
        self.hyd_mgr = self._create_user("hyd@hotelhgrand.in", "branch_manager", self.branch_hyd.id)
        self.blr_mgr = self._create_user("blr@hotelhgrand.in", "branch_manager", self.branch_blr.id)
        self.cust_1 = self._create_user("cust1@example.com", "customer", phone="+91-9000000001")
        self.cust_2 = self._create_user("cust2@example.com", "customer", phone="+91-9000000002")
        db.session.commit()

        self.owner_tok = self._login("owner@hotelhgrand.in")
        self.hyd_tok = self._login("hyd@hotelhgrand.in")
        self.blr_tok = self._login("blr@hotelhgrand.in")
        self.cust1_tok = self._login("cust1@example.com")
        self.cust2_tok = self._login("cust2@example.com")

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _create_user(self, email: str, role: str, branch_id=None, phone=None) -> User:
        user = User(
            full_name=email.split("@")[0],
            email=email,
            phone=phone,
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

    def _future_slot(self, hours_from_now: int, duration_hours: int) -> tuple[str, str]:
        start = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(
            hours=hours_from_now
        )
        end = start + timedelta(hours=duration_hours)
        return start.isoformat(), end.isoformat()

    def test_auth_role_restrictions_and_customer_ownership(self):
        ci, co = self._future_slot(24, 3)

        # Unauthenticated denied
        self.assertEqual(self.client.get("/api/bookings").status_code, 401)
        self.assertEqual(self.client.post("/api/bookings", json={}).status_code, 401)

        # Customer cannot create booking for another user_id
        forged_uid = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "user_id": self.cust_2.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co,
                "guest_count": 2,
            },
        )
        self.assertEqual(forged_uid.status_code, 403)

        # Customer creates own booking
        created = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co,
                "guest_count": 2,
            },
        )
        self.assertEqual(created.status_code, 201)
        booking_id = created.get_json()["booking"]["id"]
        self.assertEqual(created.get_json()["booking"]["status"], "pending")

        # Customer 2 cannot view, update, cancel, or filter Customer 1's bookings
        self.assertEqual(
            self.client.get(f"/api/bookings/{booking_id}", headers=self._auth(self.cust2_tok)).status_code,
            403,
        )
        self.assertEqual(
            self.client.put(
                f"/api/bookings/{booking_id}",
                headers=self._auth(self.cust2_tok),
                json={"guest_count": 1},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/cancel",
                headers=self._auth(self.cust2_tok),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/bookings?user_id={self.cust_1.id}",
                headers=self._auth(self.cust2_tok),
            ).status_code,
            403,
        )

        # Customer 1 cannot confirm, check-in, check-out, or mark no-show
        for action in ("confirm", "check-in", "check-out", "no-show"):
            self.assertEqual(
                self.client.patch(
                    f"/api/bookings/{booking_id}/{action}",
                    headers=self._auth(self.cust1_tok),
                ).status_code,
                403,
            )

    def test_branch_manager_isolation_and_owner_multi_branch_access(self):
        ci, co = self._future_slot(24, 2)

        # HYD manager creates booking for cust_1 in HYD
        hyd_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "user_id": self.cust_1.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co,
            },
        )
        self.assertEqual(hyd_create.status_code, 201)
        hyd_booking_id = hyd_create.get_json()["booking"]["id"]

        # HYD manager cannot create in BLR
        cross_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "room_id": self.room_blr_1.id,
                "user_id": self.cust_1.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co,
            },
        )
        self.assertEqual(cross_create.status_code, 403)

        # BLR manager cannot list HYD, view, update, confirm, check-in, check-out, cancel, or no-show HYD booking
        self.assertEqual(
            self.client.get(
                f"/api/bookings?branch_id={self.branch_hyd.id}",
                headers=self._auth(self.blr_tok),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/bookings/{hyd_booking_id}",
                headers=self._auth(self.blr_tok),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.put(
                f"/api/bookings/{hyd_booking_id}",
                headers=self._auth(self.blr_tok),
                json={"special_requests": "Late"},
            ).status_code,
            403,
        )
        for action in ("confirm", "check-in", "check-out", "cancel", "no-show"):
            self.assertEqual(
                self.client.patch(
                    f"/api/bookings/{hyd_booking_id}/{action}",
                    headers=self._auth(self.blr_tok),
                ).status_code,
                403,
            )

        # Owner can create in BLR and list across both branches
        blr_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.owner_tok),
            json={
                "room_id": self.room_blr_1.id,
                "user_id": self.cust_2.id,
                "booking_type": "full_day",
                "check_in_at": ci,
                "check_out_at": (datetime.fromisoformat(ci) + timedelta(days=2)).isoformat(),
                "guest_count": 2,
            },
        )
        self.assertEqual(blr_create.status_code, 201)

        owner_all = self.client.get("/api/bookings", headers=self._auth(self.owner_tok))
        self.assertEqual(owner_all.status_code, 200)
        self.assertEqual(len(owner_all.get_json()["bookings"]), 2)

        owner_blr = self.client.get(
            f"/api/bookings?branch_id={self.branch_blr.id}",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(len(owner_blr.get_json()["bookings"]), 1)

    def test_hourly_full_day_calculations_timestamps_occupancy_and_durations(self):
        # Timezone offset (+05:30) normalized to UTC and whole-hour calculation
        ist = timezone(timedelta(hours=5, minutes=30))
        base_ist = datetime(2026, 12, 10, 10, 0, tzinfo=ist)
        hourly_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": base_ist.isoformat(),
                "check_out_at": (base_ist + timedelta(hours=3)).isoformat(),
                "guest_count": 3,
                # Price manipulation attempt must be ignored
                "unit_rate": 1.0,
                "total_amount": 1.0,
            },
        )
        self.assertEqual(hourly_resp.status_code, 201)
        hourly_data = hourly_resp.get_json()["booking"]
        self.assertEqual(hourly_data["duration_units"], 3)
        self.assertEqual(hourly_data["unit_rate"], 750.0)
        self.assertEqual(hourly_data["total_amount"], 2250.0)
        self.assertTrue(hourly_data["check_in_at"].endswith("+00:00"))

        # Full-day calculation (2 days in BLR Suite: 2 * 7000 = 14000)
        ci_day = datetime(2026, 12, 12, 12, 0, tzinfo=timezone.utc)
        full_day_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_blr_1.id,
                "booking_type": "full_day",
                "check_in_at": ci_day.isoformat(),
                "check_out_at": (ci_day + timedelta(days=2)).isoformat(),
                "guest_count": 4,
            },
        )
        self.assertEqual(full_day_resp.status_code, 201)
        fd_data = full_day_resp.get_json()["booking"]
        self.assertEqual(fd_data["duration_units"], 2)
        self.assertEqual(fd_data["unit_rate"], 7000.0)
        self.assertEqual(fd_data["total_amount"], 14000.0)

        # Naive timestamps rejected (400)
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "check_in_at": "2026-12-15T10:00:00",
                    "check_out_at": "2026-12-15T12:00:00",
                },
            ).status_code,
            400,
        )

        # check_out_at <= check_in_at rejected (400)
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "check_in_at": base_ist.isoformat(),
                    "check_out_at": base_ist.isoformat(),
                },
            ).status_code,
            400,
        )

        # Below min_booking_hours (cat_hyd.min_booking_hours == 2) rejected (400)
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "check_in_at": base_ist.isoformat(),
                    "check_out_at": (base_ist + timedelta(hours=1)).isoformat(),
                },
            ).status_code,
            400,
        )

        # Sub-hour increment (90 min) rejected (400)
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "check_in_at": base_ist.isoformat(),
                    "check_out_at": (base_ist + timedelta(minutes=90)).isoformat(),
                },
            ).status_code,
            400,
        )

        # Non-24h full-day increment (36h) rejected (400)
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "full_day",
                    "check_in_at": ci_day.isoformat(),
                    "check_out_at": (ci_day + timedelta(hours=36)).isoformat(),
                },
            ).status_code,
            400,
        )

        # Guest count exceeding max_occupancy (3) or < 1 rejected (400)
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "check_in_at": base_ist.isoformat(),
                    "check_out_at": (base_ist + timedelta(hours=2)).isoformat(),
                    "guest_count": 4,
                },
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "check_in_at": base_ist.isoformat(),
                    "check_out_at": (base_ist + timedelta(hours=2)).isoformat(),
                    "guest_count": 0,
                },
            ).status_code,
            400,
        )

        # Room in maintenance rejected (409)
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_maint.id,
                    "booking_type": "hourly",
                    "check_in_at": base_ist.isoformat(),
                    "check_out_at": (base_ist + timedelta(hours=2)).isoformat(),
                },
            ).status_code,
            409,
        )

    def test_overlap_rules_and_competing_confirmations(self):
        ci, co = self._future_slot(48, 3)

        # Two overlapping pending bookings are both allowed
        p1 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co,
            },
        )
        p2 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": (datetime.fromisoformat(ci) + timedelta(hours=1)).isoformat(),
                "check_out_at": (datetime.fromisoformat(co) + timedelta(hours=1)).isoformat(),
            },
        )
        self.assertEqual(p1.status_code, 201)
        self.assertEqual(p2.status_code, 201)
        id_1 = p1.get_json()["booking"]["id"]
        id_2 = p2.get_json()["booking"]["id"]

        # First confirmation succeeds
        c1 = self.client.patch(
            f"/api/bookings/{id_1}/confirm",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(c1.status_code, 200)
        self.assertEqual(c1.get_json()["booking"]["status"], "confirmed")

        # Competing confirmation for overlapping slot fails with 409 booking_conflict
        c2 = self.client.patch(
            f"/api/bookings/{id_2}/confirm",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(c2.status_code, 409)
        self.assertEqual(c2.get_json()["error"], "booking_conflict")

        # New booking overlapping confirmed slot fails with 409
        overlap_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co,
            },
        )
        self.assertEqual(overlap_create.status_code, 409)
        self.assertEqual(overlap_create.get_json()["error"], "booking_conflict")

        # Adjacent back-to-back slot [co, co + 2h) succeeds
        adj = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": co,
                "check_out_at": (datetime.fromisoformat(co) + timedelta(hours=2)).isoformat(),
            },
        )
        self.assertEqual(adj.status_code, 201)

    def test_price_snapshot_preservation_update_recalculation_and_lifecycle_sync(self):
        ci_now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
        co_now = ci_now + timedelta(hours=2)

        create_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_now.isoformat(),
                "check_out_at": co_now.isoformat(),
                "guest_count": 2,
                "special_requests": "Early tea",
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        booking_id = create_resp.get_json()["booking"]["id"]
        self.assertEqual(create_resp.get_json()["booking"]["total_amount"], 1500.0)

        # Raise category rate; updating special_requests preserves original snapshot
        self.cat_hyd.base_hourly_rate = Decimal("1000.00")
        self.cat_hyd.base_full_day_rate = Decimal("6000.00")
        db.session.commit()

        keep_price = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.cust1_tok),
            json={"special_requests": "Quiet floor"},
        )
        self.assertEqual(keep_price.status_code, 200)
        self.assertEqual(keep_price.get_json()["booking"]["unit_rate"], 750.0)
        self.assertEqual(keep_price.get_json()["booking"]["total_amount"], 1500.0)

        # Changing duration recalculates snapshot using current category rate (3 * 1000 = 3000)
        recalc = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.cust1_tok),
            json={"check_out_at": (ci_now + timedelta(hours=3)).isoformat()},
        )
        self.assertEqual(recalc.status_code, 200)
        self.assertEqual(recalc.get_json()["booking"]["duration_units"], 3)
        self.assertEqual(recalc.get_json()["booking"]["unit_rate"], 1000.0)
        self.assertEqual(recalc.get_json()["booking"]["total_amount"], 3000.0)

        # Cannot check-in directly from pending (409)
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/check-in",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )

        # Confirm -> Check-in (Room.status -> occupied)
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/confirm",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        ci_resp = self.client.patch(
            f"/api/bookings/{booking_id}/check-in",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(ci_resp.status_code, 200)
        self.assertEqual(ci_resp.get_json()["booking"]["status"], "checked_in")
        self.assertIsNotNone(ci_resp.get_json()["booking"]["actual_check_in_at"])
        db.session.expire_all()
        self.assertEqual(db.session.get(Room, self.room_hyd_1.id).status, "occupied")

        # While room is occupied, a future non-overlapping booking can still be created
        fut_ci, fut_co = self._future_slot(72, 2)
        future_while_occupied = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": fut_ci,
                "check_out_at": fut_co,
            },
        )
        self.assertEqual(future_while_occupied.status_code, 201)

        # Checked-in booking cannot be edited, cancelled, or marked no_show
        self.assertEqual(
            self.client.put(
                f"/api/bookings/{booking_id}",
                headers=self._auth(self.hyd_tok),
                json={"guest_count": 1},
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/cancel",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/no-show",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )

        # Check-out (Room.status -> cleaning)
        co_resp = self.client.patch(
            f"/api/bookings/{booking_id}/check-out",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(co_resp.status_code, 200)
        self.assertEqual(co_resp.get_json()["booking"]["status"], "checked_out")
        self.assertIsNotNone(co_resp.get_json()["booking"]["actual_check_out_at"])
        db.session.expire_all()
        self.assertEqual(db.session.get(Room, self.room_hyd_1.id).status, "cleaning")

        # Mark room available again after housekeeping
        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{self.room_hyd_1.id}/status",
                headers=self._auth(self.hyd_tok),
                json={"status": "available"},
            ).status_code,
            200,
        )

        # Terminal state (checked_out) rejects all further transitions
        for action in ("confirm", "check-in", "check-out", "cancel", "no-show"):
            self.assertEqual(
                self.client.patch(
                    f"/api/bookings/{booking_id}/{action}",
                    headers=self._auth(self.hyd_tok),
                ).status_code,
                409,
            )

    def test_cancel_no_show_history_and_filtering(self):
        ci_1, co_1 = self._future_slot(10, 2)
        ci_2, co_2 = self._future_slot(20, 2)
        ci_3, co_3 = self._future_slot(30, 2)

        b1 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_1,
                "check_out_at": co_1,
            },
        ).get_json()["booking"]["id"]

        b2 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_2,
                "check_out_at": co_2,
            },
        ).get_json()["booking"]["id"]

        b3 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_blr_1.id,
                "booking_type": "full_day",
                "check_in_at": ci_3,
                "check_out_at": (datetime.fromisoformat(ci_3) + timedelta(days=1)).isoformat(),
            },
        ).get_json()["booking"]["id"]

        # Cannot mark pending booking as no_show (409)
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/no-show",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )

        # Cancel pending b1 with reason
        cancel_resp = self.client.patch(
            f"/api/bookings/{b1}/cancel",
            headers=self._auth(self.cust1_tok),
            json={"cancellation_reason": "Travel plans changed"},
        )
        self.assertEqual(cancel_resp.status_code, 200)
        self.assertEqual(cancel_resp.get_json()["booking"]["status"], "cancelled")
        self.assertEqual(
            cancel_resp.get_json()["booking"]["cancellation_reason"],
            "Travel plans changed",
        )

        # Confirm b2 then mark no_show
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b2}/confirm",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        ns_resp = self.client.patch(
            f"/api/bookings/{b2}/no-show",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(ns_resp.status_code, 200)
        self.assertEqual(ns_resp.get_json()["booking"]["status"], "no_show")

        # Confirm b3 (stays active, not in history)
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b3}/confirm",
                headers=self._auth(self.blr_tok),
            ).status_code,
            200,
        )

        # History for cust1 returns cancelled b1 and no_show b2
        cust1_hist = self.client.get("/api/bookings/history", headers=self._auth(self.cust1_tok))
        self.assertEqual(cust1_hist.status_code, 200)
        self.assertEqual({b["id"] for b in cust1_hist.get_json()["bookings"]}, {b1, b2})

        # History filtered by status=cancelled
        cancelled_hist = self.client.get(
            "/api/bookings/history?status=cancelled",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual([b["id"] for b in cancelled_hist.get_json()["bookings"]], [b1])

        # List filtered by booking_type=full_day
        fd_list = self.client.get(
            "/api/bookings?booking_type=full_day",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual([b["id"] for b in fd_list.get_json()["bookings"]], [b3])

    def test_total_amount_numeric_10_2_boundaries(self):
        self.cat_hyd.base_full_day_rate = Decimal("99999999.99")
        db.session.commit()

        ci_1 = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
        ok_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "full_day",
                "check_in_at": ci_1.isoformat(),
                "check_out_at": (ci_1 + timedelta(days=1)).isoformat(),
            },
        )
        self.assertEqual(ok_resp.status_code, 201)
        booking_id = ok_resp.get_json()["booking"]["id"]
        self.assertEqual(ok_resp.get_json()["booking"]["total_amount"], 99999999.99)

        # Exceeding Numeric(10, 2) max (2 * 99999999.99) returns HTTP 400 on POST and PUT
        over_post = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "full_day",
                "check_in_at": (ci_1 + timedelta(days=5)).isoformat(),
                "check_out_at": (ci_1 + timedelta(days=7)).isoformat(),
            },
        )
        self.assertEqual(over_post.status_code, 400)
        self.assertEqual(over_post.get_json()["error"], "validation_error")

        over_put = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.cust1_tok),
            json={"check_out_at": (ci_1 + timedelta(days=2)).isoformat()},
        )
        self.assertEqual(over_put.status_code, 400)
        self.assertEqual(over_put.get_json()["error"], "validation_error")

    def test_lifecycle_transition_races_self_exclusion_and_mysql_for_update_sql(self):
        """Verify sequential transition races, update self-exclusion, and MySQL FOR UPDATE SQL.

        Note: In-memory SQLite ignores FOR UPDATE and does not exercise InnoDB
        multi-connection row-lock contention; actual REPEATABLE READ locking must
        still be verified against MySQL 8.
        """
        from app.models import Booking

        # Verify locking queries emit FOR UPDATE under MySQL dialect
        room_lock_sql = str(
            db.select(Room)
            .where(Room.id == self.room_hyd_1.id)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        booking_lock_sql = str(
            db.select(Booking)
            .where(Booking.id == 1)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        self.assertIn("FOR UPDATE", room_lock_sql)
        self.assertIn("FOR UPDATE", booking_lock_sql)

        ci_1 = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)
        co_1 = ci_1 + timedelta(hours=2)

        b1 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_1.isoformat(),
                "check_out_at": co_1.isoformat(),
            },
        ).get_json()["booking"]["id"]

        # Confirm once succeeds; second confirm fails with 409
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/confirm",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/confirm",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )

        # Update confirmed booking extending to 3h excludes self and succeeds
        self.assertEqual(
            self.client.put(
                f"/api/bookings/{b1}",
                headers=self._auth(self.cust1_tok),
                json={"check_out_at": (ci_1 + timedelta(hours=3)).isoformat()},
            ).status_code,
            200,
        )

        # Cancel b1 -> subsequent check-in/no-show must fail 409 and room stays available
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/cancel",
                headers=self._auth(self.cust1_tok),
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/check-in",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/no-show",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )
        self.assertEqual(db.session.get(Room, self.room_hyd_1.id).status, "available")

        # Confirm b2 -> check-in -> subsequent cancel/no-show fail 409 and room stays occupied
        ci_2 = datetime(2026, 12, 23, 10, 0, tzinfo=timezone.utc)
        b2 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_2.isoformat(),
                "check_out_at": (ci_2 + timedelta(hours=2)).isoformat(),
            },
        ).get_json()["booking"]["id"]

        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b2}/confirm",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b2}/check-in",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b2}/cancel",
                headers=self._auth(self.cust1_tok),
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b2}/no-show",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )
        db.session.expire_all()
        self.assertEqual(db.session.get(Room, self.room_hyd_1.id).status, "occupied")

    def test_booking_enforces_room_overrides_and_preserves_snapshot(self):
        # room_hyd_1 (cat_hyd: 750/4500, max_occ=3, min_hours=2) overridden to 900/5400, min_hours=3, max_occ=4
        self.room_hyd_1.hourly_rate = Decimal("900.00")
        self.room_hyd_1.full_day_rate = Decimal("5400.00")
        self.room_hyd_1.min_booking_hours = 3
        self.room_hyd_1.max_occupancy = 4
        db.session.commit()

        ci, _ = self._future_slot(80, 2)
        co_2h = (datetime.fromisoformat(ci) + timedelta(hours=2)).isoformat()
        co_3h = (datetime.fromisoformat(ci) + timedelta(hours=3)).isoformat()

        # 2 hours rejected because room override min_booking_hours=3
        too_short = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co_2h,
                "guest_count": 4,
            },
        )
        self.assertEqual(too_short.status_code, 400)

        # guest_count=5 rejected (> override 4), guest_count=4 accepted (> category 3)
        too_many = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co_3h,
                "guest_count": 5,
            },
        )
        self.assertEqual(too_many.status_code, 400)

        created = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci,
                "check_out_at": co_3h,
                "guest_count": 4,
            },
        )
        self.assertEqual(created.status_code, 201)
        booking = created.get_json()["booking"]
        self.assertEqual(booking["unit_rate"], 900.0)
        self.assertEqual(booking["total_amount"], 2700.0)

        # Changing room override later does not mutate existing booking snapshot
        self.room_hyd_1.hourly_rate = Decimal("1100.00")
        db.session.commit()
        fetched = self.client.get(
            f"/api/bookings/{booking['id']}",
            headers=self._auth(self.cust1_tok),
        ).get_json()["booking"]
        self.assertEqual(fetched["unit_rate"], 900.0)
        self.assertEqual(fetched["total_amount"], 2700.0)

    def test_booking_source_validation_defaults_and_authorization(self):
        ci_1, co_1 = self._future_slot(10, 2)
        ci_2, co_2 = self._future_slot(15, 2)
        ci_3, co_3 = self._future_slot(20, 2)
        ci_4, co_4 = self._future_slot(25, 2)

        # Customer omitted booking_source defaults to 'online'
        cust_default = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_1,
                "check_out_at": co_1,
            },
        )
        self.assertEqual(cust_default.status_code, 201)
        b_default = cust_default.get_json()["booking"]
        self.assertEqual(b_default["booking_source"], "online")

        # Customer cannot falsify 'offline' or 'walk_in'
        for forbidden_src in ("offline", "walk_in"):
            bad_cust = self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "booking_source": forbidden_src,
                    "check_in_at": ci_2,
                    "check_out_at": co_2,
                },
            )
            self.assertEqual(bad_cust.status_code, 403)

        # Branch manager creates 'offline' and 'walk_in' bookings
        offline_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "offline",
                "check_in_at": ci_2,
                "check_out_at": co_2,
            },
        )
        self.assertEqual(offline_resp.status_code, 201)
        self.assertEqual(offline_resp.get_json()["booking"]["booking_source"], "offline")
        self.assertEqual(offline_resp.get_json()["booking"]["branch_id"], self.branch_hyd.id)

        walkin_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_2.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci_3,
                "check_out_at": co_3,
            },
        )
        self.assertEqual(walkin_resp.status_code, 201)
        walkin_id = walkin_resp.get_json()["booking"]["id"]
        self.assertEqual(walkin_resp.get_json()["booking"]["booking_source"], "walk_in")

        # Invalid booking_source rejected
        for invalid_src in ("", "kiosk", 123):
            inv_resp = self.client.post(
                "/api/bookings",
                headers=self._auth(self.hyd_tok),
                json={
                    "user_id": self.cust_1.id,
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "booking_source": invalid_src,
                    "check_in_at": ci_4,
                    "check_out_at": co_4,
                },
            )
            self.assertEqual(inv_resp.status_code, 400)

        # Cannot mutate booking_source via PUT
        mutate_src = self.client.put(
            f"/api/bookings/{walkin_id}",
            headers=self._auth(self.hyd_tok),
            json={"booking_source": "online"},
        )
        self.assertEqual(mutate_src.status_code, 400)

        # booking_source present in list, detail, and history responses
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{walkin_id}/cancel",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        detail = self.client.get(
            f"/api/bookings/{walkin_id}", headers=self._auth(self.hyd_tok)
        ).get_json()["booking"]
        self.assertEqual(detail["booking_source"], "walk_in")

        hist = self.client.get(
            "/api/bookings/history", headers=self._auth(self.hyd_tok)
        ).get_json()["bookings"]
        self.assertEqual(hist[0]["booking_source"], "walk_in")

    def test_checkout_transitions_to_cleaning_prevents_checkin_and_preserves_other_rooms(self):
        ci_1, co_1 = self._future_slot(2, 2)
        ci_2, co_2 = self._future_slot(10, 2)
        ci_3, co_3 = self._future_slot(16, 2)

        # Booking 1 in hyd room 1
        b1 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci_1,
                "check_out_at": co_1,
            },
        ).get_json()["booking"]["id"]
        self.assertEqual(
            self.client.patch(f"/api/bookings/{b1}/confirm", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )

        # Future Booking 2 (confirmed) in same room, and Booking 3 (confirmed) in BLR room
        b2 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_2,
                "check_out_at": co_2,
            },
        ).get_json()["booking"]["id"]
        self.assertEqual(
            self.client.patch(f"/api/bookings/{b2}/confirm", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )
        b_blr = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_blr_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_2,
                "check_out_at": co_2,
            },
        ).get_json()["booking"]["id"]
        self.assertEqual(
            self.client.patch(f"/api/bookings/{b_blr}/confirm", headers=self._auth(self.blr_tok)).status_code,
            200,
        )

        # Check-in B1 -> occupied, then check-out B1 -> cleaning (BLR room stays available)
        self.assertEqual(
            self.client.patch(f"/api/bookings/{b1}/check-in", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )
        co_resp = self.client.patch(f"/api/bookings/{b1}/check-out", headers=self._auth(self.hyd_tok))
        self.assertEqual(co_resp.status_code, 200)
        db.session.expire_all()
        self.assertEqual(db.session.get(Room, self.room_hyd_1.id).status, "cleaning")
        self.assertEqual(db.session.get(Room, self.room_hyd_maint.id).status, "maintenance")
        self.assertEqual(db.session.get(Room, self.room_blr_1.id).status, "available")

        # Repeated check-out rejected (409)
        self.assertEqual(
            self.client.patch(f"/api/bookings/{b1}/check-out", headers=self._auth(self.hyd_tok)).status_code,
            409,
        )

        # Creating a new booking on cleaning room is blocked (409)
        blocked_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_3,
                "check_out_at": co_3,
            },
        )
        self.assertEqual(blocked_create.status_code, 409)

        # Pre-confirmed booking B2 cannot be checked in while room is cleaning (409)
        blocked_checkin = self.client.patch(
            f"/api/bookings/{b2}/check-in", headers=self._auth(self.hyd_tok)
        )
        self.assertEqual(blocked_checkin.status_code, 409)

        # Cancelling/no-showing unrelated booking does NOT flip cleaning room to available
        self.assertEqual(
            self.client.patch(f"/api/bookings/{b_blr}/cancel", headers=self._auth(self.blr_tok)).status_code,
            200,
        )
        db.session.expire_all()
        self.assertEqual(db.session.get(Room, self.room_hyd_1.id).status, "cleaning")

        # Housekeeping completion (cleaning -> available) unlocks B2 check-in
        clean_done = self.client.patch(
            f"/api/rooms/{self.room_hyd_1.id}/status",
            headers=self._auth(self.hyd_tok),
            json={"status": "available", "notes": "Housekeeping complete"},
        )
        self.assertEqual(clean_done.status_code, 200)
        self.assertEqual(clean_done.get_json()["room"]["status"], "available")

        self.assertEqual(
            self.client.patch(f"/api/bookings/{b2}/check-in", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )

    def test_extend_checked_in_booking_pricing_overlaps_payments_and_locks(self):
        # Room HYD-1 override: 800/hr, min 2h
        self.room_hyd_1.hourly_rate = Decimal("800.00")
        db.session.commit()

        t0 = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)
        t2 = t0 + timedelta(hours=2)
        t4 = t0 + timedelta(hours=4)
        t5 = t0 + timedelta(hours=5)
        t6 = t0 + timedelta(hours=6)

        # Create 2h hourly walk-in booking (total 1600.00)
        create_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": t0.isoformat(),
                "check_out_at": t2.isoformat(),
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        booking_id = create_resp.get_json()["booking"]["id"]

        # Cannot extend while pending or confirmed
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/extend",
                headers=self._auth(self.hyd_tok),
                json={"extend_hours": 1},
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.patch(f"/api/bookings/{booking_id}/confirm", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/extend",
                headers=self._auth(self.hyd_tok),
                json={"extend_hours": 1},
            ).status_code,
            409,
        )

        # Create a later confirmed booking starting at t4 (blocks extension past t4)
        future_b = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": t4.isoformat(),
                "check_out_at": t6.isoformat(),
            },
        ).get_json()["booking"]["id"]
        self.assertEqual(
            self.client.patch(f"/api/bookings/{future_b}/confirm", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )

        # Check in booking_id and record partial cash payment of 1600.00
        self.assertEqual(
            self.client.patch(f"/api/bookings/{booking_id}/check-in", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )
        pay_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": booking_id,
                "amount": 1600.00,
                "payment_method": "cash",
                "status": "completed",
            },
        )
        self.assertEqual(pay_resp.status_code, 201)

        # Customer and cross-branch manager denied (403)
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/extend",
                headers=self._auth(self.cust1_tok),
                json={"extend_hours": 1},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/extend",
                headers=self._auth(self.blr_tok),
                json={"extend_hours": 1},
            ).status_code,
            403,
        )

        # Shorter, equal, fractional, and mismatched duration fields rejected (400)
        for bad_body in (
            {},
            {"check_out_at": t2.isoformat()},
            {"check_out_at": (t0 + timedelta(hours=1)).isoformat()},
            {"check_out_at": (t2 + timedelta(minutes=30)).isoformat()},
            {"extend_hours": 0},
            {"extend_days": 1},
            {"check_out_at": (t2 + timedelta(hours=1)).isoformat(), "extend_hours": 1},
        ):
            self.assertEqual(
                self.client.patch(
                    f"/api/bookings/{booking_id}/extend",
                    headers=self._auth(self.hyd_tok),
                    json=bad_body,
                ).status_code,
                400,
            )

        # Extending into overlapping confirmed booking at t4..t6 rejected with 409
        overlap_ext = self.client.patch(
            f"/api/bookings/{booking_id}/extend",
            headers=self._auth(self.hyd_tok),
            json={"check_out_at": t5.isoformat()},
        )
        self.assertEqual(overlap_ext.status_code, 409)

        # Verify strict Room -> Booking -> Payment lock ordering on valid extension (t2 -> t4)
        call_order = []
        orig_lock_rb = avail_svc.lock_room_and_booking
        orig_overlap = avail_svc.has_overlapping_blocking_booking
        orig_lock_pay = avail_svc.lock_booking_payments_for_update

        def wrapped_rb(bid, rid):
            call_order.append(("lock_room_and_booking", rid, bid))
            return orig_lock_rb(bid, rid)

        def wrapped_overlap(rid, ci, co, **kwargs):
            call_order.append(("has_overlapping_blocking_booking", rid, kwargs.get("exclude_booking_id")))
            return orig_overlap(rid, ci, co, **kwargs)

        def wrapped_pay(bid):
            call_order.append(("lock_booking_payments_for_update", bid))
            return orig_lock_pay(bid)

        with (
            patch("app.routes.bookings.lock_room_and_booking", side_effect=wrapped_rb),
            patch("app.routes.bookings.has_overlapping_blocking_booking", side_effect=wrapped_overlap),
            patch("app.routes.bookings.lock_booking_payments_for_update", side_effect=wrapped_pay),
        ):
            ext_resp = self.client.patch(
                f"/api/bookings/{booking_id}/extend",
                headers=self._auth(self.hyd_tok),
                json={"extend_hours": 2},
            )

        self.assertEqual(ext_resp.status_code, 200)
        self.assertEqual(
            call_order,
            [
                ("lock_room_and_booking", self.room_hyd_1.id, booking_id),
                ("has_overlapping_blocking_booking", self.room_hyd_1.id, booking_id),
                ("lock_booking_payments_for_update", booking_id),
            ],
        )

        ext_data = ext_resp.get_json()
        self.assertEqual(ext_data["booking"]["duration_units"], 4)
        self.assertEqual(ext_data["booking"]["unit_rate"], 800.0)
        self.assertEqual(ext_data["booking"]["total_amount"], 3200.0)
        self.assertEqual(
            ext_data["financial_summary"],
            {
                "booking_id": booking_id,
                "booking_reference": ext_data["booking"]["booking_reference"],
                "booking_status": "checked_in",
                "currency": "INR",
                "booking_total": 3200.0,
                "paid_amount": 1600.0,
                "refunded_amount": 0.0,
                "outstanding_balance": 1600.0,
            },
        )

        # No payment was auto-created; existing payment preserved
        payments_view = self.client.get(
            f"/api/bookings/{booking_id}/payments",
            headers=self._auth(self.hyd_tok),
        ).get_json()
        self.assertEqual(len(payments_view["payments"]), 1)
        self.assertEqual(payments_view["outstanding_balance"], 1600.0)

        # Staff can settle remaining balance via UPI
        settle_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": booking_id,
                "amount": 1600.00,
                "payment_method": "upi",
                "status": "completed",
            },
        )
        self.assertEqual(settle_resp.status_code, 201)
        after_settle = self.client.get(
            f"/api/bookings/{booking_id}/payments",
            headers=self._auth(self.hyd_tok),
        ).get_json()
        self.assertEqual(after_settle["paid_amount"], 3200.0)
        self.assertEqual(after_settle["outstanding_balance"], 0.0)

        # Full-day booking extension using extend_days
        fd_ci = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
        fd_co = fd_ci + timedelta(days=1)
        fd_b = self.client.post(
            "/api/bookings",
            headers=self._auth(self.blr_tok),
            json={
                "user_id": self.cust_2.id,
                "room_id": self.room_blr_1.id,
                "booking_type": "full_day",
                "booking_source": "offline",
                "check_in_at": fd_ci.isoformat(),
                "check_out_at": fd_co.isoformat(),
            },
        ).get_json()["booking"]["id"]
        self.client.patch(f"/api/bookings/{fd_b}/confirm", headers=self._auth(self.blr_tok))
        self.client.patch(f"/api/bookings/{fd_b}/check-in", headers=self._auth(self.blr_tok))

        fd_ext = self.client.patch(
            f"/api/bookings/{fd_b}/extend",
            headers=self._auth(self.blr_tok),
            json={"extend_days": 2},
        )
        self.assertEqual(fd_ext.status_code, 200)
        self.assertEqual(fd_ext.get_json()["booking"]["duration_units"], 3)
        self.assertEqual(fd_ext.get_json()["booking"]["unit_rate"], 7000.0)
        self.assertEqual(fd_ext.get_json()["booking"]["total_amount"], 21000.0)

    def test_extend_booking_preserves_original_rate_snapshot_and_currency_max(self):
        # 1) Hourly snapshot preservation: create at 800/hr for 2h (total 1600),
        #    raise room & category rates to 1000/hr, then extend by 2h -> total 3200 at 800/hr
        self.room_hyd_1.hourly_rate = Decimal("800.00")
        db.session.commit()

        h_ci = datetime(2026, 12, 26, 10, 0, tzinfo=timezone.utc)
        h_co = h_ci + timedelta(hours=2)
        h_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": h_ci.isoformat(),
                "check_out_at": h_co.isoformat(),
            },
        )
        self.assertEqual(h_resp.status_code, 201)
        h_id = h_resp.get_json()["booking"]["id"]
        self.assertEqual(h_resp.get_json()["booking"]["unit_rate"], 800.0)
        self.assertEqual(h_resp.get_json()["booking"]["total_amount"], 1600.0)

        self.assertEqual(
            self.client.patch(f"/api/bookings/{h_id}/confirm", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(f"/api/bookings/{h_id}/check-in", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )

        # Record an existing completed payment of 1000.00 before rate increase and extension
        pay_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": h_id,
                "amount": 1000.00,
                "payment_method": "cash",
                "status": "completed",
            },
        )
        self.assertEqual(pay_resp.status_code, 201)
        pay_id = pay_resp.get_json()["payment"]["id"]

        # Change both room override and category hourly rate to 1000.00 after booking/check-in
        self.room_hyd_1.hourly_rate = Decimal("1000.00")
        self.cat_hyd.base_hourly_rate = Decimal("1000.00")
        db.session.commit()

        # Duration validation (fractional increment still rejected)
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{h_id}/extend",
                headers=self._auth(self.hyd_tok),
                json={"check_out_at": (h_co + timedelta(minutes=15)).isoformat()},
            ).status_code,
            400,
        )

        h_ext = self.client.patch(
            f"/api/bookings/{h_id}/extend",
            headers=self._auth(self.hyd_tok),
            json={"extend_hours": 2},
        )
        self.assertEqual(h_ext.status_code, 200)
        h_ext_data = h_ext.get_json()
        self.assertEqual(h_ext_data["booking"]["unit_rate"], 800.0)
        self.assertEqual(h_ext_data["booking"]["duration_units"], 4)
        self.assertEqual(h_ext_data["booking"]["total_amount"], 3200.0)
        self.assertEqual(h_ext_data["financial_summary"]["booking_total"], 3200.0)
        self.assertEqual(h_ext_data["financial_summary"]["paid_amount"], 1000.0)
        self.assertEqual(h_ext_data["financial_summary"]["outstanding_balance"], 2200.0)

        # Confirm existing payment is preserved and no new payment was auto-created
        h_payments = self.client.get(
            f"/api/bookings/{h_id}/payments", headers=self._auth(self.hyd_tok)
        ).get_json()
        self.assertEqual([p["id"] for p in h_payments["payments"]], [pay_id])
        self.assertEqual(h_payments["payments"][0]["amount"], 1000.0)
        self.assertEqual(h_payments["outstanding_balance"], 2200.0)

        # 2) Full-day snapshot preservation: create at 7000/day for 1d, raise category/room to 9500/day,
        #    extend by 2d -> total 21000 at 7000/day
        fd_ci = datetime(2026, 12, 27, 12, 0, tzinfo=timezone.utc)
        fd_co = fd_ci + timedelta(days=1)
        fd_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.blr_tok),
            json={
                "user_id": self.cust_2.id,
                "room_id": self.room_blr_1.id,
                "booking_type": "full_day",
                "booking_source": "offline",
                "check_in_at": fd_ci.isoformat(),
                "check_out_at": fd_co.isoformat(),
            },
        )
        self.assertEqual(fd_resp.status_code, 201)
        fd_id = fd_resp.get_json()["booking"]["id"]
        self.client.patch(f"/api/bookings/{fd_id}/confirm", headers=self._auth(self.blr_tok))
        self.client.patch(f"/api/bookings/{fd_id}/check-in", headers=self._auth(self.blr_tok))

        self.cat_blr.base_full_day_rate = Decimal("9500.00")
        self.room_blr_1.full_day_rate = Decimal("9500.00")
        db.session.commit()

        fd_ext = self.client.patch(
            f"/api/bookings/{fd_id}/extend",
            headers=self._auth(self.blr_tok),
            json={"extend_days": 2},
        )
        self.assertEqual(fd_ext.status_code, 200)
        fd_ext_data = fd_ext.get_json()
        self.assertEqual(fd_ext_data["booking"]["unit_rate"], 7000.0)
        self.assertEqual(fd_ext_data["booking"]["duration_units"], 3)
        self.assertEqual(fd_ext_data["booking"]["total_amount"], 21000.0)
        self.assertEqual(fd_ext_data["financial_summary"]["outstanding_balance"], 21000.0)

        # 3) MAX_CURRENCY_AMOUNT enforcement during extension
        # Check out fd_id -> clean -> available, then create high-rate booking at 50000000.00/day
        self.client.patch(f"/api/bookings/{fd_id}/check-out", headers=self._auth(self.blr_tok))
        self.client.patch(
            f"/api/rooms/{self.room_blr_1.id}/status",
            headers=self._auth(self.blr_tok),
            json={"status": "available"},
        )
        self.room_blr_1.full_day_rate = Decimal("50000000.00")
        db.session.commit()

        max_ci = datetime(2026, 12, 30, 12, 0, tzinfo=timezone.utc)
        max_co = max_ci + timedelta(days=1)
        max_b = self.client.post(
            "/api/bookings",
            headers=self._auth(self.blr_tok),
            json={
                "user_id": self.cust_2.id,
                "room_id": self.room_blr_1.id,
                "booking_type": "full_day",
                "check_in_at": max_ci.isoformat(),
                "check_out_at": max_co.isoformat(),
            },
        ).get_json()["booking"]["id"]
        self.client.patch(f"/api/bookings/{max_b}/confirm", headers=self._auth(self.blr_tok))
        self.client.patch(f"/api/bookings/{max_b}/check-in", headers=self._auth(self.blr_tok))

        # 2 * 50000000.00 = 100000000.00 > MAX_CURRENCY_AMOUNT (99999999.99) -> 400
        too_high = self.client.patch(
            f"/api/bookings/{max_b}/extend",
            headers=self._auth(self.blr_tok),
            json={"extend_days": 1},
        )
        self.assertEqual(too_high.status_code, 400)
        still_intact = self.client.get(
            f"/api/bookings/{max_b}", headers=self._auth(self.blr_tok)
        ).get_json()["booking"]
        self.assertEqual(still_intact["duration_units"], 1)
        self.assertEqual(still_intact["total_amount"], 50000000.0)

    def test_booking_search_date_filters_pagination_and_isolation(self):
        # Create diverse bookings across branches, sources, and dates
        ci_dec10 = datetime(2026, 12, 10, 9, 0, tzinfo=timezone.utc)
        co_dec10 = ci_dec10 + timedelta(hours=2)
        ci_dec15 = datetime(2026, 12, 15, 11, 0, tzinfo=timezone.utc)
        co_dec15 = ci_dec15 + timedelta(hours=3)
        ci_dec20 = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
        co_dec20 = ci_dec20 + timedelta(days=1)

        b_online = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci_dec10.isoformat(),
                "check_out_at": co_dec10.isoformat(),
            },
        ).get_json()["booking"]

        b_walkin = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_2.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci_dec15.isoformat(),
                "check_out_at": co_dec15.isoformat(),
            },
        ).get_json()["booking"]

        b_blr_offline = self.client.post(
            "/api/bookings",
            headers=self._auth(self.blr_tok),
            json={
                "user_id": self.cust_2.id,
                "room_id": self.room_blr_1.id,
                "booking_type": "full_day",
                "booking_source": "offline",
                "check_in_at": ci_dec20.isoformat(),
                "check_out_at": co_dec20.isoformat(),
            },
        ).get_json()["booking"]

        # Search by booking_source
        src_walkin = self.client.get(
            "/api/bookings?booking_source=walk_in", headers=self._auth(self.owner_tok)
        )
        self.assertEqual(src_walkin.status_code, 200)
        self.assertEqual([b["id"] for b in src_walkin.get_json()["bookings"]], [b_walkin["id"]])

        # Search by booking_reference and booking_id
        by_ref = self.client.get(
            f"/api/bookings?booking_reference={b_online['booking_reference']}",
            headers=self._auth(self.hyd_tok),
        ).get_json()["bookings"]
        self.assertEqual([b["id"] for b in by_ref], [b_online["id"]])

        by_id = self.client.get(
            f"/api/bookings?booking_id={b_walkin['id']}",
            headers=self._auth(self.hyd_tok),
        ).get_json()["bookings"]
        self.assertEqual([b["id"] for b in by_id], [b_walkin["id"]])

        # Search q by guest phone, email, and numeric ID; HYD manager never sees BLR booking
        by_q_phone = self.client.get(
            "/api/bookings?q=9000000002", headers=self._auth(self.hyd_tok)
        ).get_json()["bookings"]
        self.assertEqual([b["id"] for b in by_q_phone], [b_walkin["id"]])

        by_q_id = self.client.get(
            f"/api/bookings?q={b_blr_offline['id']}",
            headers=self._auth(self.owner_tok),
        ).get_json()["bookings"]
        self.assertIn(b_blr_offline["id"], [b["id"] for b in by_q_id])

        # Customer q search still isolated strictly to their own bookings
        cust_q = self.client.get(
            "/api/bookings?q=cust2", headers=self._auth(self.cust1_tok)
        ).get_json()["bookings"]
        self.assertEqual(cust_q, [])

        # Check-in and check-out date range filters
        ci_range = self.client.get(
            "/api/bookings?check_in_from=2026-12-12&check_in_to=2026-12-16",
            headers=self._auth(self.owner_tok),
        ).get_json()["bookings"]
        self.assertEqual([b["id"] for b in ci_range], [b_walkin["id"]])

        co_range = self.client.get(
            "/api/bookings?check_out_from=2026-12-21&check_out_to=2026-12-22",
            headers=self._auth(self.owner_tok),
        ).get_json()["bookings"]
        self.assertEqual([b["id"] for b in co_range], [b_blr_offline["id"]])

        # Pagination
        p1 = self.client.get(
            "/api/bookings?page=1&limit=2", headers=self._auth(self.owner_tok)
        ).get_json()
        self.assertEqual(len(p1["bookings"]), 2)
        self.assertEqual(
            p1["pagination"],
            {
                "page": 1,
                "limit": 2,
                "total": 3,
                "total_pages": 2,
                "has_next": True,
                "has_prev": False,
            },
        )
        p2 = self.client.get(
            "/api/bookings?page=2&limit=2", headers=self._auth(self.owner_tok)
        ).get_json()
        self.assertEqual(len(p2["bookings"]), 1)
        self.assertTrue(p2["pagination"]["has_prev"])
        self.assertFalse(p2["pagination"]["has_next"])

        # Branch isolation and invalid query validation
        self.assertEqual(
            self.client.get(
                f"/api/bookings?branch_id={self.branch_blr.id}",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )
        for bad_qs in (
            "booking_source=invalid",
            "check_in_from=not-a-date",
            "check_in_from=2026-12-20T10:00:00",
            "check_in_from=2026-12-20&check_in_to=2026-12-10",
            "check_out_from=2026-12-25&check_out_to=2026-12-20",
            "page=0",
            "limit=101",
            f"q={'z' * 121}",
        ):
            self.assertEqual(
                self.client.get(
                    f"/api/bookings?{bad_qs}", headers=self._auth(self.owner_tok)
                ).status_code,
                400,
                f"Expected 400 for {bad_qs}",
            )

    def test_checkin_checkout_edge_cases_unauth_repeat_room_blocks_and_no_payment(self):
        # Unauthenticated check-in and check-out return 401
        self.assertEqual(self.client.patch("/api/bookings/1/check-in").status_code, 401)
        self.assertEqual(self.client.patch("/api/bookings/1/check-out").status_code, 401)

        ci_1, co_1 = self._future_slot(24, 2)
        booking_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "offline",
                "check_in_at": ci_1,
                "check_out_at": co_1,
            },
        )
        self.assertEqual(booking_resp.status_code, 201)
        booking_id = booking_resp.get_json()["booking"]["id"]

        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/confirm", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )

        # Check-in blocked when room is in maintenance or out_of_service (409)
        for blocked_status in ("maintenance", "out_of_service"):
            self.room_hyd_1.status = blocked_status
            db.session.commit()
            blocked_resp = self.client.patch(
                f"/api/bookings/{booking_id}/check-in", headers=self._auth(self.hyd_tok)
            )
            self.assertEqual(blocked_resp.status_code, 409)
            self.assertEqual(blocked_resp.get_json()["error"], "room_unavailable")

        # Check-in blocked when room is inactive (400)
        self.room_hyd_1.status = "available"
        self.room_hyd_1.is_active = False
        db.session.commit()
        inactive_resp = self.client.patch(
            f"/api/bookings/{booking_id}/check-in", headers=self._auth(self.hyd_tok)
        )
        self.assertEqual(inactive_resp.status_code, 400)
        self.assertEqual(inactive_resp.get_json()["error"], "room_inactive")

        # Restore active + available room: check-in succeeds with 0 payments recorded
        self.room_hyd_1.is_active = True
        db.session.commit()
        pay_summary = self.client.get(
            f"/api/bookings/{booking_id}/payments", headers=self._auth(self.hyd_tok)
        ).get_json()
        self.assertEqual(pay_summary["paid_amount"], 0.0)
        self.assertGreater(pay_summary["outstanding_balance"], 0.0)

        ok_ci = self.client.patch(
            f"/api/bookings/{booking_id}/check-in", headers=self._auth(self.hyd_tok)
        )
        self.assertEqual(ok_ci.status_code, 200)
        self.assertEqual(ok_ci.get_json()["booking"]["status"], "checked_in")
        self.assertEqual(ok_ci.get_json()["booking"]["room"]["status"], "occupied")

        # Repeated check-in on already checked_in booking returns 409 invalid_transition
        repeat_ci = self.client.patch(
            f"/api/bookings/{booking_id}/check-in", headers=self._auth(self.hyd_tok)
        )
        self.assertEqual(repeat_ci.status_code, 409)
        self.assertEqual(repeat_ci.get_json()["error"], "invalid_transition")

        # Check-out sets room status to cleaning
        ok_co = self.client.patch(
            f"/api/bookings/{booking_id}/check-out", headers=self._auth(self.hyd_tok)
        )
        self.assertEqual(ok_co.status_code, 200)
        self.assertEqual(ok_co.get_json()["booking"]["status"], "checked_out")
        self.assertEqual(ok_co.get_json()["booking"]["room"]["status"], "cleaning")


if __name__ == "__main__":
    unittest.main(verbosity=2)
