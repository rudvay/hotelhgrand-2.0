import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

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


class TestAvailabilityAndDoubleBookingPrevention(unittest.TestCase):
    """Isolated tests for Day 7 shared availability engine, endpoint, and locking."""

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
            name="HotelHGrand Closed",
            code="HGR-OLD-01",
            address="Old Road",
            city="Pune",
            state="Maharashtra",
            country="India",
            phone="+91-20-40009999",
            is_active=False,
        )
        db.session.add_all([self.branch_hyd, self.branch_blr, self.branch_inactive])
        db.session.flush()

        self.cat_hyd_deluxe = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Deluxe",
            base_hourly_rate=Decimal("750.00"),
            base_full_day_rate=Decimal("4500.00"),
            max_occupancy=3,
            min_booking_hours=2,
            is_active=True,
        )
        self.cat_hyd_std = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Standard",
            base_hourly_rate=Decimal("500.00"),
            base_full_day_rate=Decimal("3000.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        self.cat_hyd_inactive = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Retired",
            base_hourly_rate=Decimal("400.00"),
            base_full_day_rate=Decimal("2400.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=False,
        )
        self.cat_blr_suite = RoomCategory(
            branch_id=self.branch_blr.id,
            name="Suite",
            base_hourly_rate=Decimal("1200.00"),
            base_full_day_rate=Decimal("7000.00"),
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        self.cat_inactive_branch = RoomCategory(
            branch_id=self.branch_inactive.id,
            name="Legacy",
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
            notes="Internal staff note: VIP corner",
        )
        self.room_hyd_102 = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_std.id,
            room_number="102",
            floor=1,
            status="available",
            is_active=True,
        )
        self.room_hyd_maint = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="103",
            floor=1,
            status="maintenance",
            is_active=True,
        )
        self.room_hyd_oos = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="104",
            floor=1,
            status="out_of_service",
            is_active=True,
        )
        self.room_hyd_inactive = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_deluxe.id,
            room_number="105",
            floor=1,
            status="available",
            is_active=False,
        )
        self.room_hyd_bad_cat = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_inactive.id,
            room_number="106",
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
                self.room_hyd_oos,
                self.room_hyd_inactive,
                self.room_hyd_bad_cat,
                self.room_blr_201,
                self.room_inactive_branch,
            ]
        )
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

    def _avail_url(self, **params) -> str:
        return f"/api/rooms/availability?{urlencode(params)}"

    def test_availability_endpoint_rbac_filters_and_inactive_resources(self):
        t_in = datetime(2026, 12, 15, 10, 0, tzinfo=timezone.utc)
        t_out = t_in + timedelta(hours=2)

        # Unauthenticated denied
        self.assertEqual(
            self.client.get(
                self._avail_url(check_in_at=t_in.isoformat(), check_out_at=t_out.isoformat())
            ).status_code,
            401,
        )

        # Missing or naive timestamps rejected
        self.assertEqual(
            self.client.get("/api/rooms/availability", headers=self._auth(self.cust1_tok)).status_code,
            400,
        )
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    check_in_at="2026-12-15T10:00:00",
                    check_out_at="2026-12-15T12:00:00",
                ),
                headers=self._auth(self.cust1_tok),
            ).status_code,
            400,
        )

        # Owner sees all active bookable rooms across active branches (101, 102, 201),
        # automatically excluding maintenance, out_of_service, inactive room, inactive category, inactive branch
        owner_all = self.client.get(
            self._avail_url(check_in_at=t_in.isoformat(), check_out_at=t_out.isoformat()),
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(owner_all.status_code, 200)
        owner_data = owner_all.get_json()
        self.assertEqual(
            {r["id"] for r in owner_data["available_rooms"]},
            {self.room_hyd_101.id, self.room_hyd_102.id, self.room_blr_201.id},
        )
        self.assertEqual(owner_data["available_count"], 3)

        # Staff notes are not exposed on availability responses
        for r in owner_data["available_rooms"]:
            self.assertNotIn("notes", r)

        # Branch manager is automatically scoped to assigned branch (HYD: 101, 102)
        hyd_avail = self.client.get(
            self._avail_url(check_in_at=t_in.isoformat(), check_out_at=t_out.isoformat()),
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(hyd_avail.status_code, 200)
        self.assertEqual(hyd_avail.get_json()["branch_id"], self.branch_hyd.id)
        self.assertEqual(
            {r["id"] for r in hyd_avail.get_json()["available_rooms"]},
            {self.room_hyd_101.id, self.room_hyd_102.id},
        )

        # Branch manager cannot query another branch or another branch's room_id
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    branch_id=self.branch_blr.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    room_id=self.room_blr_201.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )

        # Customer can filter by branch_id, guest_count, and booking_type (1h excludes Deluxe min_booking_hours=2)
        t_1h_out = t_in + timedelta(hours=1)
        cust_1h = self.client.get(
            self._avail_url(
                branch_id=self.branch_hyd.id,
                booking_type="hourly",
                check_in_at=t_in.isoformat(),
                check_out_at=t_1h_out.isoformat(),
            ),
            headers=self._auth(self.cust1_tok),
        )
        self.assertEqual(cust_1h.status_code, 200)
        self.assertEqual(
            [r["id"] for r in cust_1h.get_json()["available_rooms"]],
            [self.room_hyd_102.id],
        )
        self.assertEqual(cust_1h.get_json()["available_rooms"][0]["estimated_total"], 500.0)

        # guest_count=4 filters out HYD (max_occupancy 2 and 3) leaving only BLR Suite (max_occupancy=4)
        cust_4g = self.client.get(
            self._avail_url(
                guest_count=4,
                check_in_at=t_in.isoformat(),
                check_out_at=t_out.isoformat(),
            ),
            headers=self._auth(self.cust1_tok),
        )
        self.assertEqual(cust_4g.status_code, 200)
        self.assertEqual(
            [r["id"] for r in cust_4g.get_json()["available_rooms"]],
            [self.room_blr_201.id],
        )

        # Inactive branch explicitly passed returns 400
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    branch_id=self.branch_inactive.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.cust1_tok),
            ).status_code,
            400,
        )

        # Inactive room/category/out_of_service rejected on POST /api/bookings
        for bad_room, expected_status in (
            (self.room_hyd_inactive.id, 400),
            (self.room_hyd_bad_cat.id, 400),
            (self.room_inactive_branch.id, 400),
            (self.room_hyd_oos.id, 409),
            (self.room_hyd_maint.id, 409),
        ):
            r_post = self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": bad_room,
                    "booking_type": "hourly",
                    "check_in_at": t_in.isoformat(),
                    "check_out_at": t_out.isoformat(),
                },
            )
            self.assertEqual(r_post.status_code, expected_status)

    def test_mixed_hourly_full_day_overlap_timezone_equivalence_and_pending_non_blocking(self):
        # Create full-day booking on room 101 in IST (+05:30):
        # 2026-12-20 15:30+05:30 -> 2026-12-21 15:30+05:30 == 2026-12-20 10:00Z -> 2026-12-21 10:00Z
        ist = timezone(timedelta(hours=5, minutes=30))
        fd_in_ist = datetime(2026, 12, 20, 15, 30, tzinfo=ist)
        fd_out_ist = fd_in_ist + timedelta(days=1)

        b_fd = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_101.id,
                "booking_type": "full_day",
                "check_in_at": fd_in_ist.isoformat(),
                "check_out_at": fd_out_ist.isoformat(),
            },
        )
        self.assertEqual(b_fd.status_code, 201)
        fd_id = b_fd.get_json()["booking"]["id"]

        # While pending, room 101 still appears available in UTC for overlapping hourly slot
        hr_in_utc = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
        hr_out_utc = datetime(2026, 12, 20, 14, 0, tzinfo=timezone.utc)
        avail_while_pending = self.client.get(
            self._avail_url(
                room_id=self.room_hyd_101.id,
                check_in_at=hr_in_utc.isoformat(),
                check_out_at=hr_out_utc.isoformat(),
            ),
            headers=self._auth(self.cust2_tok),
        )
        self.assertEqual(avail_while_pending.status_code, 200)
        self.assertEqual(avail_while_pending.get_json()["available_count"], 1)

        # Overlapping hourly pending booking also allowed before confirmation
        b_hr = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": hr_in_utc.isoformat(),
                "check_out_at": hr_out_utc.isoformat(),
            },
        )
        self.assertEqual(b_hr.status_code, 201)
        hr_id = b_hr.get_json()["booking"]["id"]

        # Confirm full-day booking -> room 101 is now blocked for overlapping UTC & -05:00 slots
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{fd_id}/confirm",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )

        # Confirming overlapping hourly booking fails with 409
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{hr_id}/confirm",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            409,
        )

        # Availability check in UTC and -05:00 for overlapping windows excludes room 101
        est = timezone(timedelta(hours=-5))
        for q_in, q_out in (
            (hr_in_utc, hr_out_utc),  # inside full-day
            (
                datetime(2026, 12, 20, 4, 0, tzinfo=est),  # 09:00Z .. 11:00Z (partial start)
                datetime(2026, 12, 20, 6, 0, tzinfo=est),
            ),
            (
                datetime(2026, 12, 21, 9, 0, tzinfo=timezone.utc),  # 09:00Z .. 11:00Z (partial end)
                datetime(2026, 12, 21, 11, 0, tzinfo=timezone.utc),
            ),
            (
                datetime(2026, 12, 20, 8, 0, tzinfo=timezone.utc),  # enclosing full-day
                datetime(2026, 12, 21, 12, 0, tzinfo=timezone.utc),
            ),
        ):
            res = self.client.get(
                self._avail_url(
                    room_id=self.room_hyd_101.id,
                    check_in_at=q_in.isoformat(),
                    check_out_at=q_out.isoformat(),
                ),
                headers=self._auth(self.cust2_tok),
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.get_json()["available_count"], 0)

        # Exact back-to-back boundary in UTC (2026-12-21T10:00Z -> 12:00Z) IS available
        adj_in = datetime(2026, 12, 21, 10, 0, tzinfo=timezone.utc)
        adj_out = datetime(2026, 12, 21, 12, 0, tzinfo=timezone.utc)
        adj_res = self.client.get(
            self._avail_url(
                room_id=self.room_hyd_101.id,
                check_in_at=adj_in.isoformat(),
                check_out_at=adj_out.isoformat(),
            ),
            headers=self._auth(self.cust2_tok),
        )
        self.assertEqual(adj_res.status_code, 200)
        self.assertEqual(adj_res.get_json()["available_count"], 1)

    def test_cancel_no_show_and_checkout_release_availability(self):
        t_in = (datetime.now(timezone.utc) + timedelta(days=3)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        t_out = t_in + timedelta(hours=3)

        # 1) Create & confirm -> unavailable -> cancel -> available again
        b1 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": t_in.isoformat(),
                "check_out_at": t_out.isoformat(),
            },
        ).get_json()["booking"]["id"]
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/confirm", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    room_id=self.room_hyd_101.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.cust2_tok),
            ).get_json()["available_count"],
            0,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/cancel", headers=self._auth(self.cust1_tok)
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    room_id=self.room_hyd_101.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.cust2_tok),
            ).get_json()["available_count"],
            1,
        )

        # 2) Rebook & confirm -> unavailable -> mark no_show -> available again
        b2 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": t_in.isoformat(),
                "check_out_at": t_out.isoformat(),
            },
        ).get_json()["booking"]["id"]
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b2}/confirm", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b2}/no-show", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    room_id=self.room_hyd_101.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.cust1_tok),
            ).get_json()["available_count"],
            1,
        )

        # 3) Rebook, confirm, check-in -> room occupied (blocks overlap, allows future slot) -> check-out releases
        b3 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": t_in.isoformat(),
                "check_out_at": t_out.isoformat(),
            },
        ).get_json()["booking"]["id"]
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b3}/confirm", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b3}/check-in", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )
        # Overlapping slot is unavailable while checked_in
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    room_id=self.room_hyd_101.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.cust2_tok),
            ).get_json()["available_count"],
            0,
        )
        # Future non-overlapping slot on the occupied room IS available
        fut_in = t_out + timedelta(hours=1)
        fut_out = fut_in + timedelta(hours=2)
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    room_id=self.room_hyd_101.id,
                    check_in_at=fut_in.isoformat(),
                    check_out_at=fut_out.isoformat(),
                ),
                headers=self._auth(self.cust2_tok),
            ).get_json()["available_count"],
            1,
        )
        # Check-out transitions room to cleaning (blocked until housekeeping marks available)
        co_resp = self.client.patch(
            f"/api/bookings/{b3}/check-out", headers=self._auth(self.hyd_tok)
        )
        self.assertEqual(co_resp.status_code, 200)
        db.session.expire_all()
        self.assertEqual(db.session.get(Room, self.room_hyd_101.id).status, "cleaning")
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    room_id=self.room_hyd_101.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.cust2_tok),
            ).get_json()["available_count"],
            0,
        )

        # Marking cleaning complete restores room to available and releases the slot
        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{self.room_hyd_101.id}/status",
                headers=self._auth(self.hyd_tok),
                json={"status": "available"},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(
                self._avail_url(
                    room_id=self.room_hyd_101.id,
                    check_in_at=t_in.isoformat(),
                    check_out_at=t_out.isoformat(),
                ),
                headers=self._auth(self.cust2_tok),
            ).get_json()["available_count"],
            1,
        )

    def test_booking_update_overlap_prevention_and_room_deactivation_during_booking(self):
        t1_in = datetime(2026, 12, 25, 10, 0, tzinfo=timezone.utc)
        t1_out = t1_in + timedelta(hours=2)
        t2_in = t1_out + timedelta(hours=2)
        t2_out = t2_in + timedelta(hours=2)

        b1 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": t1_in.isoformat(),
                "check_out_at": t1_out.isoformat(),
            },
        ).get_json()["booking"]["id"]
        b2 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust2_tok),
            json={
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": t2_in.isoformat(),
                "check_out_at": t2_out.isoformat(),
            },
        ).get_json()["booking"]["id"]

        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/confirm", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b2}/confirm", headers=self._auth(self.hyd_tok)
            ).status_code,
            200,
        )

        # Rescheduling b2 via PUT is prohibited (400 operation_not_supported) and preserves b2's original slot & total
        for attempted_json in (
            {
                "check_in_at": (t1_in + timedelta(hours=1)).isoformat(),
                "check_out_at": (t1_out + timedelta(hours=1)).isoformat(),
            },
            {
                "check_in_at": (t2_out + timedelta(hours=1)).isoformat(),
                "check_out_at": (t2_out + timedelta(hours=4)).isoformat(),
            },
        ):
            blocked_put = self.client.put(
                f"/api/bookings/{b2}",
                headers=self._auth(self.cust2_tok),
                json=attempted_json,
            )
            self.assertEqual(blocked_put.status_code, 400)
            self.assertEqual(blocked_put.get_json()["error"], "operation_not_supported")

        b2_after = self.client.get(
            f"/api/bookings/{b2}", headers=self._auth(self.cust2_tok)
        ).get_json()["booking"]
        self.assertEqual(datetime.fromisoformat(b2_after["check_in_at"]), t2_in)
        self.assertEqual(datetime.fromisoformat(b2_after["check_out_at"]), t2_out)
        self.assertEqual(b2_after["total_amount"], 1500.0)

        # Confirmed future booking blocks room deactivation, out_of_service, and maintenance via locked Room -> Booking check
        for blocked_status in ("out_of_service", "maintenance"):
            self.assertEqual(
                self.client.patch(
                    f"/api/rooms/{self.room_hyd_101.id}/status",
                    headers=self._auth(self.hyd_tok),
                    json={"status": blocked_status},
                ).status_code,
                409,
            )
            self.assertEqual(
                self.client.put(
                    f"/api/rooms/{self.room_hyd_101.id}",
                    headers=self._auth(self.hyd_tok),
                    json={"status": blocked_status},
                ).status_code,
                409,
            )
        self.assertEqual(
            self.client.put(
                f"/api/rooms/{self.room_hyd_101.id}",
                headers=self._auth(self.hyd_tok),
                json={"is_active": False},
            ).status_code,
            409,
        )

        # Maintenance transition IS allowed when no conflicting confirmed/checked_in booking exists
        # (e.g. room_hyd_102 has only a pending booking, or after confirmed bookings are cancelled)
        self.assertEqual(
            self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_102.id,
                    "booking_type": "hourly",
                    "check_in_at": t1_in.isoformat(),
                    "check_out_at": t1_out.isoformat(),
                },
            ).status_code,
            201,
        )
        maint_ok = self.client.patch(
            f"/api/rooms/{self.room_hyd_102.id}/status",
            headers=self._auth(self.hyd_tok),
            json={"status": "maintenance", "notes": "Routine AC check"},
        )
        self.assertEqual(maint_ok.status_code, 200)
        self.assertEqual(maint_ok.get_json()["room"]["status"], "maintenance")

        # Existing checked-in room restrictions remain intact
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1}/check-in",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )
        for unsafe_status in ("available", "maintenance", "out_of_service"):
            self.assertEqual(
                self.client.patch(
                    f"/api/rooms/{self.room_hyd_101.id}/status",
                    headers=self._auth(self.hyd_tok),
                    json={"status": unsafe_status},
                ).status_code,
                409,
            )
        self.assertEqual(
            self.client.put(
                f"/api/rooms/{self.room_hyd_101.id}",
                headers=self._auth(self.hyd_tok),
                json={"is_active": False},
            ).status_code,
            409,
        )

    def test_mysql_for_update_sql_and_room_to_booking_lock_ordering(self):
        """Verify MySQL FOR UPDATE SQL compilation and strict Room -> Booking lock order.

        Note: In-memory SQLite ignores FOR UPDATE and does not prove real MySQL 8
        InnoDB multi-connection concurrency safety; multi-session contention must
        be verified against MySQL 8.
        """
        room_sql = str(
            db.select(Room)
            .where(Room.id == self.room_hyd_101.id)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        booking_sql = str(
            db.select(Booking)
            .where(Booking.id == 1)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        self.assertIn("FOR UPDATE", room_sql)
        self.assertIn("FOR UPDATE", booking_sql)

        # Verify range availability & consistency queries emit ZERO FOR UPDATE SQL even if lock_rows=True
        executed_sql = []

        def _capture_sql(conn, cursor, statement, parameters, context, executemany):
            executed_sql.append(statement)

        event.listen(db.engine, "before_cursor_execute", _capture_sql)
        try:
            avail_svc.has_overlapping_blocking_booking(
                self.room_hyd_101.id,
                datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc),
                datetime(2026, 12, 28, 12, 0, tzinfo=timezone.utc),
                lock_rows=True,
            )
            avail_svc.validate_room_booking_consistency(
                self.room_hyd_101.id,
                "available",
                True,
                lock_rows=True,
            )
        finally:
            event.remove(db.engine, "before_cursor_execute", _capture_sql)

        self.assertTrue(len(executed_sql) >= 3)
        for sql in executed_sql:
            self.assertNotIn("FOR UPDATE", sql.upper())

        call_order = []
        orig_lock_room = avail_svc.lock_room_for_update
        orig_overlap = avail_svc.has_overlapping_blocking_booking
        orig_consistency = avail_svc.validate_room_booking_consistency

        def tracked_lock_room(room_id):
            call_order.append(("lock_room", room_id))
            return orig_lock_room(room_id)

        def tracked_overlap(room_id, check_in_at, check_out_at, **kwargs):
            call_order.append(("check_overlap", room_id, kwargs.get("lock_rows")))
            return orig_overlap(room_id, check_in_at, check_out_at, **kwargs)

        def tracked_consistency(room_id, target_status, target_is_active, **kwargs):
            call_order.append(("check_consistency", room_id, kwargs.get("lock_rows")))
            return orig_consistency(room_id, target_status, target_is_active, **kwargs)

        t_in = datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc)
        t_out = t_in + timedelta(hours=2)

        with (
            patch("app.routes.bookings.lock_room_for_update", side_effect=tracked_lock_room),
            patch("app.services.availability.lock_room_for_update", side_effect=tracked_lock_room),
            patch(
                "app.services.availability.has_overlapping_blocking_booking",
                side_effect=tracked_overlap,
            ),
            patch(
                "app.routes.rooms.lock_room_for_update",
                side_effect=tracked_lock_room,
            ),
            patch(
                "app.routes.rooms.validate_room_booking_consistency",
                side_effect=tracked_consistency,
            ),
        ):
            # 1) POST /api/bookings locks Room first, then checks overlapping Booking rows with lock_rows=False
            call_order.clear()
            c_resp = self.client.post(
                "/api/bookings",
                headers=self._auth(self.cust1_tok),
                json={
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": t_in.isoformat(),
                    "check_out_at": t_out.isoformat(),
                },
            )
            self.assertEqual(c_resp.status_code, 201)
            self.assertEqual(
                call_order,
                [
                    ("lock_room", self.room_hyd_101.id),
                    ("check_overlap", self.room_hyd_101.id, False),
                ],
            )
            booking_id = c_resp.get_json()["booking"]["id"]

            # 2) PATCH /confirm locks Room -> Booking, then checks overlap with lock_rows=False
            call_order.clear()
            conf_resp = self.client.patch(
                f"/api/bookings/{booking_id}/confirm",
                headers=self._auth(self.hyd_tok),
            )
            self.assertEqual(conf_resp.status_code, 200)
            self.assertEqual(
                call_order,
                [
                    ("lock_room", self.room_hyd_101.id),
                    ("check_overlap", self.room_hyd_101.id, False),
                ],
            )

            # 3) PATCH /api/rooms/<id>/status locks Room first, then checks Booking consistency with lock_rows=False
            call_order.clear()
            room_patch = self.client.patch(
                f"/api/rooms/{self.room_hyd_101.id}/status",
                headers=self._auth(self.hyd_tok),
                json={"status": "out_of_service"},
            )
            self.assertEqual(room_patch.status_code, 409)
            self.assertEqual(
                call_order,
                [
                    ("lock_room", self.room_hyd_101.id),
                    ("check_consistency", self.room_hyd_101.id, False),
                ],
            )

    def test_availability_respects_ac_filter_and_room_overrides_over_category_defaults(self):
        # room_hyd_101 (Deluxe: base 750/4500, max_occ=3, min_hours=2) overridden to Non-AC, 950/5500, min=3, occ=5
        self.room_hyd_101.is_ac = False
        self.room_hyd_101.amenities = ["Wi-Fi", "Balcony"]
        self.room_hyd_101.hourly_rate = Decimal("950.00")
        self.room_hyd_101.full_day_rate = Decimal("5500.00")
        self.room_hyd_101.min_booking_hours = 3
        self.room_hyd_101.max_occupancy = 5
        # room_hyd_102 (Standard: base 500/3000, max_occ=2, min_hours=1) stays AC and inherits category
        db.session.commit()

        t_in = datetime(2026, 12, 29, 9, 0, tzinfo=timezone.utc)

        # is_ac filter separates Non-AC room_hyd_101 and AC room_hyd_102
        ac_resp = self.client.get(
            self._avail_url(
                branch_id=self.branch_hyd.id,
                is_ac="true",
                check_in_at=t_in.isoformat(),
                check_out_at=(t_in + timedelta(hours=3)).isoformat(),
            ),
            headers=self._auth(self.cust1_tok),
        )
        self.assertEqual(ac_resp.status_code, 200)
        self.assertEqual([r["id"] for r in ac_resp.get_json()["available_rooms"]], [self.room_hyd_102.id])

        # 2h hourly search excludes room_hyd_101 (min_booking_hours override = 3)
        two_hr = self.client.get(
            self._avail_url(
                branch_id=self.branch_hyd.id,
                booking_type="hourly",
                check_in_at=t_in.isoformat(),
                check_out_at=(t_in + timedelta(hours=2)).isoformat(),
            ),
            headers=self._auth(self.cust1_tok),
        )
        self.assertEqual([r["id"] for r in two_hr.get_json()["available_rooms"]], [self.room_hyd_102.id])

        # 3h hourly search with guest_count=4 finds room_hyd_101 (max_occupancy override = 5) with 950/hr rate
        three_hr = self.client.get(
            self._avail_url(
                branch_id=self.branch_hyd.id,
                booking_type="hourly",
                guest_count=4,
                check_in_at=t_in.isoformat(),
                check_out_at=(t_in + timedelta(hours=3)).isoformat(),
            ),
            headers=self._auth(self.cust1_tok),
        )
        rooms = three_hr.get_json()["available_rooms"]
        self.assertEqual(len(rooms), 1)
        self.assertEqual(rooms[0]["id"], self.room_hyd_101.id)
        self.assertEqual(rooms[0]["unit_rate"], 950.0)
        self.assertEqual(rooms[0]["estimated_total"], 2850.0)

        # Full-day override rate (5500/day)
        full_day = self.client.get(
            self._avail_url(
                room_id=self.room_hyd_101.id,
                booking_type="full_day",
                check_in_at=t_in.isoformat(),
                check_out_at=(t_in + timedelta(days=2)).isoformat(),
            ),
            headers=self._auth(self.cust1_tok),
        ).get_json()["available_rooms"]
        self.assertEqual(full_day[0]["unit_rate"], 5500.0)
        self.assertEqual(full_day[0]["estimated_total"], 11000.0)

        # Operational status 'available' still blocked by overlapping confirmed booking
        confirmed = Booking(
            booking_reference="HGR-OVL-OVERRIDE-1",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_101.id,
            user_id=self.cust_1.id,
            booking_type="hourly",
            status="confirmed",
            check_in_at=t_in,
            check_out_at=t_in + timedelta(hours=3),
            guest_count=2,
            duration_units=3,
            unit_rate=Decimal("950.00"),
            total_amount=Decimal("2850.00"),
        )
        db.session.add(confirmed)
        db.session.commit()

        blocked = self.client.get(
            self._avail_url(
                room_id=self.room_hyd_101.id,
                booking_type="hourly",
                check_in_at=t_in.isoformat(),
                check_out_at=(t_in + timedelta(hours=3)).isoformat(),
            ),
            headers=self._auth(self.cust1_tok),
        ).get_json()
        self.assertEqual(blocked["available_count"], 0)

    def test_cleaning_rooms_excluded_from_availability_and_bookings(self):
        self.room_hyd_102.status = "cleaning"
        db.session.commit()

        t_in = datetime(2026, 12, 30, 10, 0, tzinfo=timezone.utc)
        t_out = t_in + timedelta(hours=2)

        # Direct availability search for the cleaning room returns 0
        avail = self.client.get(
            self._avail_url(
                room_id=self.room_hyd_102.id,
                booking_type="hourly",
                check_in_at=t_in.isoformat(),
                check_out_at=t_out.isoformat(),
            ),
            headers=self._auth(self.cust1_tok),
        ).get_json()
        self.assertEqual(avail["available_count"], 0)

        # Public availability also excludes cleaning room
        pub_query = urlencode(
            {
                "room_id": self.room_hyd_102.id,
                "booking_type": "hourly",
                "check_in_at": t_in.isoformat(),
                "check_out_at": t_out.isoformat(),
            }
        )
        pub_resp = self.client.get(f"/api/public/availability?{pub_query}")
        self.assertEqual(pub_resp.status_code, 200)
        self.assertEqual(pub_resp.get_json()["available_count"], 0)

        # Booking creation on a cleaning room fails with 409 room_unavailable
        bk_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.cust1_tok),
            json={
                "room_id": self.room_hyd_102.id,
                "booking_type": "hourly",
                "check_in_at": t_in.isoformat(),
                "check_out_at": t_out.isoformat(),
            },
        )
        self.assertEqual(bk_resp.status_code, 409)
        self.assertEqual(bk_resp.get_json()["error"], "room_unavailable")

    def test_compute_duration_and_pricing_override_and_default_compatibility(self):
        # room_hyd_101 inherits Deluxe rates (750/hr, 4500/day, min_booking_hours=2)
        t_in = datetime(2026, 12, 31, 10, 0, tzinfo=timezone.utc)

        # Default 4-argument call uses room's current effective rates
        units, rate, total, err = avail_svc.compute_duration_and_pricing(
            "hourly", t_in, t_in + timedelta(hours=3), self.room_hyd_101
        )
        self.assertIsNone(err)
        self.assertEqual((units, rate, total), (3, Decimal("750.00"), Decimal("2250.00")))

        # Override preserves historical unit rate while still validating duration & total precision
        units_ov, rate_ov, total_ov, err_ov = avail_svc.compute_duration_and_pricing(
            "hourly",
            t_in,
            t_in + timedelta(hours=4),
            self.room_hyd_101,
            unit_rate_override=Decimal("600"),
        )
        self.assertIsNone(err_ov)
        self.assertEqual((units_ov, rate_ov, total_ov), (4, Decimal("600.00"), Decimal("2400.00")))

        # Full-day override with whole-day validation and MAX_CURRENCY_AMOUNT enforcement
        fd_units, fd_rate, fd_total, fd_err = avail_svc.compute_duration_and_pricing(
            "full_day",
            t_in,
            t_in + timedelta(days=2),
            self.room_hyd_101,
            unit_rate_override=Decimal("4000.00"),
        )
        self.assertIsNone(fd_err)
        self.assertEqual((fd_units, fd_rate, fd_total), (2, Decimal("4000.00"), Decimal("8000.00")))

        _, _, _, min_err = avail_svc.compute_duration_and_pricing(
            "hourly",
            t_in,
            t_in + timedelta(hours=1),
            self.room_hyd_101,
            unit_rate_override=Decimal("600.00"),
        )
        self.assertIsNotNone(min_err)

        _, _, _, max_err = avail_svc.compute_duration_and_pricing(
            "full_day",
            t_in,
            t_in + timedelta(days=2),
            self.room_hyd_101,
            unit_rate_override=Decimal("50000000.00"),
        )
        self.assertIsNotNone(max_err)

    def test_compute_duration_and_pricing_rejects_unconfigured_pricing_without_zero_fallback(self):
        unpriced_cat = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Temp Unpriced",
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
            room_number="190",
            status="available",
            is_active=True,
        )
        db.session.add(unpriced_room)
        db.session.commit()

        t_in = datetime(2026, 12, 31, 10, 0, tzinfo=timezone.utc)
        for btype, t_out in (
            ("hourly", t_in + timedelta(hours=2)),
            ("full_day", t_in + timedelta(days=1)),
        ):
            units, rate, total, err_resp = avail_svc.compute_duration_and_pricing(
                btype, t_in, t_out, unpriced_room
            )
            self.assertIsNone(units)
            self.assertIsNone(rate)
            self.assertIsNone(total)
            self.assertIsNotNone(err_resp)
            resp, status = err_resp
            self.assertEqual(status, 400)
            self.assertEqual(resp.get_json()["error"], "pricing_not_configured")

        # Setting only hourly override allows hourly pricing while still rejecting full_day
        unpriced_room.hourly_rate = Decimal("550.00")
        db.session.commit()
        units, rate, total, err_resp = avail_svc.compute_duration_and_pricing(
            "hourly", t_in, t_in + timedelta(hours=2), unpriced_room
        )
        self.assertIsNone(err_resp)
        self.assertEqual((units, rate, total), (2, Decimal("550.00"), Decimal("1100.00")))

        _, _, _, fd_err = avail_svc.compute_duration_and_pricing(
            "full_day", t_in, t_in + timedelta(days=1), unpriced_room
        )
        self.assertEqual(fd_err[1], 400)
        self.assertEqual(fd_err[0].get_json()["error"], "pricing_not_configured")


if __name__ == "__main__":
    unittest.main(verbosity=2)
