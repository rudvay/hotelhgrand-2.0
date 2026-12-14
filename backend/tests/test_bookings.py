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
from app.models import Booking, Branch, Room, RoomCategory, User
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

        # Attempting to change duration via check_out_at is rejected (400 operation_not_supported) and preserves snapshot
        recalc = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.cust1_tok),
            json={"check_out_at": (ci_now + timedelta(hours=3)).isoformat()},
        )
        self.assertEqual(recalc.status_code, 400)
        self.assertEqual(recalc.get_json()["error"], "operation_not_supported")
        after_rejected = self.client.get(
            f"/api/bookings/{booking_id}", headers=self._auth(self.cust1_tok)
        ).get_json()["booking"]
        self.assertEqual(after_rejected["duration_units"], 2)
        self.assertEqual(after_rejected["unit_rate"], 750.0)
        self.assertEqual(after_rejected["total_amount"], 1500.0)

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
        self.assertEqual(over_put.get_json()["error"], "operation_not_supported")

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

        # Attempting to change duration on confirmed booking is rejected (400 operation_not_supported)
        blocked_dur = self.client.put(
            f"/api/bookings/{b1}",
            headers=self._auth(self.cust1_tok),
            json={"check_out_at": (ci_1 + timedelta(hours=3)).isoformat()},
        )
        self.assertEqual(blocked_dur.status_code, 400)
        self.assertEqual(blocked_dur.get_json()["error"], "operation_not_supported")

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

        # Pending, confirmed, and checked-in extension requests are all disabled (400 operation_not_supported)
        pending_ext = self.client.patch(
            f"/api/bookings/{booking_id}/extend",
            headers=self._auth(self.hyd_tok),
            json={"extend_hours": 1},
        )
        self.assertEqual(pending_ext.status_code, 400)
        self.assertEqual(pending_ext.get_json()["error"], "operation_not_supported")

        self.assertEqual(
            self.client.patch(f"/api/bookings/{booking_id}/confirm", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )
        confirmed_ext = self.client.patch(
            f"/api/bookings/{booking_id}/extend",
            headers=self._auth(self.hyd_tok),
            json={"extend_hours": 1},
        )
        self.assertEqual(confirmed_ext.status_code, 400)
        self.assertEqual(confirmed_ext.get_json()["error"], "operation_not_supported")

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

        # Unauthenticated (401), customer (403), cross-branch manager (403), missing (404) remain enforced
        self.assertEqual(self.client.patch(f"/api/bookings/{booking_id}/extend").status_code, 401)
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
        self.assertEqual(
            self.client.patch(
                "/api/bookings/999999/extend",
                headers=self._auth(self.hyd_tok),
                json={"extend_hours": 1},
            ).status_code,
            404,
        )

        # All extension payloads on checked-in booking fail with 400 operation_not_supported and leave booking unchanged
        for body in (
            {},
            {"extend_hours": 2},
            {"check_out_at": t4.isoformat()},
            {"new_check_out_at": t4.isoformat()},
            {"extend_days": 1},
        ):
            ext_resp = self.client.patch(
                f"/api/bookings/{booking_id}/extend",
                headers=self._auth(self.hyd_tok),
                json=body,
            )
            self.assertEqual(ext_resp.status_code, 400)
            self.assertEqual(ext_resp.get_json()["error"], "operation_not_supported")

        unchanged = self.client.get(
            f"/api/bookings/{booking_id}", headers=self._auth(self.hyd_tok)
        ).get_json()["booking"]
        self.assertEqual(unchanged["duration_units"], 2)
        self.assertEqual(unchanged["total_amount"], 1600.0)
        self.assertEqual(datetime.fromisoformat(unchanged["check_out_at"]), t2)

        # Full-day booking extension is also disabled (400 operation_not_supported)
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
        self.assertEqual(fd_ext.status_code, 400)
        self.assertEqual(fd_ext.get_json()["error"], "operation_not_supported")
        fd_after = self.client.get(
            f"/api/bookings/{fd_b}", headers=self._auth(self.blr_tok)
        ).get_json()["booking"]
        self.assertEqual(fd_after["duration_units"], 1)
        self.assertEqual(fd_after["total_amount"], 7000.0)

    def test_extend_booking_preserves_original_rate_snapshot_and_currency_max(self):
        # Verify disabled extension endpoint never mutates hourly/full-day rate snapshots or balances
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

        self.assertEqual(
            self.client.patch(f"/api/bookings/{h_id}/confirm", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(f"/api/bookings/{h_id}/check-in", headers=self._auth(self.hyd_tok)).status_code,
            200,
        )

        self.room_hyd_1.hourly_rate = Decimal("1000.00")
        self.cat_hyd.base_hourly_rate = Decimal("1000.00")
        db.session.commit()

        h_ext = self.client.patch(
            f"/api/bookings/{h_id}/extend",
            headers=self._auth(self.hyd_tok),
            json={"extend_hours": 2},
        )
        self.assertEqual(h_ext.status_code, 400)
        self.assertEqual(h_ext.get_json()["error"], "operation_not_supported")

        still_intact = self.client.get(
            f"/api/bookings/{h_id}", headers=self._auth(self.hyd_tok)
        ).get_json()["booking"]
        self.assertEqual(still_intact["unit_rate"], 800.0)
        self.assertEqual(still_intact["duration_units"], 2)
        self.assertEqual(still_intact["total_amount"], 1600.0)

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

    def test_update_booking_payment_safeguard_and_exclude_booking_availability(self):
        # Create 4-hour booking on room_hyd_1 (750 * 4 = 3000) and confirm it
        ci = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(hours=24)
        co_4h = ci + timedelta(hours=4)

        create_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "offline",
                "check_in_at": ci.isoformat(),
                "check_out_at": co_4h.isoformat(),
                "guest_count": 2,
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        booking_id = create_resp.get_json()["booking"]["id"]
        self.assertEqual(create_resp.get_json()["booking"]["total_amount"], 3000.0)

        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/confirm", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )

        # Record completed (2000), partially refunded (1000 - 500 = 500 net), failed (2000), and pending (1000)
        # Net collected must equal 2500.00 (pending and failed excluded; refund subtracted)
        p_completed = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": booking_id,
                "amount": 2000,
                "payment_method": "upi",
                "status": "completed",
            },
        )
        self.assertEqual(p_completed.status_code, 201)

        p_refund_target = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": booking_id,
                "amount": 1000,
                "payment_method": "card",
                "status": "completed",
            },
        )
        self.assertEqual(p_refund_target.status_code, 201)
        p_refund_id = p_refund_target.get_json()["payment"]["id"]

        self.assertEqual(
            self.client.post(
                f"/api/payments/{p_refund_id}/refund",
                headers=self._auth(self.hyd_tok),
                json={"refund_amount": 500, "refund_reason": "Partial adjustment"},
            ).status_code,
            200,
        )

        # Pending and failed payments must NOT count toward collected total
        p_pending = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": booking_id,
                "amount": 500,
                "payment_method": "cash",
                "status": "pending",
            },
        )
        self.assertEqual(p_pending.status_code, 201)
        p_to_fail = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": booking_id,
                "amount": 500,
                "payment_method": "wallet",
                "status": "pending",
            },
        )
        self.assertEqual(p_to_fail.status_code, 201)
        self.assertEqual(
            self.client.patch(
                f"/api/payments/{p_to_fail.get_json()['payment']['id']}/status",
                headers=self._auth(self.hyd_tok),
                json={"status": "failed"},
            ).status_code,
            200,
        )

        # Attempting to shorten or extend schedule via PUT is prohibited (400 operation_not_supported)
        co_3h = ci + timedelta(hours=3)
        blocked_edit = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.hyd_tok),
            json={
                "check_in_at": ci.isoformat(),
                "check_out_at": co_3h.isoformat(),
            },
        )
        self.assertEqual(blocked_edit.status_code, 400)
        self.assertEqual(blocked_edit.get_json()["error"], "operation_not_supported")

        co_5h = ci + timedelta(hours=5)
        blocked_extend_put = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.hyd_tok),
            json={"check_out_at": co_5h.isoformat()},
        )
        self.assertEqual(blocked_extend_put.status_code, 400)
        self.assertEqual(blocked_extend_put.get_json()["error"], "operation_not_supported")

        # Existing booking and payments remain completely intact
        after_fail = self.client.get(
            f"/api/bookings/{booking_id}", headers=self._auth(self.hyd_tok)
        ).get_json()["booking"]
        self.assertEqual(after_fail["duration_units"], 4)
        self.assertEqual(after_fail["total_amount"], 3000.0)
        ledger = self.client.get(
            f"/api/bookings/{booking_id}/payments", headers=self._auth(self.hyd_tok)
        ).get_json()
        self.assertEqual(ledger["paid_amount"], 2500.0)

        # Preflight GET /api/rooms/availability excludes confirmed booking only when exclude_booking_id matches
        avail_without_excl = self.client.get(
            "/api/rooms/availability",
            headers=self._auth(self.hyd_tok),
            query_string={
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": (ci + timedelta(hours=6)).isoformat(),
            },
        )
        self.assertEqual(avail_without_excl.status_code, 200)
        self.assertEqual(avail_without_excl.get_json()["available_count"], 0)

        avail_with_excl = self.client.get(
            "/api/rooms/availability",
            headers=self._auth(self.hyd_tok),
            query_string={
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": (ci + timedelta(hours=6)).isoformat(),
                "exclude_booking_id": booking_id,
            },
        )
        self.assertEqual(avail_with_excl.status_code, 200)
        excl_data = avail_with_excl.get_json()
        self.assertEqual(excl_data["available_count"], 1)
        self.assertEqual(excl_data["available_rooms"][0]["id"], self.room_hyd_1.id)
        self.assertEqual(excl_data["available_rooms"][0]["estimated_total"], 4500.0)

        # Cross-branch manager cannot exclude another branch's booking
        cross_excl = self.client.get(
            "/api/rooms/availability",
            headers=self._auth(self.blr_tok),
            query_string={
                "room_id": self.room_blr_1.id,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": (ci + timedelta(hours=2)).isoformat(),
                "exclude_booking_id": booking_id,
            },
        )
        self.assertEqual(cross_excl.status_code, 403)

    def test_special_requests_validation_and_normalization_on_create_and_update(self):
        base_hours = 30
        exact_1000 = "x" * 1000
        too_long_1001 = "x" * 1001

        # Create cases producing None (omitted, explicit null, empty string, whitespace-only)
        none_cases = (
            ("omitted", {}),
            ("explicit_null", {"special_requests": None}),
            ("empty_string", {"special_requests": ""}),
            ("whitespace_only", {"special_requests": "   \t\n  "}),
        )
        created_ids = []
        for idx, (label, extra) in enumerate(none_cases):
            ci, co = self._future_slot(base_hours + idx * 4, 2)
            resp = self.client.post(
                "/api/bookings",
                headers=self._auth(self.hyd_tok),
                json={
                    "user_id": self.cust_1.id,
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "booking_source": "walk_in",
                    "check_in_at": ci,
                    "check_out_at": co,
                    "guest_count": 1,
                    **extra,
                },
            )
            self.assertEqual(resp.status_code, 201, f"Failed create case: {label}")
            b = resp.get_json()["booking"]
            self.assertIsNone(b["special_requests"], f"Expected None for {label}")
            created_ids.append(b["id"])

        # Create with leading/trailing whitespace -> trimmed
        ci_trim, co_trim = self._future_slot(base_hours + 20, 2)
        trimmed_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "offline",
                "check_in_at": ci_trim,
                "check_out_at": co_trim,
                "guest_count": 2,
                "special_requests": "  Late check-in & extra pillows \n ",
            },
        )
        self.assertEqual(trimmed_create.status_code, 201)
        trimmed_booking = trimmed_create.get_json()["booking"]
        self.assertEqual(trimmed_booking["special_requests"], "Late check-in & extra pillows")

        # Create with exact 1000 characters (plus outer spaces stripped to 1000) -> accepted intact
        ci_1000, co_1000 = self._future_slot(base_hours + 24, 2)
        exact_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci_1000,
                "check_out_at": co_1000,
                "guest_count": 1,
                "special_requests": f"  {exact_1000}  ",
            },
        )
        self.assertEqual(exact_create.status_code, 201)
        self.assertEqual(exact_create.get_json()["booking"]["special_requests"], exact_1000)

        # Create rejections: >1000 chars and non-string values return 400 validation_error
        ci_bad, co_bad = self._future_slot(base_hours + 28, 2)
        for bad_val in (too_long_1001, 12345, {"note": "bad"}, True, ["a"]):
            bad_create = self.client.post(
                "/api/bookings",
                headers=self._auth(self.hyd_tok),
                json={
                    "user_id": self.cust_1.id,
                    "room_id": self.room_hyd_1.id,
                    "booking_type": "hourly",
                    "booking_source": "walk_in",
                    "check_in_at": ci_bad,
                    "check_out_at": co_bad,
                    "guest_count": 1,
                    "special_requests": bad_val,
                },
            )
            self.assertEqual(bad_create.status_code, 400)
            self.assertEqual(bad_create.get_json()["error"], "validation_error")

        # Update cases on trimmed_booking
        booking_id = trimmed_booking["id"]
        original_co = trimmed_booking["check_out_at"]
        original_total = trimmed_booking["total_amount"]

        # Update omitting special_requests preserves existing value
        omit_update = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.hyd_tok),
            json={"guest_count": 2},
        )
        self.assertEqual(omit_update.status_code, 200)
        self.assertEqual(
            omit_update.get_json()["booking"]["special_requests"],
            "Late check-in & extra pillows",
        )

        # Update validation failures (>1000 chars, non-strings) alongside guest_count change
        # must return 400 and leave ALL booking fields unchanged
        for bad_val in (too_long_1001, 999, {"note": "bad"}, False):
            bad_update = self.client.put(
                f"/api/bookings/{booking_id}",
                headers=self._auth(self.hyd_tok),
                json={
                    "guest_count": 3,
                    "special_requests": bad_val,
                },
            )
            self.assertEqual(bad_update.status_code, 400)
            self.assertEqual(bad_update.get_json()["error"], "validation_error")

            persisted = self.client.get(
                f"/api/bookings/{booking_id}", headers=self._auth(self.hyd_tok)
            ).get_json()["booking"]
            self.assertEqual(persisted["guest_count"], 2)
            self.assertEqual(persisted["check_out_at"], original_co)
            self.assertEqual(persisted["total_amount"], original_total)
            self.assertEqual(persisted["special_requests"], "Late check-in & extra pillows")

        # Update with trimmed text and exact 1000 characters
        trim_upd = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.hyd_tok),
            json={"special_requests": "  Airport pickup requested \t "},
        )
        self.assertEqual(trim_upd.status_code, 200)
        self.assertEqual(trim_upd.get_json()["booking"]["special_requests"], "Airport pickup requested")

        exact_upd = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.hyd_tok),
            json={"special_requests": exact_1000},
        )
        self.assertEqual(exact_upd.status_code, 200)
        self.assertEqual(exact_upd.get_json()["booking"]["special_requests"], exact_1000)

        # Update normalizing blank/empty/null to None
        for label, clear_val in (
            ("empty_string", ""),
            ("whitespace_only", "   \n "),
            ("explicit_null", None),
        ):
            # Set non-empty first so clearing to None is verified every iteration
            self.assertEqual(
                self.client.put(
                    f"/api/bookings/{booking_id}",
                    headers=self._auth(self.hyd_tok),
                    json={"special_requests": f"Reset before {label}"},
                ).status_code,
                200,
            )
            cleared_upd = self.client.put(
                f"/api/bookings/{booking_id}",
                headers=self._auth(self.hyd_tok),
                json={"special_requests": clear_val},
            )
            self.assertEqual(cleared_upd.status_code, 200, f"Failed clear case: {label}")
            self.assertIsNone(
                cleared_upd.get_json()["booking"]["special_requests"],
                f"Expected None on clear case: {label}",
            )

    def test_booking_create_update_and_extend_safely_handle_unpriced_inventory(self):
        unpriced_cat = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Unpriced Dev Category",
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
            room_number="195",
            status="available",
            is_active=True,
        )
        db.session.add(unpriced_room)
        db.session.commit()

        t_in = datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc)
        t_out = t_in + timedelta(hours=2)

        # 1. Creating booking on unpriced room fails with 400 pricing_not_configured and inserts nothing
        for btype, co in (("hourly", t_out), ("full_day", t_in + timedelta(days=1))):
            fail_create = self.client.post(
                "/api/bookings",
                headers=self._auth(self.hyd_tok),
                json={
                    "user_id": self.cust_1.id,
                    "room_id": unpriced_room.id,
                    "booking_type": btype,
                    "booking_source": "walk_in",
                    "check_in_at": t_in.isoformat(),
                    "check_out_at": co.isoformat(),
                },
            )
            self.assertEqual(fail_create.status_code, 400)
            self.assertEqual(fail_create.get_json()["error"], "pricing_not_configured")

        self.assertIsNone(
            db.session.execute(
                db.select(Booking.id).where(Booking.room_id == unpriced_room.id)
            ).scalar_one_or_none()
        )

        # 2. Configure hourly rate only -> hourly booking succeeds, switching to full_day via PUT rejects
        unpriced_cat.base_hourly_rate = Decimal("600.00")
        db.session.commit()

        ok_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.cust_1.id,
                "room_id": unpriced_room.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": t_in.isoformat(),
                "check_out_at": t_out.isoformat(),
            },
        )
        self.assertEqual(ok_create.status_code, 201)
        booking_id = ok_create.get_json()["booking"]["id"]

        fail_switch_type = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_type": "full_day",
                "check_out_at": (t_in + timedelta(days=1)).isoformat(),
            },
        )
        self.assertEqual(fail_switch_type.status_code, 400)
        self.assertEqual(fail_switch_type.get_json()["error"], "operation_not_supported")

        # 3. Even if category hourly rate is later cleared back to None:
        #    - updating special_requests still works
        #    - rescheduling via PUT or extending via PATCH fails with operation_not_supported
        #    - confirming and checking in preserve the agreed snapshot
        unpriced_cat.base_hourly_rate = None
        db.session.commit()

        upd_notes = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.hyd_tok),
            json={"special_requests": "Quiet room"},
        )
        self.assertEqual(upd_notes.status_code, 200)

        fail_reschedule = self.client.put(
            f"/api/bookings/{booking_id}",
            headers=self._auth(self.hyd_tok),
            json={"check_out_at": (t_in + timedelta(hours=3)).isoformat()},
        )
        self.assertEqual(fail_reschedule.status_code, 400)
        self.assertEqual(fail_reschedule.get_json()["error"], "operation_not_supported")

        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/confirm",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/check-in",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        ext_resp = self.client.patch(
            f"/api/bookings/{booking_id}/extend",
            headers=self._auth(self.hyd_tok),
            json={"extend_hours": 1},
        )
        self.assertEqual(ext_resp.status_code, 400)
        self.assertEqual(ext_resp.get_json()["error"], "operation_not_supported")

    def test_booking_mutation_paths_reset_snapshot_before_room_lock_and_avoid_range_for_update(self):
        t_in = datetime(2026, 12, 30, 10, 0, tzinfo=timezone.utc)
        t_out = t_in + timedelta(hours=2)

        b_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": t_in.isoformat(),
                "check_out_at": t_out.isoformat(),
            },
        )
        self.assertEqual(b_create.status_code, 201)
        b1_id = b_create.get_json()["booking"]["id"]

        b2_create = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_1.id,
                "booking_type": "hourly",
                "check_in_at": (t_in + timedelta(hours=3)).isoformat(),
                "check_out_at": (t_in + timedelta(hours=5)).isoformat(),
            },
        )
        self.assertEqual(b2_create.status_code, 201)
        b2_id = b2_create.get_json()["booking"]["id"]

        in_tx_at_lock = []
        orig_lock_pair = avail_svc.lock_room_and_booking

        def _spy_lock_pair(bid, rid):
            in_tx_at_lock.append(db.session().in_transaction())
            return orig_lock_pair(bid, rid)

        with patch("app.routes.bookings.lock_room_and_booking", side_effect=_spy_lock_pair):
            # 1) update_booking resets prior read snapshot cleanly before locking
            u_resp = self.client.put(
                f"/api/bookings/{b1_id}",
                headers=self._auth(self.hyd_tok),
                json={"special_requests": "Window seat"},
            )
            self.assertEqual(u_resp.status_code, 200)

            # 2) confirm_booking resets snapshot; prohibited schedule PUT rejects cleanly
            c_resp = self.client.patch(
                f"/api/bookings/{b1_id}/confirm",
                headers=self._auth(self.hyd_tok),
            )
            self.assertEqual(c_resp.status_code, 200)

            prohibited_upd = self.client.put(
                f"/api/bookings/{b2_id}",
                headers=self._auth(self.hyd_tok),
                json={
                    "check_in_at": (t_in + timedelta(hours=2)).isoformat(),
                    "check_out_at": (t_in + timedelta(hours=5)).isoformat(),
                },
            )
            self.assertEqual(prohibited_upd.status_code, 400)
            self.assertEqual(prohibited_upd.get_json()["error"], "operation_not_supported")

            # Confirm b2 in its non-overlapping slot [t_in+3h, t_in+5h]
            c2_resp = self.client.patch(
                f"/api/bookings/{b2_id}/confirm",
                headers=self._auth(self.hyd_tok),
            )
            self.assertEqual(c2_resp.status_code, 200)

            # 3) check_in_booking & check_out_booking reset snapshot; PATCH /extend is disabled
            ci_resp = self.client.patch(
                f"/api/bookings/{b1_id}/check-in",
                headers=self._auth(self.hyd_tok),
            )
            self.assertEqual(ci_resp.status_code, 200)

            ext_resp = self.client.patch(
                f"/api/bookings/{b1_id}/extend",
                headers=self._auth(self.hyd_tok),
                json={"extend_hours": 1},
            )
            self.assertEqual(ext_resp.status_code, 400)
            self.assertEqual(ext_resp.get_json()["error"], "operation_not_supported")

            # Check out b1, then cancel b2 and verify every lock call began outside any prior read transaction
            co_resp = self.client.patch(
                f"/api/bookings/{b1_id}/check-out",
                headers=self._auth(self.hyd_tok),
            )
            self.assertEqual(co_resp.status_code, 200)

        cancel_resp = self.client.patch(
            f"/api/bookings/{b2_id}/cancel",
            headers=self._auth(self.hyd_tok),
            json={"cancellation_reason": "Guest changed plans"},
        )
        self.assertEqual(cancel_resp.status_code, 200)
        self.assertTrue(len(in_tx_at_lock) >= 6)
        self.assertEqual(in_tx_at_lock, [False] * len(in_tx_at_lock))

    def test_booking_search_matches_customer_across_canonical_and_formatted_phones(self):
        ci = (datetime.now(timezone.utc) + timedelta(days=3)).replace(
            minute=0, second=0, microsecond=0
        )
        co = ci + timedelta(hours=2)
        formatted_cust = User(
            full_name="Formatted Search Guest",
            email="fmtsearch@example.com",
            phone="+91-98444-55667",
            phone_e164="+919844455667",
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        db.session.add(formatted_cust)
        db.session.flush()
        bk = Booking(
            booking_reference="HGR-PH-SEARCH1",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_1.id,
            user_id=formatted_cust.id,
            booking_type="hourly",
            booking_source="walk_in",
            status="confirmed",
            check_in_at=ci,
            check_out_at=co,
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        db.session.add(bk)
        db.session.commit()

        for q in ("+919844455667", "+91 98444 55667", "9844455667"):
            resp = self.client.get(
                f"/api/bookings?q={q.replace('+', '%2B').replace(' ', '%20')}",
                headers=self._auth(self.hyd_tok),
            )
            self.assertEqual(resp.status_code, 200)
            refs = [b["booking_reference"] for b in resp.get_json()["bookings"]]
            self.assertIn("HGR-PH-SEARCH1", refs)


if __name__ == "__main__":
    unittest.main(verbosity=2)
