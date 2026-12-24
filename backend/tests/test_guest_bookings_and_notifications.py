import sys
import tempfile
import threading
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import event
from sqlalchemy.dialects import mysql
from sqlalchemy.engine import Engine
from sqlalchemy.exc import SQLAlchemyError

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
    Payment,
    Room,
    RoomCategory,
    User,
)
from app.services import availability as avail_svc
from app.services.booking_service import cancel_expired_unpaid_bookings


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestGuestBookingsAndNotifications(unittest.TestCase):
    """Comprehensive tests for Stage 5B.2B guest bookings, tokens, concurrency, and notifications."""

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
            name="HotelHGrand Vanasthalipuram",
            code="HGR-HYD-01",
            address="Main Road",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001001",
            is_active=True,
        )
        self.branch_lbn = Branch(
            name="HotelHGrand LB Nagar",
            code="HGR-HYD-02",
            address="Ring Road",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001002",
            is_active=True,
        )
        db.session.add_all([self.branch_hyd, self.branch_lbn])
        db.session.flush()

        self.cat_hyd_priced = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Deluxe",
            base_hourly_rate=Decimal("750.00"),
            base_full_day_rate=Decimal("4500.00"),
            max_occupancy=3,
            min_booking_hours=2,
            is_active=True,
        )
        self.cat_hyd_unpriced = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="Standard",
            base_hourly_rate=None,
            base_full_day_rate=None,
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        self.cat_lbn_priced = RoomCategory(
            branch_id=self.branch_lbn.id,
            name="Executive",
            base_hourly_rate=Decimal("900.00"),
            base_full_day_rate=Decimal("5200.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add_all([self.cat_hyd_priced, self.cat_hyd_unpriced, self.cat_lbn_priced])
        db.session.flush()

        self.room_hyd_101 = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_priced.id,
            room_number="101",
            floor=1,
            status="available",
            is_active=True,
        )
        self.room_hyd_unpriced = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_unpriced.id,
            room_number="102",
            floor=1,
            status="available",
            is_active=True,
        )
        self.room_hyd_inactive = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_priced.id,
            room_number="103",
            floor=1,
            status="available",
            is_active=False,
        )
        self.room_hyd_cleaning = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_priced.id,
            room_number="104",
            floor=1,
            status="cleaning",
            is_active=True,
        )
        self.room_lbn_201 = Room(
            branch_id=self.branch_lbn.id,
            category_id=self.cat_lbn_priced.id,
            room_number="201",
            floor=2,
            status="available",
            is_active=True,
        )
        db.session.add_all(
            [
                self.room_hyd_101,
                self.room_hyd_unpriced,
                self.room_hyd_inactive,
                self.room_hyd_cleaning,
                self.room_lbn_201,
            ]
        )
        db.session.flush()

        self.owner = self._create_user("Srikanth Owner", "owner@hotelhgrand.in", "owner")
        self.hyd_mgr = self._create_user(
            "HYD Manager",
            "hyd@hotelhgrand.in",
            "branch_manager",
            branch_id=self.branch_hyd.id,
            phone="+91-40-40001001",
        )
        self.lbn_mgr = self._create_user(
            "LBN Manager",
            "lbn@hotelhgrand.in",
            "branch_manager",
            branch_id=self.branch_lbn.id,
            phone="+91-40-40001002",
        )
        self.reg_cust = self._create_user(
            "Registered Customer",
            "registered.cust@example.com",
            "customer",
            phone="+91-9111100001",
        )

        self.owner_tok = self._login("owner@hotelhgrand.in")
        self.hyd_tok = self._login("hyd@hotelhgrand.in")
        self.lbn_tok = self._login("lbn@hotelhgrand.in")
        self.cust_tok = self._login("registered.cust@example.com")

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _create_user(self, full_name: str, email: str, role: str, branch_id=None, phone=None, is_active=True):
        user = User(
            full_name=full_name,
            email=email,
            phone=phone,
            role=role,
            branch_id=branch_id,
            is_active=is_active,
        )
        user.set_password("StrongPassword!123")
        db.session.add(user)
        db.session.commit()
        return user

    def _login(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": "StrongPassword!123"},
        )
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()["access_token"]

    def _auth(self, token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    def test_successful_guest_booking_and_non_overlapping_slot_reuse(self):
        # 1. Create confirmed online guest booking via ISO schedule without JWT
        ci_1 = (datetime.now(timezone.utc) + timedelta(days=3)).replace(
            hour=4, minute=30, second=0, microsecond=0
        )  # 10:00 IST
        co_1 = ci_1 + timedelta(hours=3)  # 13:00 IST
        booking_date_ist = (ci_1 + timedelta(hours=5, minutes=30)).date().isoformat()
        resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "  Aarav Sharma  ",
                "email": "  Aarav.Sharma@Example.com ",
                "phone": "+91 98765 43210",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_1.isoformat(),
                "check_out_at": co_1.isoformat(),
                "guest_count": 2,
                "special_requests": "Early arrival near lift",
                "total_amount": 1.00,  # tampered amount ignored; server calculates 3 * 750 = 2250
            },
        )
        self.assertEqual(resp.status_code, 201)
        data = resp.get_json()
        booking = data["booking"]
        self.assertEqual(booking["status"], "confirmed")
        self.assertEqual(booking["booking_source"], "online")
        self.assertEqual(booking["booking_type"], "hourly")
        self.assertEqual(booking["duration_units"], 3)
        self.assertEqual(booking["unit_rate"], 750.0)
        self.assertEqual(booking["total_amount"], 2250.0)
        self.assertEqual(booking["payment_status"], "unpaid")
        self.assertEqual(booking["paid_amount"], 0.0)
        self.assertEqual(booking["outstanding_balance"], 2250.0)
        self.assertEqual(booking["guest"]["full_name"], "Aarav Sharma")
        self.assertEqual(booking["guest"]["email"], "aarav.sharma@example.com")
        self.assertEqual(booking["guest"]["phone"], "+919876543210")
        self.assertNotIn("user_id", booking)
        self.assertIn("guest_token", data)
        self.assertIn("guest_token_expires_at", data)

        # Zero payment records fabricated
        self.assertEqual(
            db.session.execute(db.select(db.func.count()).select_from(Payment)).scalar_one(),
            0,
        )

        # Created customer is passwordless and cannot log in via /api/auth/login
        stored_customer = db.session.execute(
            db.select(User).where(User.email == "aarav.sharma@example.com")
        ).scalar_one()
        self.assertEqual(stored_customer.role, "customer")
        self.assertIsNone(stored_customer.password_hash)
        login_attempt = self.client.post(
            "/api/auth/login",
            json={"email": "aarav.sharma@example.com", "password": "AnyPassword1!"},
        )
        self.assertEqual(login_attempt.status_code, 401)

        # Room operational status MUST stay 'available' (not mutated to a generic 'booked' state)
        db.session.refresh(self.room_hyd_101)
        self.assertEqual(self.room_hyd_101.status, "available")

        # 2. Overlapping booking must be rejected with 409 and leave no notification/booking
        overlap_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Neha Verma",
                "email": "neha.verma@example.com",
                "phone": "+91 98888 77777",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": (ci_1 + timedelta(hours=1)).isoformat(),
                "check_out_at": (co_1 + timedelta(hours=1)).isoformat(),
            },
        )
        self.assertEqual(overlap_resp.status_code, 409)
        self.assertEqual(overlap_resp.get_json()["error"], "booking_conflict")
        self.assertIsNone(
            db.session.execute(
                db.select(User).where(User.email == "neha.verma@example.com")
            ).scalar_one_or_none()
        )

        # 3. Non-overlapping slot on SAME room using booking_date + start_time + duration succeeds
        non_overlap_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Neha Verma",
                "email": "neha.verma@example.com",
                "phone": "+91 98888 77777",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "booking_date": booking_date_ist,
                "start_time": "14:00",  # 14:00 IST -> 16:00 IST (does not overlap 10:00-13:00 IST)
                "duration": 2,
                "guest_count": 1,
            },
        )
        self.assertEqual(non_overlap_resp.status_code, 201)
        second_bk = non_overlap_resp.get_json()["booking"]
        self.assertEqual(second_bk["status"], "confirmed")
        self.assertEqual(second_bk["duration_units"], 2)
        self.assertEqual(second_bk["total_amount"], 1500.0)

        # Two notifications exist (one per confirmed online booking)
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count()).select_from(DashboardNotification)
            ).scalar_one(),
            2,
        )

    def test_guest_booking_validation_room_branch_pricing_and_source_boundaries(self):
        # Test validation boundaries independently of rate limits (rate limits have a dedicated test)
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_ENABLED"] = False
        ci_dt = (datetime.now(timezone.utc) + timedelta(days=4)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        ci = ci_dt.isoformat()
        co = (ci_dt + timedelta(hours=2)).isoformat()
        base = {
            "full_name": "Guest Tester",
            "email": "tester@example.com",
            "phone": "+91 98765 00001",
            "branch_id": self.branch_hyd.id,
            "room_id": self.room_hyd_101.id,
            "booking_type": "hourly",
            "check_in_at": ci,
            "check_out_at": co,
            "guest_count": 1,
        }

        # Missing required guest fields
        for field in ("full_name", "email", "phone"):
            bad = {k: v for k, v in base.items() if k != field}
            res = self.client.post("/api/public/bookings", json=bad)
            self.assertEqual(res.status_code, 400)
            self.assertEqual(res.get_json()["error"], "validation_error")

        # Invalid email & phone
        res_email = self.client.post("/api/public/bookings", json={**base, "email": "bad-email"})
        self.assertEqual(res_email.status_code, 400)
        res_phone = self.client.post("/api/public/bookings", json={**base, "phone": "123"})
        self.assertEqual(res_phone.status_code, 400)

        # Invalid branch or room
        self.assertEqual(
            self.client.post("/api/public/bookings", json={**base, "branch_id": 9999}).status_code,
            404,
        )
        self.assertEqual(
            self.client.post("/api/public/bookings", json={**base, "room_id": 9999}).status_code,
            404,
        )

        # Room belonging to another branch
        mismatch = self.client.post(
            "/api/public/bookings",
            json={**base, "branch_id": self.branch_hyd.id, "room_id": self.room_lbn_201.id},
        )
        self.assertEqual(mismatch.status_code, 400)
        self.assertEqual(mismatch.get_json()["error"], "branch_mismatch")

        # Inactive room & operational non-bookable status
        inactive_res = self.client.post(
            "/api/public/bookings",
            json={**base, "room_id": self.room_hyd_inactive.id},
        )
        self.assertEqual(inactive_res.status_code, 400)
        self.assertEqual(inactive_res.get_json()["error"], "room_inactive")

        cleaning_res = self.client.post(
            "/api/public/bookings",
            json={**base, "room_id": self.room_hyd_cleaning.id},
        )
        self.assertEqual(cleaning_res.status_code, 409)
        self.assertEqual(cleaning_res.get_json()["error"], "room_unavailable")

        # Unconfigured NULL pricing rejected with 400 pricing_not_configured (never treated as 0)
        unpriced_res = self.client.post(
            "/api/public/bookings",
            json={**base, "room_id": self.room_hyd_unpriced.id},
        )
        self.assertEqual(unpriced_res.status_code, 400)
        self.assertEqual(unpriced_res.get_json()["error"], "pricing_not_configured")

        # Non-online booking_source rejected cleanly
        walk_in_attempt = self.client.post(
            "/api/public/bookings",
            json={**base, "booking_source": "walk_in"},
        )
        self.assertEqual(walk_in_attempt.status_code, 403)

        # Zero bookings or notifications persisted by any rejected check above
        self.assertEqual(
            db.session.execute(db.select(db.func.count()).select_from(Booking)).scalar_one(),
            0,
        )
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count()).select_from(DashboardNotification)
            ).scalar_one(),
            0,
        )

    def test_guest_customer_resolution_reuse_collisions_and_staff_rejection(self):
        base_day = (datetime.now(timezone.utc) + timedelta(days=5)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        ci_1 = base_day
        co_1 = ci_1 + timedelta(hours=2)
        ci_2 = base_day.replace(hour=14)
        co_2 = ci_2 + timedelta(hours=2)
        expected_error_message = (
            "Unable to proceed with the provided contact details. "
            "Please verify your name, email address, and phone number or contact the hotel front desk."
        )

        # 1. Existing passwordless guest matching both email + phone reuses User without overwriting User.full_name
        passwordless_guest = User(
            full_name="Repeat Walk-In Guest",
            email="repeat.walkin@example.com",
            phone="+91-9111100088",
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        db.session.add(passwordless_guest)
        db.session.commit()

        reuse_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Repeat Guest Updated Name",
                "email": "REPEAT.WALKIN@EXAMPLE.COM",
                "phone": "+91-9111100088",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_1.isoformat(),
                "check_out_at": co_1.isoformat(),
            },
        )
        self.assertEqual(reuse_resp.status_code, 201)
        reused_bk = reuse_resp.get_json()["booking"]
        self.assertEqual(reused_bk["guest"]["full_name"], "Repeat Guest Updated Name")

        db.session.refresh(passwordless_guest)
        self.assertEqual(passwordless_guest.full_name, "Repeat Walk-In Guest")
        persisted_bk = db.session.get(Booking, reused_bk["id"])
        self.assertEqual(persisted_bk.user_id, passwordless_guest.id)
        self.assertEqual(persisted_bk.guest_name, "Repeat Guest Updated Name")

        # Prepare additional accounts to verify uniform non-enumerating responses
        other_cust = User(
            full_name="Other Guest",
            email="other.cust@example.com",
            phone="+91-9222200002",
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        inactive_cust = self._create_user(
            "Inactive Guest",
            "inactive.cust@example.com",
            "customer",
            phone="+91-9333300003",
            is_active=False,
        )
        db.session.add(other_cust)
        db.session.commit()

        conflict_cases = [
            # Password-protected customer account (MUST still be rejected)
            (
                "password_protected_customer_match",
                "registered.cust@example.com",
                "+91-9111100001",
            ),
            # Staff account emails (owner and branch manager)
            (
                "staff_account_match",
                "owner@hotelhgrand.in",
                "+91-9777700001",
            ),
            (
                "staff_account_match",
                "hyd@hotelhgrand.in",
                "+91-40-40001001",
            ),
            # Inactive customer account
            (
                "inactive_account_match",
                inactive_cust.email,
                inactive_cust.phone,
            ),
        ]

        responses_seen = []
        with self.assertLogs(self.app.logger, level="WARNING") as log_ctx:
            for idx, (expected_reason, test_email, test_phone) in enumerate(conflict_cases):
                res = self.client.post(
                    "/api/public/bookings",
                    json={
                        "full_name": f"Conflict Probe {idx}",
                        "email": test_email,
                        "phone": test_phone,
                        "branch_id": self.branch_hyd.id,
                        "room_id": self.room_hyd_101.id,
                        "booking_type": "hourly",
                        "check_in_at": ci_2.isoformat(),
                        "check_out_at": co_2.isoformat(),
                    },
                )
                self.assertEqual(res.status_code, 409)
                body = res.get_json()
                self.assertEqual(body["error"], "guest_contact_unavailable")
                self.assertEqual(body["message"], expected_error_message)
                responses_seen.append((res.status_code, body))

        # Every public response is bit-for-bit identical (zero enumeration) while logs record reason without PII
        self.assertEqual(len(set(str(item) for item in responses_seen)), 1)
        joined_logs = "\n".join(log_ctx.output)
        for reason, pii_email, pii_phone in conflict_cases:
            self.assertIn(f"reason={reason}", joined_logs)
            self.assertNotIn(pii_email.lower(), joined_logs.lower())
            self.assertNotIn(pii_phone, joined_logs)

        # Confirm zero bookings attached to password-protected self.reg_cust
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count())
                .select_from(Booking)
                .where(Booking.user_id == self.reg_cust.id)
            ).scalar_one(),
            0,
        )

    def test_concurrency_locking_order_interleaved_race_and_rollback(self):
        # 1. Verify MySQL FOR UPDATE compilation on Room & Booking PK locks and zero FOR UPDATE on range overlap
        room_sql = str(
            db.select(Room)
            .where(Room.id == self.room_hyd_101.id)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        booking_pk_sql = str(
            db.select(Booking)
            .where(Booking.id == 1)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        self.assertIn("FOR UPDATE", room_sql)
        self.assertIn("FOR UPDATE", booking_pk_sql)

        ci = datetime(2026, 12, 24, 10, 0, tzinfo=timezone.utc)
        co = ci + timedelta(hours=2)

        # 2. Verify Room -> Booking lock call order on public guest booking and interleaved conflict race
        call_order = []
        orig_lock_room = avail_svc.lock_room_for_update
        orig_overlap = avail_svc.has_overlapping_blocking_booking

        def tracked_lock_and_race(room_id):
            call_order.append(("lock_room", room_id))
            room = orig_lock_room(room_id)
            return room

        def tracked_overlap(room_id, c_in, c_out, **kwargs):
            call_order.append(("check_overlap", room_id, kwargs.get("lock_rows")))
            return orig_overlap(room_id, c_in, c_out, **kwargs)

        with (
            patch("app.services.availability.lock_room_for_update", side_effect=tracked_lock_and_race),
            patch("app.services.availability.has_overlapping_blocking_booking", side_effect=tracked_overlap),
        ):
            ok = self.client.post(
                "/api/public/bookings",
                json={
                    "full_name": "First Guest",
                    "email": "first.race@example.com",
                    "phone": "+91-9444400001",
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": ci.isoformat(),
                    "check_out_at": co.isoformat(),
                },
            )
        self.assertEqual(ok.status_code, 201)
        self.assertEqual(
            call_order,
            [
                ("lock_room", self.room_hyd_101.id),
                ("check_overlap", self.room_hyd_101.id, False),
            ],
        )

        # Simulate concurrent winning transaction committing right before our availability check inside lock_room
        def simulate_winning_race_during_lock(room_id):
            winning_user = User(
                full_name="Concurrent Winner",
                email="winner.race@example.com",
                phone="+91-9444400002",
                role="customer",
                branch_id=None,
                password_hash=None,
                is_active=True,
            )
            db.session.add(winning_user)
            db.session.flush()
            winning_booking = Booking(
                booking_reference="HGR-RACE-WIN01",
                branch_id=self.branch_hyd.id,
                room_id=self.room_hyd_101.id,
                user_id=winning_user.id,
                booking_type="hourly",
                booking_source="online",
                status="confirmed",
                check_in_at=ci + timedelta(hours=3),
                check_out_at=co + timedelta(hours=3),
                guest_count=1,
                duration_units=2,
                unit_rate=Decimal("750.00"),
                total_amount=Decimal("1500.00"),
            )
            db.session.add(winning_booking)
            db.session.commit()
            return orig_lock_room(room_id)

        with patch(
            "app.services.availability.lock_room_for_update",
            side_effect=simulate_winning_race_during_lock,
        ):
            loser = self.client.post(
                "/api/public/bookings",
                json={
                    "full_name": "Concurrent Loser",
                    "email": "loser.race@example.com",
                    "phone": "+91-9444400003",
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": (ci + timedelta(hours=3)).isoformat(),
                    "check_out_at": (co + timedelta(hours=3)).isoformat(),
                },
            )
        self.assertEqual(loser.status_code, 409)
        self.assertEqual(loser.get_json()["error"], "booking_conflict")
        self.assertIsNone(
            db.session.execute(
                db.select(User).where(User.email == "loser.race@example.com")
            ).scalar_one_or_none()
        )

        # 3. Transaction rollback test: failure during notification build rolls back booking + customer
        with patch(
            "app.services.booking_service.build_confirmed_booking_notification",
            side_effect=SQLAlchemyError("Simulated DB notification write failure"),
        ):
            fail_resp = self.client.post(
                "/api/public/bookings",
                json={
                    "full_name": "Rollback Guest",
                    "email": "rollback.guest@example.com",
                    "phone": "+91-9444400009",
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": (ci + timedelta(days=1)).isoformat(),
                    "check_out_at": (co + timedelta(days=1)).isoformat(),
                },
            )
        self.assertEqual(fail_resp.status_code, 503)
        self.assertIsNone(
            db.session.execute(
                db.select(User).where(User.email == "rollback.guest@example.com")
            ).scalar_one_or_none()
        )
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count()).select_from(Booking)
            ).scalar_one(),
            2,  # only First Guest and Concurrent Winner
        )
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count()).select_from(DashboardNotification)
            ).scalar_one(),
            1,  # only First Guest
        )

        # 4. Offline walk-in creation and public guest creation conflict identically on overlapping confirmed slots
        walkin_conflict = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.reg_cust.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
            },
        )
        self.assertEqual(walkin_conflict.status_code, 409)

    def test_guest_access_token_scope_expiry_query_rejection_and_safe_cancel(self):
        ci_1 = datetime(2026, 12, 26, 10, 0, tzinfo=timezone.utc)
        co_1 = ci_1 + timedelta(hours=2)
        ci_2 = datetime(2026, 12, 27, 10, 0, tzinfo=timezone.utc)
        co_2 = ci_2 + timedelta(hours=2)

        resp1 = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Guest One",
                "email": "guest.one@example.com",
                "phone": "+91-9555500001",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_1.isoformat(),
                "check_out_at": co_1.isoformat(),
            },
        )
        self.assertEqual(resp1.status_code, 201)
        data1 = resp1.get_json()
        ref1 = data1["booking"]["booking_reference"]
        tok1 = data1["guest_token"]

        resp2 = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Guest Two",
                "email": "guest.two@example.com",
                "phone": "+91-9555500002",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "hourly",
                "check_in_at": ci_2.isoformat(),
                "check_out_at": co_2.isoformat(),
            },
        )
        self.assertEqual(resp2.status_code, 201)
        ref2 = resp2.get_json()["booking"]["booking_reference"]

        # Valid token succeeds via header and exposes zero internal secrets/user_id
        read_ok = self.client.get(
            f"/api/public/bookings/{ref1}",
            headers={"X-Guest-Token": tok1},
        )
        self.assertEqual(read_ok.status_code, 200)
        read_bk = read_ok.get_json()["booking"]
        self.assertEqual(read_bk["booking_reference"], ref1)
        self.assertEqual(read_bk["guest"]["email"], "guest.one@example.com")
        self.assertNotIn("user_id", read_bk)
        self.assertNotIn("password_hash", str(read_bk))

        # Missing token rejected with 401
        no_tok = self.client.get(f"/api/public/bookings/{ref1}")
        self.assertEqual(no_tok.status_code, 401)
        self.assertEqual(no_tok.get_json()["error"], "guest_token_required")

        # Query param token strictly rejected with 400
        query_tok = self.client.get(f"/api/public/bookings/{ref1}?guest_token={tok1}")
        self.assertEqual(query_tok.status_code, 400)

        # Invalid/tampered token & regular customer JWT rejected cleanly
        bad_tok = self.client.get(
            f"/api/public/bookings/{ref1}",
            headers={"X-Guest-Token": f"{tok1}tampered"},
        )
        self.assertEqual(bad_tok.status_code, 401)
        self.assertEqual(bad_tok.get_json()["error"], "invalid_guest_token")

        jwt_as_guest = self.client.get(
            f"/api/public/bookings/{ref1}",
            headers={"X-Guest-Token": self.cust_tok},
        )
        self.assertEqual(jwt_as_guest.status_code, 401)

        # Guest token CANNOT be used as Bearer JWT for protected APIs
        guest_as_jwt = self.client.get(
            "/api/bookings",
            headers={"Authorization": f"Bearer {tok1}"},
        )
        self.assertIn(guest_as_jwt.status_code, (401, 422))

        guest_as_notif_jwt = self.client.get(
            "/api/notifications",
            headers={"Authorization": f"Bearer {tok1}"},
        )
        self.assertIn(guest_as_notif_jwt.status_code, (401, 422))

        # Token scoped to Booking 1 cannot read or cancel Booking 2 (or arbitrary ref)
        cross_read = self.client.get(
            f"/api/public/bookings/{ref2}",
            headers={"X-Guest-Token": tok1},
        )
        self.assertEqual(cross_read.status_code, 403)
        cross_cancel = self.client.patch(
            f"/api/public/bookings/{ref2}/cancel",
            headers={"X-Guest-Token": tok1},
        )
        self.assertEqual(cross_cancel.status_code, 403)

        # Expired token rejected with 401 guest_token_expired
        self.app.config["GUEST_BOOKING_TOKEN_MAX_AGE_SECONDS"] = 1
        exp_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Expiring Guest",
                "email": "expiring.guest@example.com",
                "phone": "+91-9555500099",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "hourly",
                "check_in_at": (ci_2 + timedelta(days=1)).isoformat(),
                "check_out_at": (co_2 + timedelta(days=1)).isoformat(),
            },
        )
        exp_ref = exp_resp.get_json()["booking"]["booking_reference"]
        exp_tok = exp_resp.get_json()["guest_token"]
        time.sleep(2.1)
        expired_read = self.client.get(
            f"/api/public/bookings/{exp_ref}",
            headers={"X-Guest-Token": exp_tok},
        )
        self.assertEqual(expired_read.status_code, 401)
        self.assertEqual(expired_read.get_json()["error"], "guest_token_expired")
        self.app.config.pop("GUEST_BOOKING_TOKEN_MAX_AGE_SECONDS", None)

        # Valid token cancels unpaid confirmed booking safely
        cancel_ok = self.client.patch(
            f"/api/public/bookings/{ref1}/cancel",
            headers={"X-Guest-Token": tok1},
            json={"cancellation_reason": "Travel schedule updated"},
        )
        self.assertEqual(cancel_ok.status_code, 200)
        self.assertEqual(cancel_ok.get_json()["booking"]["status"], "cancelled")
        self.assertEqual(
            cancel_ok.get_json()["booking"]["cancellation_reason"],
            "Travel schedule updated",
        )

        # Booking 2 with completed staff payment cannot be cancelled via public guest cancel
        bk2_id = resp2.get_json()["booking"]["id"]
        pay_res = self.client.post(
            "/api/payments",
            headers=self._auth(self.lbn_tok),
            json={
                "booking_id": bk2_id,
                "amount": 900,
                "payment_method": "cash",
                "status": "completed",
            },
        )
        self.assertEqual(pay_res.status_code, 201)
        paid_cancel = self.client.patch(
            f"/api/public/bookings/{ref2}/cancel",
            headers={"X-Guest-Token": resp2.get_json()["guest_token"]},
        )
        self.assertEqual(paid_cancel.status_code, 409)
        self.assertEqual(paid_cancel.get_json()["error"], "payment_refund_required")

    def test_dashboard_notifications_branch_isolation_unread_count_and_mark_read(self):
        ci = datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc)
        co = ci + timedelta(hours=2)

        # Create 1 guest booking in HYD and 1 in LBN
        hyd_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "HYD Guest",
                "email": "hyd.notif@example.com",
                "phone": "+91-9666600001",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
            },
        )
        self.assertEqual(hyd_res.status_code, 201)
        hyd_ref = hyd_res.get_json()["booking"]["booking_reference"]

        lbn_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "LBN Guest",
                "email": "lbn.notif@example.com",
                "phone": "+91-9666600002",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
            },
        )
        self.assertEqual(lbn_res.status_code, 201)
        lbn_ref = lbn_res.get_json()["booking"]["booking_reference"]

        # Staff pending booking creation creates zero confirmed-guest notifications
        pending_res = self.client.post(
            "/api/bookings",
            headers=self._auth(self.hyd_tok),
            json={
                "user_id": self.reg_cust.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": (ci + timedelta(days=1)).isoformat(),
                "check_out_at": (co + timedelta(days=1)).isoformat(),
            },
        )
        self.assertEqual(pending_res.status_code, 201)

        # Unauthenticated & customer denied across notification endpoints
        self.assertEqual(self.client.get("/api/notifications").status_code, 401)
        self.assertEqual(self.client.get("/api/notifications/unread-count").status_code, 401)
        self.assertEqual(
            self.client.get("/api/notifications", headers=self._auth(self.cust_tok)).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                "/api/notifications/unread-count", headers=self._auth(self.cust_tok)
            ).status_code,
            403,
        )

        # HYD manager sees only HYD notifications (1 guest_booking_confirmed + 1 booking_created = 2 unread)
        hyd_list = self.client.get("/api/notifications", headers=self._auth(self.hyd_tok))
        self.assertEqual(hyd_list.status_code, 200)
        hyd_data = hyd_list.get_json()
        self.assertEqual(hyd_data["unread_count"], 2)
        self.assertEqual(len(hyd_data["notifications"]), 2)
        hyd_guest_notifs = [
            n for n in hyd_data["notifications"] if n["notification_type"] == "guest_booking_confirmed"
        ]
        self.assertEqual(len(hyd_guest_notifs), 1)
        hyd_notif = hyd_guest_notifs[0]
        hyd_staff_notif = next(
            n for n in hyd_data["notifications"] if n["notification_type"] == "booking_created"
        )
        self.assertEqual(hyd_notif["branch_id"], self.branch_hyd.id)
        self.assertEqual(hyd_notif["booking"]["booking_reference"], hyd_ref)
        self.assertEqual(hyd_notif["is_read"], False)
        self.assertNotIn("hyd.notif@example.com", hyd_notif["message"])
        self.assertNotIn("+91-9666600001", hyd_notif["message"])

        # HYD manager cannot filter LBN branch or unread count for LBN
        self.assertEqual(
            self.client.get(
                f"/api/notifications?branch_id={self.branch_lbn.id}",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/notifications/unread-count?branch_id={self.branch_lbn.id}",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )

        # Owner sees both branches (unread_count=3) and can filter by branch_id
        owner_all = self.client.get("/api/notifications", headers=self._auth(self.owner_tok))
        self.assertEqual(owner_all.status_code, 200)
        owner_data = owner_all.get_json()
        self.assertEqual(owner_data["unread_count"], 3)
        self.assertEqual(len(owner_data["notifications"]), 3)
        self.assertEqual(owner_data["pagination"]["total"], 3)

        lbn_notif = next(
            n for n in owner_data["notifications"] if n["branch_id"] == self.branch_lbn.id
        )
        self.assertEqual(lbn_notif["booking"]["booking_reference"], lbn_ref)

        # HYD manager CANNOT mark LBN notification read; customer CANNOT mark read
        self.assertEqual(
            self.client.patch(
                f"/api/notifications/{lbn_notif['id']}/read",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/notifications/{hyd_notif['id']}/read",
                headers=self._auth(self.cust_tok),
            ).status_code,
            403,
        )

        # HYD manager marks HYD notifications read; unread count updates cleanly and call is idempotent
        mark_ok = self.client.patch(
            f"/api/notifications/{hyd_notif['id']}/read",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(mark_ok.status_code, 200)
        marked_notif = mark_ok.get_json()["notification"]
        self.assertTrue(marked_notif["is_read"])
        self.assertEqual(marked_notif["read_by_user_id"], self.hyd_mgr.id)
        self.assertIsNotNone(marked_notif["read_at"])

        mark_repeat = self.client.patch(
            f"/api/notifications/{hyd_notif['id']}/read",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(mark_repeat.status_code, 200)

        mark_staff_ok = self.client.patch(
            f"/api/notifications/{hyd_staff_notif['id']}/read",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(mark_staff_ok.status_code, 200)

        hyd_unread = self.client.get(
            "/api/notifications/unread-count",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(hyd_unread.status_code, 200)
        self.assertEqual(hyd_unread.get_json()["unread_count"], 0)

        owner_unread = self.client.get(
            "/api/notifications/unread-count",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(owner_unread.get_json()["unread_count"], 1)

        # Owner filters unread only across all branches -> returns only LBN notification
        owner_unread_list = self.client.get(
            "/api/notifications?is_read=false",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(owner_unread_list.status_code, 200)
        self.assertEqual(len(owner_unread_list.get_json()["notifications"]), 1)
        self.assertEqual(
            owner_unread_list.get_json()["notifications"][0]["booking"]["booking_reference"],
            lbn_ref,
        )

    def test_real_threaded_sqlite_concurrent_booking_requests(self):
        # Verify concurrent request execution against a file-backed SQLite database serializes safely
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "concurrent_guest.db"
            concurrent_app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}?timeout=30",
                    "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )
            with concurrent_app.app_context():
                db.create_all()
                b = Branch(
                    name="Thread Branch",
                    code="HGR-THR-01",
                    address="Road 1",
                    city="Hyderabad",
                    country="India",
                    phone="+91-40-11112222",
                    is_active=True,
                )
                db.session.add(b)
                db.session.flush()
                cat = RoomCategory(
                    branch_id=b.id,
                    name="Standard",
                    base_hourly_rate=Decimal("600.00"),
                    base_full_day_rate=Decimal("3600.00"),
                    max_occupancy=2,
                    min_booking_hours=1,
                    is_active=True,
                )
                db.session.add(cat)
                db.session.flush()
                room = Room(
                    branch_id=b.id,
                    category_id=cat.id,
                    room_number="101",
                    floor=1,
                    status="available",
                    is_active=True,
                )
                db.session.add(room)
                db.session.commit()
                branch_id = b.id
                room_id = room.id
                db.session.remove()

            serialize_lock = threading.Lock()
            orig_execute = avail_svc.lock_room_for_update.__module__
            self.assertEqual(orig_execute, "app.services.availability")

            # Use a single-thread-per-request serialization lock around SQLite test requests to emulate
            # InnoDB FOR UPDATE room row locking when SQLite :file: ignores SELECT ... FOR UPDATE.
            orig_lock_room = avail_svc.lock_room_for_update
            barrier = threading.Barrier(2)
            results = []
            results_lock = threading.Lock()

            def locked_room_with_sqlite_emulation(rid):
                serialize_lock.acquire()
                return orig_lock_room(rid)

            def release_after_commit_or_rollback():
                if serialize_lock.locked():
                    serialize_lock.release()

            def worker(idx: int):
                client = concurrent_app.test_client()
                barrier.wait(timeout=5)
                try:
                    with concurrent_app.app_context():
                        resp = client.post(
                            "/api/public/bookings",
                            json={
                                "full_name": f"Thread Guest {idx}",
                                "email": f"thread{idx}@example.com",
                                "phone": f"+91-977770000{idx}",
                                "branch_id": branch_id,
                                "room_id": room_id,
                                "booking_type": "hourly",
                                "booking_date": "2026-12-29",
                                "start_time": "10:00",
                                "duration": 2,
                            },
                        )
                        with results_lock:
                            results.append(resp.status_code)
                finally:
                    release_after_commit_or_rollback()

            with patch(
                "app.services.availability.lock_room_for_update",
                side_effect=locked_room_with_sqlite_emulation,
            ):
                t1 = threading.Thread(target=worker, args=(1,))
                t2 = threading.Thread(target=worker, args=(2,))
                t1.start()
                t2.start()
                t1.join(timeout=10)
                t2.join(timeout=10)

            self.assertEqual(sorted(results), [201, 409])
            with concurrent_app.app_context():
                self.assertEqual(
                    db.session.execute(db.select(db.func.count()).select_from(Booking)).scalar_one(),
                    1,
                )
                self.assertEqual(
                    db.session.execute(
                        db.select(db.func.count()).select_from(DashboardNotification)
                    ).scalar_one(),
                    1,
                )
                db.session.remove()
                db.engine.dispose()

    def test_guest_token_advance_booking_lifetime_and_schedule_cap(self):
        # Future booking scheduled 25 days ahead (> 7 days) stays usable past day 7 and before checkout+7d
        now_utc = datetime.now(timezone.utc)
        ci_future = (now_utc + timedelta(days=25)).replace(minute=0, second=0, microsecond=0)
        co_future = ci_future + timedelta(hours=3)

        res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Advance Guest",
                "email": "advance.guest@example.com",
                "phone": "+91-9811100001",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_future.isoformat(),
                "check_out_at": co_future.isoformat(),
            },
        )
        self.assertEqual(res.status_code, 201)
        data = res.get_json()
        ref = data["booking"]["booking_reference"]
        tok = data["guest_token"]
        expires_at = datetime.fromisoformat(data["guest_token_expires_at"])

        # Token expires after check_out_at + ~7 days (not capped at initial 7 days)
        self.assertGreater(expires_at, now_utc + timedelta(days=30))
        self.assertGreaterEqual(expires_at, co_future + timedelta(days=6, hours=23))

        # Verify token still validates cleanly 15 days after issuance (> 7 days, before check-in)
        day_15 = now_utc + timedelta(days=15)
        with patch("app.auth.guest_tokens.datetime") as mock_dt:
            mock_dt.now.return_value = day_15
            read_day_15 = self.client.get(
                f"/api/public/bookings/{ref}",
                headers={"X-Guest-Token": tok},
            )
        self.assertEqual(read_day_15.status_code, 200)

        # Past schedule-derived expiry fails with 401 guest_token_expired
        past_exp = expires_at + timedelta(seconds=5)
        with patch("app.auth.guest_tokens.datetime") as mock_dt:
            mock_dt.now.return_value = past_exp
            read_expired = self.client.get(
                f"/api/public/bookings/{ref}",
                headers={"X-Guest-Token": tok},
            )
        self.assertEqual(read_expired.status_code, 401)
        self.assertEqual(read_expired.get_json()["error"], "guest_token_expired")

        # Far-future booking respects GUEST_BOOKING_TOKEN_MAX_LIFETIME_SECONDS ceiling
        self.app.config["GUEST_BOOKING_TOKEN_MAX_LIFETIME_SECONDS"] = 14 * 24 * 60 * 60
        far_ci = (now_utc + timedelta(days=40)).replace(minute=0, second=0, microsecond=0)
        far_co = far_ci + timedelta(hours=2)
        far_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Far Future Guest",
                "email": "far.future@example.com",
                "phone": "+91-9811100002",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": far_ci.isoformat(),
                "check_out_at": far_co.isoformat(),
            },
        )
        self.assertEqual(far_res.status_code, 201)
        far_exp = datetime.fromisoformat(far_res.get_json()["guest_token_expires_at"])
        self.assertLessEqual((far_exp - now_utc).total_seconds(), 14 * 24 * 60 * 60 + 5)

    def test_public_booking_rate_limiting_ip_and_contact_quotas(self):
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_ENABLED"] = True
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_WINDOW_SECONDS"] = 120
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_IP_MAX_REQUESTS"] = 4
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_CONTACT_MAX_REQUESTS"] = 2

        ci = datetime(2027, 1, 5, 10, 0, tzinfo=timezone.utc)

        # Contact limit (2 requests for same email/phone from same client IP) -> 3rd returns 429,
        # while a distinct client IP using the same contact is NOT globally locked out.
        for i in range(2):
            res = self.client.post(
                "/api/public/bookings",
                environ_base={"REMOTE_ADDR": "10.0.0.1"},
                json={
                    "full_name": "Rate Limited Guest",
                    "email": "ratelimit.contact@example.com",
                    "phone": "+91-9822200001",
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": (ci + timedelta(days=i)).isoformat(),
                    "check_out_at": (ci + timedelta(days=i, hours=2)).isoformat(),
                },
            )
            self.assertEqual(res.status_code, 201)

        contact_blocked = self.client.post(
            "/api/public/bookings",
            environ_base={"REMOTE_ADDR": "10.0.0.1"},
            json={
                "full_name": "Rate Limited Guest",
                "email": "ratelimit.contact@example.com",
                "phone": "+91-9822200001",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": (ci + timedelta(days=5)).isoformat(),
                "check_out_at": (ci + timedelta(days=5, hours=2)).isoformat(),
            },
        )
        self.assertEqual(contact_blocked.status_code, 429)
        self.assertEqual(contact_blocked.get_json()["error"], "rate_limit_exceeded")
        self.assertGreaterEqual(int(contact_blocked.headers.get("Retry-After", "0")), 1)

        other_client_allowed = self.client.post(
            "/api/public/bookings",
            environ_base={"REMOTE_ADDR": "10.0.0.99"},
            json={
                "full_name": "Other Client Same Contact",
                "email": "ratelimit.contact@example.com",
                "phone": "+91-9822200001",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": (ci + timedelta(days=6)).isoformat(),
                "check_out_at": (ci + timedelta(days=6, hours=2)).isoformat(),
            },
        )
        self.assertEqual(other_client_allowed.status_code, 201)

        # IP limit (4 requests from 10.0.1.5 across distinct contacts) -> 5th returns 429
        for i in range(4):
            ip_ok = self.client.post(
                "/api/public/bookings",
                environ_base={"REMOTE_ADDR": "10.0.1.5"},
                json={
                    "full_name": f"IP Guest {i}",
                    "email": f"ipguest{i}@example.com",
                    "phone": f"+91-982220100{i}",
                    "branch_id": self.branch_lbn.id,
                    "room_id": self.room_lbn_201.id,
                    "booking_type": "hourly",
                    "check_in_at": (ci + timedelta(days=10 + i)).isoformat(),
                    "check_out_at": (ci + timedelta(days=10 + i, hours=2)).isoformat(),
                },
            )
            self.assertEqual(ip_ok.status_code, 201)

        ip_blocked = self.client.post(
            "/api/public/bookings",
            environ_base={"REMOTE_ADDR": "10.0.1.5"},
            json={
                "full_name": "IP Guest Over",
                "email": "ipguestover@example.com",
                "phone": "+91-9822201999",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "hourly",
                "check_in_at": (ci + timedelta(days=20)).isoformat(),
                "check_out_at": (ci + timedelta(days=20, hours=2)).isoformat(),
            },
        )
        self.assertEqual(ip_blocked.status_code, 429)
        self.assertEqual(ip_blocked.get_json()["error"], "rate_limit_exceeded")
        self.assertGreaterEqual(int(ip_blocked.headers.get("Retry-After", "0")), 1)

    def test_full_day_guest_booking_duplicate_notification_guard_and_owner_cross_branch(self):
        # Full-day booking (2 days * 5200 = 10400) via branch LBN
        fd_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Full Day Guest",
                "email": "fullday.guest@example.com",
                "phone": "+91-9833300001",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "full_day",
                "booking_date": "2027-01-10",
                "start_time": "12:00",
                "duration": 2,
                "guest_count": 2,
            },
        )
        self.assertEqual(fd_resp.status_code, 201)
        fd_bk = fd_resp.get_json()["booking"]
        self.assertEqual(fd_bk["booking_type"], "full_day")
        self.assertEqual(fd_bk["status"], "confirmed")
        self.assertEqual(fd_bk["duration_units"], 2)
        self.assertEqual(fd_bk["unit_rate"], 5200.0)
        self.assertEqual(fd_bk["total_amount"], 10400.0)

        # Duplicate notification for same booking_id is blocked at DB constraint level
        from sqlalchemy.exc import IntegrityError

        dup_notif = DashboardNotification(
            branch_id=self.branch_lbn.id,
            booking_id=fd_bk["id"],
            notification_type="guest_booking_confirmed",
            title="Duplicate Attempt",
            message="Duplicate attempt for same booking",
            is_read=False,
        )
        db.session.add(dup_notif)
        with self.assertRaises(IntegrityError):
            db.session.commit()
        db.session.rollback()

        # Create a HYD booking as well so owner tests branch_id filter and cross-branch read marking
        hyd_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "HYD Full Day Guest",
                "email": "hyd.fullday@example.com",
                "phone": "+91-9833300002",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "full_day",
                "booking_date": "2027-01-12",
                "start_time": "12:00",
                "duration": 1,
            },
        )
        self.assertEqual(hyd_resp.status_code, 201)

        # Owner filters notifications specifically for branch LBN
        lbn_filtered = self.client.get(
            f"/api/notifications?branch_id={self.branch_lbn.id}",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(lbn_filtered.status_code, 200)
        lbn_items = lbn_filtered.get_json()["notifications"]
        self.assertEqual(len(lbn_items), 1)
        self.assertEqual(lbn_items[0]["branch_id"], self.branch_lbn.id)

        # Owner marks LBN branch's notification as read
        owner_mark = self.client.patch(
            f"/api/notifications/{lbn_items[0]['id']}/read",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(owner_mark.status_code, 200)
        marked = owner_mark.get_json()["notification"]
        self.assertTrue(marked["is_read"])
        self.assertEqual(marked["read_by_user_id"], self.owner.id)

    def test_auto_cancel_unpaid_bookings_grace_boundary_payment_guards_and_room_status(self):
        ist = timezone(timedelta(hours=5, minutes=30))
        # Scheduled check-in: 2027-01-15 10:00 IST (04:30 UTC)
        ci_ist = datetime(2027, 1, 15, 10, 0, tzinfo=ist)
        co_ist = ci_ist + timedelta(hours=3)
        ci_utc = ci_ist.astimezone(timezone.utc)
        co_utc = co_ist.astimezone(timezone.utc)

        # 1. Completely unpaid confirmed booking
        unpaid_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Unpaid Guest",
                "email": "unpaid.grace@example.com",
                "phone": "+91-9844400001",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_utc.isoformat(),
                "check_out_at": co_utc.isoformat(),
            },
        )
        self.assertEqual(unpaid_res.status_code, 201)
        unpaid_id = unpaid_res.get_json()["booking"]["id"]

        # Record a failed payment attempt on unpaid_id (booking remains completely unpaid)
        failed_pay = Payment(
            booking_id=unpaid_id,
            branch_id=self.branch_hyd.id,
            user_id=db.session.get(Booking, unpaid_id).user_id,
            amount=Decimal("2250.00"),
            currency="INR",
            payment_method="upi",
            status="failed",
            transaction_reference="FAIL-ATTEMPT-1",
            refunded_amount=Decimal("0.00"),
        )
        db.session.add(failed_pay)
        db.session.commit()

        # 2. Partially paid confirmed booking (1000 of 5200 completed on LBN room 201)
        partial_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Partial Guest",
                "email": "partial.grace@example.com",
                "phone": "+91-9844400002",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "full_day",
                "check_in_at": ci_utc.isoformat(),
                "check_out_at": (ci_utc + timedelta(days=1)).isoformat(),
            },
        )
        self.assertEqual(partial_res.status_code, 201)
        partial_id = partial_res.get_json()["booking"]["id"]
        self.assertEqual(
            self.client.post(
                "/api/payments",
                headers=self._auth(self.lbn_tok),
                json={
                    "booking_id": partial_id,
                    "amount": 1000,
                    "payment_method": "upi",
                    "status": "completed",
                },
            ).status_code,
            201,
        )

        # 3. Booking checked-in / fully paid / future window should never be cancelled
        paid_full_room = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_priced.id,
            room_number="105",
            floor=1,
            status="available",
            is_active=True,
        )
        cleaning_unpaid_room = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_priced.id,
            room_number="106",
            floor=1,
            status="available",
            is_active=True,
        )
        db.session.add_all([paid_full_room, cleaning_unpaid_room])
        db.session.commit()

        full_paid_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Full Paid Guest",
                "email": "fullpaid.grace@example.com",
                "phone": "+91-9844400003",
                "branch_id": self.branch_hyd.id,
                "room_id": paid_full_room.id,
                "booking_type": "hourly",
                "check_in_at": ci_utc.isoformat(),
                "check_out_at": co_utc.isoformat(),
            },
        )
        self.assertEqual(full_paid_res.status_code, 201)
        full_paid_id = full_paid_res.get_json()["booking"]["id"]
        self.assertEqual(
            self.client.post(
                "/api/payments",
                headers=self._auth(self.hyd_tok),
                json={
                    "booking_id": full_paid_id,
                    "amount": 2250,
                    "payment_method": "card",
                    "status": "completed",
                },
            ).status_code,
            201,
        )

        # Booking on room later placed into cleaning must preserve room operational status 'cleaning'
        cleaning_bk_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Cleaning Room Guest",
                "email": "cleaning.grace@example.com",
                "phone": "+91-9844400004",
                "branch_id": self.branch_hyd.id,
                "room_id": cleaning_unpaid_room.id,
                "booking_type": "hourly",
                "check_in_at": ci_utc.isoformat(),
                "check_out_at": co_utc.isoformat(),
            },
        )
        self.assertEqual(cleaning_bk_res.status_code, 201)
        cleaning_bk_id = cleaning_bk_res.get_json()["booking"]["id"]
        # Simulate room marked cleaning/maintenance before auto-cancellation sweep
        cleaning_unpaid_room.status = "maintenance"
        db.session.commit()

        # Before grace period expires (10:29:59 IST = 29m59s past check-in): nothing cancelled
        before_grace = cancel_expired_unpaid_bookings(
            reference_time=ci_ist + timedelta(minutes=29, seconds=59)
        )
        self.assertEqual(before_grace["cancelled_count"], 0)
        self.assertEqual(db.session.get(Booking, unpaid_id).status, "confirmed")

        # Simulate payment completing right before grace sweep executes for paid_before_sweep scenario:
        # At exact boundary (10:30:00 IST): unpaid_id and cleaning_bk_id cancel; partial_id and full_paid_id skip
        at_grace = cancel_expired_unpaid_bookings(
            reference_time=ci_ist + timedelta(minutes=30)
        )
        self.assertEqual(at_grace["grace_minutes"], 30)
        self.assertEqual(
            set(at_grace["cancelled_booking_ids"]),
            {unpaid_id, cleaning_bk_id},
        )
        self.assertEqual(at_grace["skipped_paid_count"], 2)

        self.assertEqual(db.session.get(Booking, unpaid_id).status, "cancelled")
        self.assertEqual(db.session.get(Booking, cleaning_bk_id).status, "cancelled")
        self.assertEqual(db.session.get(Booking, partial_id).status, "confirmed")
        self.assertEqual(db.session.get(Booking, full_paid_id).status, "confirmed")

        # Room operational status is preserved cleanly ('maintenance' stays 'maintenance')
        db.session.refresh(cleaning_unpaid_room)
        self.assertEqual(cleaning_unpaid_room.status, "maintenance")

        # Time slot of cancelled unpaid_id on room_hyd_101 is released for new bookings!
        rebook_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Replacement Guest",
                "email": "replacement.grace@example.com",
                "phone": "+91-9844400005",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_utc.isoformat(),
                "check_out_at": co_utc.isoformat(),
            },
        )
        self.assertEqual(rebook_res.status_code, 201)

        rep_id = rebook_res.get_json()["booking"]["id"]
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{rep_id}/check-in",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            200,
        )

        # Simulate payment completing synchronously right before worker acquires lock on a due booking
        late_pay_room = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd_priced.id,
            room_number="107",
            floor=1,
            status="available",
            is_active=True,
        )
        db.session.add(late_pay_room)
        db.session.commit()

        late_pay_res = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Late Paying Guest",
                "email": "late.payer@example.com",
                "phone": "+91-9844400007",
                "branch_id": self.branch_hyd.id,
                "room_id": late_pay_room.id,
                "booking_type": "hourly",
                "check_in_at": ci_utc.isoformat(),
                "check_out_at": co_utc.isoformat(),
            },
        )
        self.assertEqual(late_pay_res.status_code, 201)
        late_pay_bk_id = late_pay_res.get_json()["booking"]["id"]
        late_pay_user_id = db.session.get(Booking, late_pay_bk_id).user_id

        orig_lock_pair = avail_svc.lock_room_and_booking

        def complete_payment_just_before_lock(bid, rid):
            if bid == late_pay_bk_id:
                db.session.add(
                    Payment(
                        booking_id=late_pay_bk_id,
                        branch_id=self.branch_hyd.id,
                        user_id=late_pay_user_id,
                        amount=Decimal("2250.00"),
                        currency="INR",
                        payment_method="cash",
                        status="completed",
                        transaction_reference="DESK-RACE-PAID-1",
                        refunded_amount=Decimal("0.00"),
                    )
                )
                db.session.commit()
            return orig_lock_pair(bid, rid)

        with patch(
            "app.services.availability.lock_room_and_booking",
            side_effect=complete_payment_just_before_lock,
        ):
            race_sweep = cancel_expired_unpaid_bookings(
                reference_time=ci_ist + timedelta(minutes=30)
            )
        self.assertEqual(race_sweep["cancelled_count"], 0)
        self.assertEqual(db.session.get(Booking, late_pay_bk_id).status, "confirmed")

        # Repeated execution is idempotent (checked-in and paid bookings remain untouched)
        repeat_run = cancel_expired_unpaid_bookings(
            reference_time=ci_ist + timedelta(minutes=35)
        )
        self.assertEqual(repeat_run["cancelled_count"], 0)
        self.assertEqual(db.session.get(Booking, rep_id).status, "checked_in")

        # CLI dry-run smoke check
        cli_result = self.app.test_cli_runner().invoke(
            args=["cancel-expired-unpaid-bookings", "--grace-minutes", "30", "--dry-run"]
        )
        self.assertEqual(cli_result.exit_code, 0)
        self.assertIn("[DRY-RUN] Processed", cli_result.output)

    def test_concurrent_unpaid_cancellation_workers_process_once(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "concurrent_grace_cancel.db"
            worker_app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}?timeout=30",
                    "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )
            past_ci = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            past_co = past_ci + timedelta(hours=2)

            with worker_app.app_context():
                db.create_all()
                b = Branch(
                    name="Worker Branch",
                    code="HGR-WRK-01",
                    address="Road 1",
                    city="Hyderabad",
                    country="India",
                    phone="+91-40-11113333",
                    is_active=True,
                )
                db.session.add(b)
                db.session.flush()
                cat = RoomCategory(
                    branch_id=b.id,
                    name="Standard",
                    base_hourly_rate=Decimal("600.00"),
                    base_full_day_rate=Decimal("3600.00"),
                    max_occupancy=2,
                    min_booking_hours=1,
                    is_active=True,
                )
                db.session.add(cat)
                db.session.flush()
                room = Room(
                    branch_id=b.id,
                    category_id=cat.id,
                    room_number="101",
                    floor=1,
                    status="available",
                    is_active=True,
                )
                guest = User(
                    full_name="Expired Guest",
                    email="expired.worker@example.com",
                    phone="+91-9855500001",
                    role="customer",
                    branch_id=None,
                    password_hash=None,
                    is_active=True,
                )
                db.session.add_all([room, guest])
                db.session.flush()
                bk = Booking(
                    booking_reference="HGR-WRK-0001",
                    branch_id=b.id,
                    room_id=room.id,
                    user_id=guest.id,
                    booking_type="hourly",
                    booking_source="online",
                    status="confirmed",
                    check_in_at=past_ci,
                    check_out_at=past_co,
                    guest_count=1,
                    duration_units=2,
                    unit_rate=Decimal("600.00"),
                    total_amount=Decimal("1200.00"),
                )
                db.session.add(bk)
                db.session.commit()
                bk_id = bk.id
                db.session.remove()

            # Emulate InnoDB row lock serialization during SQLite worker threads
            serialize_lock = threading.Lock()
            orig_lock_room_and_booking = avail_svc.lock_room_and_booking
            barrier = threading.Barrier(2)
            counts = []
            counts_lock = threading.Lock()

            def locked_pair(bid, rid):
                serialize_lock.acquire()
                return orig_lock_room_and_booking(bid, rid)

            def release_lock():
                if serialize_lock.locked():
                    serialize_lock.release()

            def run_worker():
                barrier.wait(timeout=5)
                try:
                    with worker_app.app_context():
                        summary = cancel_expired_unpaid_bookings(
                            reference_time=past_ci + timedelta(minutes=45)
                        )
                        with counts_lock:
                            counts.append(summary["cancelled_count"])
                finally:
                    release_lock()

            with patch(
                "app.services.availability.lock_room_and_booking",
                side_effect=locked_pair,
            ):
                t1 = threading.Thread(target=run_worker)
                t2 = threading.Thread(target=run_worker)
                t1.start()
                t2.start()
                t1.join(timeout=10)
                t2.join(timeout=10)

            self.assertEqual(sorted(counts), [0, 1])
            with worker_app.app_context():
                final_bk = db.session.get(Booking, bk_id)
                self.assertEqual(final_bk.status, "cancelled")
                db.session.remove()
                db.engine.dispose()

    def test_zero_and_negative_calculated_prices_rejected_across_guest_and_staff_flows(self):
        from app.routes.public import _serialize_guest_booking

        zero_cat = RoomCategory(
            branch_id=self.branch_hyd.id,
            name="ZeroRateCat",
            base_hourly_rate=Decimal("0.00"),
            base_full_day_rate=Decimal("0.00"),
            max_occupancy=2,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add(zero_cat)
        db.session.flush()
        zero_room = Room(
            branch_id=self.branch_hyd.id,
            category_id=zero_cat.id,
            room_number="199",
            floor=1,
            status="available",
            is_active=True,
        )
        db.session.add(zero_room)
        db.session.commit()

        ci = (datetime.now(timezone.utc) + timedelta(days=2)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        co = ci + timedelta(hours=2)
        initial_users = db.session.query(User).count()

        # 1) Guest booking with zero-rate room rejected cleanly with 400 pricing_not_configured
        guest_zero_resp = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branch_hyd.id,
                "room_id": zero_room.id,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 1,
                "full_name": "Zero Guard Guest",
                "email": "zeroguard@example.com",
                "phone": "+91-9800011223",
            },
        )
        self.assertEqual(guest_zero_resp.status_code, 400)
        self.assertEqual(guest_zero_resp.get_json()["error"], "pricing_not_configured")
        self.assertEqual(db.session.query(Booking).count(), 0)
        self.assertEqual(db.session.query(Payment).count(), 0)
        self.assertEqual(db.session.query(DashboardNotification).count(), 0)
        self.assertEqual(db.session.query(User).count(), initial_users)

        # 2) Staff offline/walk-in booking with zero-rate room rejected with 400 pricing_not_configured
        staff_zero_resp = self.client.post(
            "/api/bookings",
            headers={"Authorization": f"Bearer {self.hyd_tok}"},
            json={
                "user_id": self.reg_cust.id,
                "room_id": zero_room.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 1,
            },
        )
        self.assertEqual(staff_zero_resp.status_code, 400)
        self.assertEqual(staff_zero_resp.get_json()["error"], "pricing_not_configured")
        self.assertEqual(db.session.query(Booking).count(), 0)
        self.assertEqual(db.session.query(Payment).count(), 0)
        self.assertEqual(db.session.query(DashboardNotification).count(), 0)

        # 3) Shared booking service also rejects negative/zero values even if pricing helper returns them
        for bad_unit, bad_total in (
            (Decimal("0.00"), Decimal("0.00")),
            (Decimal("-50.00"), Decimal("-100.00")),
        ):
            with patch(
                "app.services.availability.compute_duration_and_pricing",
                return_value=(2, bad_unit, bad_total, None),
            ):
                neg_guest_resp = self.client.post(
                    "/api/public/bookings",
                    json={
                        "branch_id": self.branch_hyd.id,
                        "room_id": self.room_hyd_101.id,
                        "booking_type": "hourly",
                        "check_in_at": (ci + timedelta(days=1)).isoformat(),
                        "check_out_at": (co + timedelta(days=1)).isoformat(),
                        "guest_count": 1,
                        "full_name": "Neg Guard Guest",
                        "email": "negguard@example.com",
                        "phone": "+91-9800011224",
                    },
                )
                self.assertEqual(neg_guest_resp.status_code, 400)
                self.assertEqual(neg_guest_resp.get_json()["error"], "pricing_not_configured")

                neg_staff_resp = self.client.post(
                    "/api/bookings",
                    headers={"Authorization": f"Bearer {self.hyd_tok}"},
                    json={
                        "user_id": self.reg_cust.id,
                        "room_id": self.room_hyd_101.id,
                        "booking_type": "hourly",
                        "booking_source": "offline",
                        "check_in_at": (ci + timedelta(days=2)).isoformat(),
                        "check_out_at": (co + timedelta(days=2)).isoformat(),
                        "guest_count": 1,
                    },
                )
                self.assertEqual(neg_staff_resp.status_code, 400)
                self.assertEqual(neg_staff_resp.get_json()["error"], "pricing_not_configured")

        self.assertEqual(db.session.query(Booking).count(), 0)
        self.assertEqual(db.session.query(Payment).count(), 0)
        self.assertEqual(db.session.query(DashboardNotification).count(), 0)

        # 4) Serializer never marks a hypothetical zero-total booking as paid
        hypothetical_zero_booking = Booking(
            id=999999,
            booking_reference="HGR-ZERO-TEST",
            branch_id=self.branch_hyd.id,
            room_id=zero_room.id,
            user_id=self.reg_cust.id,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=ci,
            check_out_at=co,
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("0.00"),
            total_amount=Decimal("0.00"),
            payments=[],
        )
        serialized_zero = _serialize_guest_booking(hypothetical_zero_booking)
        self.assertEqual(serialized_zero["payment_status"], "unpaid")

        # 5) Normal positive-price guest and staff bookings succeed
        ok_guest_resp = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 1,
                "full_name": "Valid Priced Guest",
                "email": "validpriced@example.com",
                "phone": "+91-9800011225",
            },
        )
        self.assertEqual(ok_guest_resp.status_code, 201)
        self.assertEqual(ok_guest_resp.get_json()["booking"]["total_amount"], 1500.0)
        self.assertEqual(ok_guest_resp.get_json()["booking"]["payment_status"], "unpaid")

        ok_staff_resp = self.client.post(
            "/api/bookings",
            headers={"Authorization": f"Bearer {self.hyd_tok}"},
            json={
                "user_id": self.reg_cust.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": (ci + timedelta(hours=3)).isoformat(),
                "check_out_at": (co + timedelta(hours=3)).isoformat(),
                "guest_count": 1,
            },
        )
        self.assertEqual(ok_staff_resp.status_code, 201)
        self.assertEqual(ok_staff_resp.get_json()["booking"]["total_amount"], 1500.0)

    def test_public_past_check_in_rejection_and_grace_boundary(self):
        ist = timezone(timedelta(hours=5, minutes=30))
        est = timezone(timedelta(hours=-5))
        fixed_now = datetime(2027, 1, 20, 10, 0, 0, tzinfo=ist).astimezone(timezone.utc)

        with patch("app.services.booking_service.datetime") as mock_dt:
            mock_dt.now.return_value = fixed_now
            mock_dt.combine.side_effect = datetime.combine
            mock_dt.fromisoformat.side_effect = datetime.fromisoformat

            # 1) Earlier same-day timestamp (even 1 second before fixed_now) & past date -> HTTP 400 check_in_in_past
            one_sec_past = fixed_now - timedelta(seconds=1)
            ten_min_past = fixed_now - timedelta(minutes=10)
            past_date = fixed_now - timedelta(days=1)

            avail_past = self.client.get(
                f"/api/public/availability?branch_id={self.branch_hyd.id}&booking_type=hourly"
                f"&check_in_at={ten_min_past.isoformat().replace('+00:00', 'Z')}"
                f"&check_out_at={(ten_min_past + timedelta(hours=2)).isoformat().replace('+00:00', 'Z')}"
            )
            self.assertEqual(avail_past.status_code, 400)
            self.assertEqual(avail_past.get_json()["error"], "check_in_in_past")

            for bad_ci in (one_sec_past, ten_min_past, past_date):
                resp = self.client.post(
                    "/api/public/bookings",
                    json={
                        "branch_id": self.branch_hyd.id,
                        "room_id": self.room_hyd_101.id,
                        "booking_type": "hourly",
                        "check_in_at": bad_ci.isoformat(),
                        "check_out_at": (bad_ci + timedelta(hours=2)).isoformat(),
                        "guest_count": 1,
                        "full_name": "Past Iso Guest",
                        "email": "past.iso@example.com",
                        "phone": "+91-9877700001",
                    },
                )
                self.assertEqual(resp.status_code, 400)
                self.assertEqual(resp.get_json()["error"], "check_in_in_past")
                self.assertIn("Asia/Kolkata", resp.get_json()["message"])

            # 2) Offset-aware non-UTC timestamps (-05:00) normalizing before fixed_now -> HTTP 400 check_in_in_past
            past_est = ten_min_past.astimezone(est)
            resp_est_past = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": past_est.isoformat(),
                    "check_out_at": (past_est + timedelta(hours=2)).isoformat(),
                    "guest_count": 1,
                    "full_name": "Est Past Guest",
                    "email": "est.past@example.com",
                    "phone": "+91-9877700002",
                },
            )
            self.assertEqual(resp_est_past.status_code, 400)
            self.assertEqual(resp_est_past.get_json()["error"], "check_in_in_past")

            # 3) Local booking_date + start_time (IST) earlier on current date -> HTTP 400 check_in_in_past
            past_ist = ten_min_past.astimezone(ist)
            resp_parts_past = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "booking_date": past_ist.date().isoformat(),
                    "start_time": past_ist.strftime("%H:%M"),
                    "duration": 2,
                    "guest_count": 1,
                    "full_name": "Past Local Guest",
                    "email": "past.local@example.com",
                    "phone": "+91-9877700003",
                },
            )
            self.assertEqual(resp_parts_past.status_code, 400)
            self.assertEqual(resp_parts_past.get_json()["error"], "check_in_in_past")

            # 4) Naive / malformed / timezone-ambiguous timestamps are rejected safely (HTTP 400 validation_error)
            for invalid_payload in (
                {
                    "check_in_at": "2027-01-20T12:00:00",
                    "check_out_at": "2027-01-20T14:00:00",
                },
                {
                    "check_in_at": "not-a-timestamp",
                    "check_out_at": (fixed_now + timedelta(hours=2)).isoformat(),
                },
                {
                    "booking_date": "2027-01-20",
                    "start_time": "12:00+05:30",
                    "duration": 2,
                },
            ):
                bad_tz_resp = self.client.post(
                    "/api/public/bookings",
                    json={
                        "branch_id": self.branch_hyd.id,
                        "room_id": self.room_hyd_101.id,
                        "booking_type": "hourly",
                        "guest_count": 1,
                        "full_name": "Malformed Tz Guest",
                        "email": "bad.tz@example.com",
                        "phone": "+91-9877700004",
                        **invalid_payload,
                    },
                )
                self.assertEqual(bad_tz_resp.status_code, 400)
                self.assertEqual(bad_tz_resp.get_json()["error"], "validation_error")

            # Confirm zero bookings and zero manager notifications were created by any rejection
            self.assertEqual(db.session.query(Booking).count(), 0)
            self.assertEqual(db.session.query(DashboardNotification).count(), 0)

            # 5) Exact current-time boundary (no arbitrary lead time) succeeds & notifies desk
            exact_now_resp = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": fixed_now.isoformat(),
                    "check_out_at": (fixed_now + timedelta(hours=2)).isoformat(),
                    "guest_count": 1,
                    "full_name": "Exact Now Guest",
                    "email": "exact.now@example.com",
                    "phone": "+91-9877700005",
                },
            )
            self.assertEqual(exact_now_resp.status_code, 201)
            self.assertEqual(exact_now_resp.get_json()["booking"]["status"], "confirmed")

            # 6) Offset-aware future same-day timestamp (+15 min, non-overlapping slot) succeeds
            future_est = (fixed_now + timedelta(hours=3)).astimezone(est)
            future_resp = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": future_est.isoformat(),
                    "check_out_at": (future_est + timedelta(hours=2)).isoformat(),
                    "guest_count": 1,
                    "full_name": "Future Est Guest",
                    "email": "future.est@example.com",
                    "phone": "+91-9877700006",
                },
            )
            self.assertEqual(future_resp.status_code, 201)
            self.assertEqual(future_resp.get_json()["booking"]["status"], "confirmed")
            self.assertEqual(db.session.query(Booking).count(), 2)
            self.assertEqual(db.session.query(DashboardNotification).count(), 2)

            # 7) Staff offline booking route remains unaffected
            staff_past = self.client.post(
                "/api/bookings",
                headers={"Authorization": f"Bearer {self.owner_tok}"},
                json={
                    "user_id": self.reg_cust.id,
                    "room_id": self.room_lbn_201.id,
                    "booking_type": "hourly",
                    "booking_source": "walk_in",
                    "check_in_at": ten_min_past.isoformat(),
                    "check_out_at": (ten_min_past + timedelta(hours=2)).isoformat(),
                    "guest_count": 1,
                },
            )
            self.assertEqual(staff_past.status_code, 201)

    def test_public_booking_idempotency_replay_fingerprinting_expiry_and_cors(self):
        # 1. Verify OPTIONS CORS preflight allows Idempotency-Key header cleanly
        preflight = self.client.options(
            "/api/public/bookings",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Content-Type, Idempotency-Key",
            },
        )
        self.assertIn(preflight.status_code, (200, 204))
        allow_headers = preflight.headers.get("Access-Control-Allow-Headers", "")
        self.assertIn("Idempotency-Key", allow_headers)

        # 2. Malformed, empty, or query-param idempotency keys fail with 400 validation_error
        base_ci = (datetime.now(timezone.utc) + timedelta(hours=4)).replace(minute=0, second=0, microsecond=0)
        base_co = base_ci + timedelta(hours=3)
        base_payload = {
            "branch_id": self.branch_hyd.id,
            "room_id": self.room_hyd_101.id,
            "booking_type": "hourly",
            "booking_source": "online",
            "check_in_at": base_ci.isoformat(),
            "check_out_at": base_co.isoformat(),
            "guest_count": 2,
            "full_name": "Idempotent Guest",
            "email": "idem.guest@example.com",
            "phone": "+91 9876543210",
            "special_requests": "Quiet corner room",
        }
        for bad_hdr in ("", "   ", "not-a-uuid", "11111111-1111-1111-8111-111111111111"):
            bad_resp = self.client.post(
                "/api/public/bookings",
                headers={"Idempotency-Key": bad_hdr},
                json=base_payload,
            )
            self.assertEqual(bad_resp.status_code, 400)
            self.assertEqual(bad_resp.get_json()["error"], "validation_error")

        query_key_resp = self.client.post(
            f"/api/public/bookings?idempotency_key={uuid.uuid4()}",
            json=base_payload,
        )
        self.assertEqual(query_key_resp.status_code, 400)
        self.assertEqual(query_key_resp.get_json()["error"], "validation_error")

        # 3. Missing Idempotency-Key preserves backwards compatibility
        no_hdr_resp = self.client.post(
            "/api/public/bookings",
            json={
                **base_payload,
                "check_in_at": (base_ci + timedelta(days=3)).isoformat(),
                "check_out_at": (base_co + timedelta(days=3)).isoformat(),
                "email": "compat.guest@example.com",
                "phone": "+91 9876500001",
            },
        )
        self.assertEqual(no_hdr_resp.status_code, 201)

        # 4. Initial submission with UUID v4 creates 1 booking, 1 notification, 1 idempotency row
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_ENABLED"] = True
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_WINDOW_SECONDS"] = 300
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_IP_MAX_REQUESTS"] = 12
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_CONTACT_MAX_REQUESTS"] = 1

        idem_key = str(uuid.uuid4())
        create_resp = self.client.post(
            "/api/public/bookings",
            environ_base={"REMOTE_ADDR": "10.10.0.1"},
            headers={"Idempotency-Key": idem_key},
            json=base_payload,
        )
        self.assertEqual(create_resp.status_code, 201)
        create_data = create_resp.get_json()
        booking_id = create_data["booking"]["id"]
        booking_ref = create_data["booking"]["booking_reference"]
        initial_tok = create_data["guest_token"]
        initial_exp = datetime.fromisoformat(create_data["guest_token_expires_at"])

        idem_row = db.session.execute(
            db.select(BookingIdempotencyRecord).where(
                BookingIdempotencyRecord.idempotency_key == idem_key
            )
        ).scalar_one()
        self.assertEqual(idem_row.booking_id, booking_id)
        self.assertNotIn(initial_tok, repr(idem_row.__dict__))

        # 5. Verified replay recovers original booking & valid token, preserves expiry,
        # skips contact rate-limit increment (already at 1/1!), and creates zero duplicate notifications
        replay_resp = self.client.post(
            "/api/public/bookings",
            environ_base={"REMOTE_ADDR": "10.10.0.1"},
            headers={"Idempotency-Key": idem_key.upper()},
            json={
                **base_payload,
                # Equivalent normalized formats (whitespace / uppercase email / +05:30 offset)
                "full_name": "  Idempotent Guest ",
                "email": "IDEM.GUEST@example.com",
                "check_in_at": base_ci.astimezone(timezone(timedelta(hours=5, minutes=30))).isoformat(),
                "check_out_at": base_co.astimezone(timezone(timedelta(hours=5, minutes=30))).isoformat(),
            },
        )
        self.assertEqual(replay_resp.status_code, 200)
        replay_data = replay_resp.get_json()
        self.assertTrue(replay_data["idempotent_replay"])
        self.assertEqual(replay_data["booking"]["booking_reference"], booking_ref)
        replay_exp = datetime.fromisoformat(replay_data["guest_token_expires_at"])
        self.assertEqual(replay_exp, initial_exp)

        # Replay token works via X-Guest-Token header
        get_confirm = self.client.get(
            f"/api/public/bookings/{booking_ref}",
            headers={"X-Guest-Token": replay_data["guest_token"]},
        )
        self.assertEqual(get_confirm.status_code, 200)
        self.assertEqual(get_confirm.get_json()["booking"]["booking_reference"], booking_ref)

        # A NEW booking with a new key for the same contact from the SAME client IS blocked by contact rate limit (1/1)
        blocked_new = self.client.post(
            "/api/public/bookings",
            environ_base={"REMOTE_ADDR": "10.10.0.1"},
            headers={"Idempotency-Key": str(uuid.uuid4())},
            json={
                **base_payload,
                "check_in_at": (base_ci + timedelta(days=5)).isoformat(),
                "check_out_at": (base_co + timedelta(days=5)).isoformat(),
            },
        )
        self.assertEqual(blocked_new.status_code, 429)

        # 6. Replay succeeds even after check_in_at has passed into the past
        past_replay_now = base_ci + timedelta(minutes=15)
        with patch("app.services.booking_service.datetime") as mock_svc_dt:
            mock_svc_dt.now.return_value = past_replay_now
            mock_svc_dt.fromisoformat = datetime.fromisoformat
            mock_svc_dt.combine = datetime.combine
            late_replay = self.client.post(
                "/api/public/bookings",
                environ_base={"REMOTE_ADDR": "10.10.0.1"},
                headers={"Idempotency-Key": idem_key},
                json=base_payload,
            )
        self.assertEqual(late_replay.status_code, 200)
        self.assertTrue(late_replay.get_json()["idempotent_replay"])

        # 7. Same key with altered room, dates, guest contact, or special requests returns 409 mismatch
        mismatch_variants = [
            {**base_payload, "branch_id": self.branch_lbn.id, "room_id": self.room_lbn_201.id},
            {
                **base_payload,
                "check_in_at": (base_ci + timedelta(hours=6)).isoformat(),
                "check_out_at": (base_co + timedelta(hours=6)).isoformat(),
            },
            {**base_payload, "email": "other.person@example.com"},
            {**base_payload, "phone": "+91 9000011111"},
            {**base_payload, "full_name": "Different Name"},
            {**base_payload, "special_requests": "Different requests"},
        ]
        for variant in mismatch_variants:
            mismatch_resp = self.client.post(
                "/api/public/bookings",
                environ_base={"REMOTE_ADDR": "10.10.0.1"},
                headers={"Idempotency-Key": idem_key},
                json=variant,
            )
            self.assertEqual(mismatch_resp.status_code, 409)
            mismatch_body = mismatch_resp.get_json()
            self.assertEqual(mismatch_body["error"], "idempotency_payload_mismatch")
            self.assertNotIn(booking_ref, str(mismatch_body))

        # 8. Expired guest token boundary returns 410 without renewing token or creating duplicate
        after_expiry = initial_exp + timedelta(seconds=10)
        with patch("app.auth.guest_tokens.datetime") as mock_tok_dt:
            mock_tok_dt.now.return_value = after_expiry
            expired_replay = self.client.post(
                "/api/public/bookings",
                environ_base={"REMOTE_ADDR": "10.10.0.1"},
                headers={"Idempotency-Key": idem_key},
                json=base_payload,
            )
        self.assertEqual(expired_replay.status_code, 410)
        self.assertEqual(expired_replay.get_json()["error"], "idempotency_recovery_expired")

        # 9. IP rate limit remains effective across replay traffic
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_IP_MAX_REQUESTS"] = 2
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_CONTACT_MAX_REQUESTS"] = 10
        ip_flood_key = str(uuid.uuid4())
        for expected_status in (201, 200, 429):
            res = self.client.post(
                "/api/public/bookings",
                environ_base={"REMOTE_ADDR": "10.99.0.1"},
                headers={"Idempotency-Key": ip_flood_key},
                json={
                    **base_payload,
                    "check_in_at": (base_ci + timedelta(days=7)).isoformat(),
                    "check_out_at": (base_co + timedelta(days=7)).isoformat(),
                    "email": "ipflood@example.com",
                    "phone": "+91 9888877771",
                },
            )
            self.assertEqual(res.status_code, expected_status)

        # Confirm exact booking & notification counts for our idempotency test bookings
        self.assertEqual(
            db.session.query(Booking).filter_by(booking_reference=booking_ref).count(),
            1,
        )
        self.assertEqual(
            db.session.query(DashboardNotification).filter_by(booking_id=booking_id).count(),
            1,
        )

    def test_public_booking_idempotency_concurrency_rollback_and_restart(self):
        # Verify MySQL FOR UPDATE compilation remains preserved
        room_sql = str(
            db.select(Room)
            .where(Room.id == self.room_hyd_101.id)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        self.assertIn("FOR UPDATE", room_sql)

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "idempotency_concurrent_restart.db"
            db_uri = f"sqlite:///{db_path.as_posix()}?timeout=30"

            def build_app():
                return create_app(
                    {
                        "TESTING": True,
                        "SQLALCHEMY_DATABASE_URI": db_uri,
                        "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                        "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                        "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                    }
                )

            app1 = build_app()
            with app1.app_context():
                db.create_all()
                b = Branch(
                    name="Idem Branch",
                    code="HGR-IDM-01",
                    address="Road 1",
                    city="Hyderabad",
                    country="India",
                    phone="+91-40-22223333",
                    is_active=True,
                )
                db.session.add(b)
                db.session.flush()
                cat = RoomCategory(
                    branch_id=b.id,
                    name="Standard",
                    base_hourly_rate=Decimal("600.00"),
                    base_full_day_rate=Decimal("3600.00"),
                    max_occupancy=2,
                    min_booking_hours=1,
                    is_active=True,
                )
                db.session.add(cat)
                db.session.flush()
                r1 = Room(
                    branch_id=b.id,
                    category_id=cat.id,
                    room_number="101",
                    floor=1,
                    status="available",
                    is_active=True,
                )
                r2 = Room(
                    branch_id=b.id,
                    category_id=cat.id,
                    room_number="102",
                    floor=1,
                    status="available",
                    is_active=True,
                )
                db.session.add_all([r1, r2])
                db.session.commit()
                branch_id = b.id
                room1_id = r1.id
                room2_id = r2.id
                db.session.remove()

            # 1. Rollback leaves zero orphaned BookingIdempotencyRecord rows
            with app1.app_context():
                client = app1.test_client()
                ci = (datetime.now(timezone.utc) + timedelta(days=2)).replace(minute=0, second=0, microsecond=0)
                co = ci + timedelta(hours=2)
                rollback_key = str(uuid.uuid4())
                with patch(
                    "app.services.booking_service.build_confirmed_booking_notification",
                    side_effect=SQLAlchemyError("Simulated failure before commit"),
                ):
                    rb_resp = client.post(
                        "/api/public/bookings",
                        headers={"Idempotency-Key": rollback_key},
                        json={
                            "full_name": "Rollback Idem Guest",
                            "email": "rb.idem@example.com",
                            "phone": "+91 9666600001",
                            "branch_id": branch_id,
                            "room_id": room1_id,
                            "booking_type": "hourly",
                            "check_in_at": ci.isoformat(),
                            "check_out_at": co.isoformat(),
                        },
                    )
                self.assertEqual(rb_resp.status_code, 503)
                self.assertEqual(db.session.query(Booking).count(), 0)
                self.assertEqual(db.session.query(BookingIdempotencyRecord).count(), 0)
                db.session.remove()

            # 2. Concurrent identical requests with same Idempotency-Key produce 1 booking & 1 notification
            same_key = str(uuid.uuid4())
            shared_payload = {
                "full_name": "Concurrent Same Guest",
                "email": "conc.same@example.com",
                "phone": "+91 9666600002",
                "branch_id": branch_id,
                "room_id": room1_id,
                "booking_type": "hourly",
                "check_in_at": (ci + timedelta(days=1)).isoformat(),
                "check_out_at": (co + timedelta(days=1)).isoformat(),
            }
            serialize_lock = threading.Lock()
            orig_lock_room = avail_svc.lock_room_for_update

            def sqlite_lock_emulation(rid):
                serialize_lock.acquire()
                return orig_lock_room(rid)

            barrier1 = threading.Barrier(2)
            same_outcomes = []
            outcomes_lock = threading.Lock()

            def same_worker():
                c = app1.test_client()
                barrier1.wait(timeout=5)
                try:
                    with app1.app_context():
                        resp = c.post(
                            "/api/public/bookings",
                            headers={"Idempotency-Key": same_key},
                            json=shared_payload,
                        )
                        body = resp.get_json()
                        with outcomes_lock:
                            same_outcomes.append((resp.status_code, body["booking"]["booking_reference"]))
                finally:
                    if serialize_lock.locked():
                        serialize_lock.release()

            with patch(
                "app.services.availability.lock_room_for_update",
                side_effect=sqlite_lock_emulation,
            ):
                t1 = threading.Thread(target=same_worker)
                t2 = threading.Thread(target=same_worker)
                t1.start()
                t2.start()
                t1.join(timeout=10)
                t2.join(timeout=10)

            self.assertEqual(sorted(code for code, _ in same_outcomes), [200, 201])
            self.assertEqual(len({ref for _, ref in same_outcomes}), 1)
            won_ref = same_outcomes[0][1]

            # 3. Concurrent cross-room same-key different-payload requests cannot expose winner or create 2 bookings
            cross_key = str(uuid.uuid4())
            barrier2 = threading.Barrier(2)
            cross_outcomes = []

            def cross_worker(target_room_id: int, guest_suffix: str):
                c = app1.test_client()
                barrier2.wait(timeout=5)
                try:
                    with app1.app_context():
                        resp = c.post(
                            "/api/public/bookings",
                            headers={"Idempotency-Key": cross_key},
                            json={
                                "full_name": f"Cross Guest {guest_suffix}",
                                "email": f"cross.{guest_suffix}@example.com",
                                "phone": f"+91 966661110{guest_suffix}",
                                "branch_id": branch_id,
                                "room_id": target_room_id,
                                "booking_type": "hourly",
                                "check_in_at": (ci + timedelta(days=3)).isoformat(),
                                "check_out_at": (co + timedelta(days=3)).isoformat(),
                            },
                        )
                        with outcomes_lock:
                            cross_outcomes.append((resp.status_code, resp.get_json()))
                finally:
                    if serialize_lock.locked():
                        serialize_lock.release()

            with patch(
                "app.services.availability.lock_room_for_update",
                side_effect=sqlite_lock_emulation,
            ):
                ct1 = threading.Thread(target=cross_worker, args=(room1_id, "1"))
                ct2 = threading.Thread(target=cross_worker, args=(room2_id, "2"))
                ct1.start()
                ct2.start()
                ct1.join(timeout=10)
                ct2.join(timeout=10)

            self.assertEqual(sorted(code for code, _ in cross_outcomes), [201, 409])
            conflict_body = next(body for code, body in cross_outcomes if code == 409)
            winner_body = next(body for code, body in cross_outcomes if code == 201)
            self.assertEqual(conflict_body["error"], "idempotency_payload_mismatch")
            self.assertNotIn(winner_body["booking"]["booking_reference"], str(conflict_body))

            with app1.app_context():
                self.assertEqual(db.session.query(Booking).count(), 2)
                self.assertEqual(db.session.query(DashboardNotification).count(), 2)
                self.assertEqual(db.session.query(BookingIdempotencyRecord).count(), 2)
                db.session.remove()
                db.engine.dispose()

            # 4. Simulate application restart with a fresh Flask app instance -> replay recovers committed booking
            app2 = build_app()
            with app2.app_context():
                restart_client = app2.test_client()
                restart_replay = restart_client.post(
                    "/api/public/bookings",
                    headers={"Idempotency-Key": same_key},
                    json=shared_payload,
                )
                self.assertEqual(restart_replay.status_code, 200)
                restart_data = restart_replay.get_json()
                self.assertTrue(restart_data["idempotent_replay"])
                self.assertEqual(restart_data["booking"]["booking_reference"], won_ref)

                confirm_resp = restart_client.get(
                    f"/api/public/bookings/{won_ref}",
                    headers={"X-Guest-Token": restart_data["guest_token"]},
                )
                self.assertEqual(confirm_resp.status_code, 200)
                db.session.remove()
                db.engine.dispose()

    def test_public_booking_idempotency_snapshot_reset_and_zero_lazy_queries(self):
        from app.routes.public import _serialize_guest_booking
        from app.services.booking_service import (
            compute_public_booking_request_hash,
            execute_locked_booking_creation,
            resolve_or_create_guest_customer,
        )

        # 1. Verify prior unlocked read transaction ends before Room FOR UPDATE lock acquisition
        in_tx_at_lock_time = []
        orig_lock_room = avail_svc.lock_room_for_update
        ci = (datetime.now(timezone.utc) + timedelta(days=6)).replace(minute=0, second=0, microsecond=0)
        co = ci + timedelta(hours=3)
        snap_key = str(uuid.uuid4())
        snap_payload = {
            "full_name": "Snapshot Reset Guest",
            "email": "snapshot.reset@example.com",
            "phone": "+91 9777700001",
            "branch_id": self.branch_hyd.id,
            "room_id": self.room_hyd_101.id,
            "booking_type": "hourly",
            "check_in_at": ci.isoformat(),
            "check_out_at": co.isoformat(),
        }

        def _spy_lock(room_id):
            in_tx_at_lock_time.append(db.session().in_transaction())
            return orig_lock_room(room_id)

        with patch("app.services.availability.lock_room_for_update", side_effect=_spy_lock):
            resp = self.client.post(
                "/api/public/bookings",
                headers={"Idempotency-Key": snap_key},
                json=snap_payload,
            )
        self.assertEqual(resp.status_code, 201)
        self.assertEqual(in_tx_at_lock_time, [False])
        won_ref = resp.get_json()["booking"]["booking_reference"]

        # 2. Simulate pre-lock fast-path miss followed by concurrent same-room commit before Room lock
        req_hash = compute_public_booking_request_hash(
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_101.id,
            booking_type="hourly",
            booking_source="online",
            check_in_at=ci,
            check_out_at=co,
            guest_count=1,
            full_name="Snapshot Reset Guest",
            email="snapshot.reset@example.com",
            phone="+91 9777700001",
            special_requests=None,
        )
        # First fast-path misses inside route, then locked replay in execute_locked_booking_creation hits
        race_meta = {}
        with patch(
            "app.routes.public.resolve_public_booking_idempotency_replay",
            return_value=(None, None, None),
        ):
            race_replay = self.client.post(
                "/api/public/bookings",
                headers={"Idempotency-Key": snap_key},
                json=snap_payload,
            )
        self.assertEqual(race_replay.status_code, 200)
        self.assertTrue(race_replay.get_json()["idempotent_replay"])
        self.assertEqual(race_replay.get_json()["booking"]["booking_reference"], won_ref)

        # Same-key + different-payload race on same room returns 409 idempotency_payload_mismatch, NOT booking_conflict
        mismatch_payload = {
            **snap_payload,
            "special_requests": "Late night check-in",
        }
        with patch(
            "app.routes.public.resolve_public_booking_idempotency_replay",
            return_value=(None, None, None),
        ):
            race_mismatch = self.client.post(
                "/api/public/bookings",
                headers={"Idempotency-Key": snap_key},
                json=mismatch_payload,
            )
        self.assertEqual(race_mismatch.status_code, 409)
        self.assertEqual(race_mismatch.get_json()["error"], "idempotency_payload_mismatch")

        # 3. Verify execute_locked_booking_creation replay returns unexpired ORM graph (0 SQL queries on serialize)
        replay_booking, replay_err = execute_locked_booking_creation(
            room_id=self.room_hyd_101.id,
            supplied_branch_id=self.branch_hyd.id,
            require_branch_match=True,
            booking_type="hourly",
            booking_source="online",
            check_in_at=ci,
            check_out_at=co,
            guest_count=1,
            special_requests=None,
            status="confirmed",
            resolve_customer_fn=lambda: (
                resolve_or_create_guest_customer(
                    "Snapshot Reset Guest",
                    "snapshot.reset@example.com",
                    "+91 9777700001",
                )[0].id,
                None,
            ),
            guest_snapshot=(
                "Snapshot Reset Guest",
                "snapshot.reset@example.com",
                "+91 9777700001",
            ),
            create_notification=True,
            idempotency_key=snap_key,
            request_hash=req_hash,
            idempotency_meta=race_meta,
        )
        self.assertIsNone(replay_err)
        self.assertTrue(race_meta["idempotent_replay"])

        lazy_queries = []

        def _count_queries(conn, cursor, statement, parameters, context, executemany):
            lazy_queries.append(statement)

        event.listen(db.engine, "before_cursor_execute", _count_queries)
        try:
            serialized = _serialize_guest_booking(replay_booking)
        finally:
            event.remove(db.engine, "before_cursor_execute", _count_queries)

        self.assertEqual(serialized["booking_reference"], won_ref)
        self.assertEqual(serialized["room"]["room_number"], "101")
        self.assertEqual(serialized["branch"]["code"], self.branch_hyd.code)
        self.assertEqual(len(lazy_queries), 0)

    def test_auto_cancel_resets_snapshot_for_first_and_subsequent_candidates(self):
        # Create two unpaid confirmed bookings overdue for auto-cancellation
        u = User(
            full_name="Overdue Guest",
            email="overdue.snap@example.com",
            phone="+91-9888800001",
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        db.session.add(u)
        db.session.flush()
        past_ci_1 = datetime(2026, 12, 1, 8, 0, tzinfo=timezone.utc)
        past_ci_2 = datetime(2026, 12, 2, 8, 0, tzinfo=timezone.utc)
        b1 = Booking(
            booking_reference="HGR-SNAP-001",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_101.id,
            user_id=u.id,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=past_ci_1,
            check_out_at=past_ci_1 + timedelta(hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        b2 = Booking(
            booking_reference="HGR-SNAP-002",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_101.id,
            user_id=u.id,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=past_ci_2,
            check_out_at=past_ci_2 + timedelta(hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        db.session.add_all([b1, b2])
        db.session.commit()

        in_tx_at_candidate_lock = []
        orig_lock_pair = avail_svc.lock_room_and_booking

        def _spy_candidate_lock(bid, rid):
            in_tx_at_candidate_lock.append(db.session().in_transaction())
            return orig_lock_pair(bid, rid)

        with patch("app.services.availability.lock_room_and_booking", side_effect=_spy_candidate_lock):
            result = cancel_expired_unpaid_bookings(
                grace_minutes=30,
                reference_time=datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc),
            )

        self.assertEqual(in_tx_at_candidate_lock, [False, False])
        self.assertEqual(len(result["cancelled_booking_ids"]), 2)

    def test_status_change_after_availability_get_rejected_without_side_effects(self):
        # Future whole-hour slot in IST (+2 days)
        now_hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        ci = now_hour + timedelta(days=2)
        co = ci + timedelta(hours=2)

        # 1) Availability GET initially confirms room_hyd_101 is available
        avail_resp = self.client.get(
            f"/api/public/availability?room_id={self.room_hyd_101.id}"
            f"&booking_type=hourly&check_in_at={ci.isoformat().replace('+00:00', 'Z')}"
            f"&check_out_at={co.isoformat().replace('+00:00', 'Z')}&guest_count=1"
        )
        self.assertEqual(avail_resp.status_code, 200)
        avail_rooms = avail_resp.get_json()["available_rooms"]
        self.assertEqual([r["id"] for r in avail_rooms], [self.room_hyd_101.id])
        self.assertIs(avail_rooms[0]["is_operationally_bookable"], True)

        # 2) Operational status transitions to cleaning before booking POST arrives
        room_row = db.session.get(Room, self.room_hyd_101.id)
        room_row.status = "cleaning"
        db.session.commit()

        # Public listing omits room_hyd_101; direct detail reports is_operationally_bookable=False
        list_resp = self.client.get("/api/public/rooms")
        self.assertNotIn(self.room_hyd_101.id, {r["id"] for r in list_resp.get_json()["rooms"]})
        detail_resp = self.client.get(f"/api/public/rooms/{self.room_hyd_101.id}")
        self.assertEqual(detail_resp.status_code, 200)
        self.assertIs(detail_resp.get_json()["room"]["is_operationally_bookable"], False)

        # 3) Authoritative POST /api/public/bookings rejects with 409 room_unavailable and leaves 0 rows
        idem_key = str(uuid.uuid4())
        post_resp = self.client.post(
            "/api/public/bookings",
            headers={"Idempotency-Key": idem_key},
            json={
                "full_name": "Late Status Guest",
                "email": "latestatus@example.com",
                "phone": "+91-9899900011",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 1,
            },
        )
        self.assertEqual(post_resp.status_code, 409)
        self.assertEqual(post_resp.get_json()["error"], "room_unavailable")
        self.assertEqual(
            db.session.execute(db.select(db.func.count()).select_from(Booking)).scalar_one(),
            0,
        )
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count()).select_from(DashboardNotification)
            ).scalar_one(),
            0,
        )
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count()).select_from(BookingIdempotencyRecord)
            ).scalar_one(),
            0,
        )

        # 4) Separate committed booking under an idempotency key remains atomic and replays safely
        ci_ok = ci + timedelta(days=1)
        co_ok = ci_ok + timedelta(hours=2)
        room_201_key = str(uuid.uuid4())
        payload_ok = {
            "full_name": "Atomic Replay Guest",
            "email": "atomicreplay@example.com",
            "phone": "+91-9899900022",
            "branch_id": self.branch_lbn.id,
            "room_id": self.room_lbn_201.id,
            "booking_type": "hourly",
            "check_in_at": ci_ok.isoformat(),
            "check_out_at": co_ok.isoformat(),
            "guest_count": 1,
        }
        create_resp = self.client.post(
            "/api/public/bookings",
            headers={"Idempotency-Key": room_201_key},
            json=payload_ok,
        )
        self.assertEqual(create_resp.status_code, 201)
        won_ref = create_resp.get_json()["booking"]["booking_reference"]

        # Even if room_lbn_201 later moves to cleaning, replaying the exact same key recovers original booking
        db.session.get(Room, self.room_lbn_201.id).status = "cleaning"
        db.session.commit()
        replay_resp = self.client.post(
            "/api/public/bookings",
            headers={"Idempotency-Key": room_201_key},
            json=payload_ok,
        )
        self.assertEqual(replay_resp.status_code, 200)
        self.assertTrue(replay_resp.get_json()["idempotent_replay"])
        self.assertEqual(replay_resp.get_json()["booking"]["booking_reference"], won_ref)
        self.assertEqual(
            db.session.execute(db.select(db.func.count()).select_from(Booking)).scalar_one(),
            1,
        )
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count()).select_from(DashboardNotification)
            ).scalar_one(),
            1,
        )
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count()).select_from(BookingIdempotencyRecord)
            ).scalar_one(),
            1,
        )

    def test_phone_e164_normalization_legacy_matching_protection_and_concurrency_recovery(self):
        from sqlalchemy.exc import IntegrityError as SAIntegrityError

        from app.services.booking_service import (
            compute_public_booking_legacy_request_hash,
            execute_locked_booking_creation,
            resolve_or_create_guest_customer,
        )

        now_hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        ci_1 = now_hour + timedelta(days=4)
        co_1 = ci_1 + timedelta(hours=2)
        ci_2 = ci_1 + timedelta(hours=4)
        co_2 = ci_2 + timedelta(hours=2)
        ci_3 = ci_1 + timedelta(days=1)
        co_3 = ci_3 + timedelta(hours=2)

        # 1) Ambiguous '091...', unprefixed without country, and invalid chars/lengths rejected cleanly
        bad_cases = (
            {"phone": "0919876543210", "phone_country": "IN"},
            {"phone": "091 9876543210"},
            {"phone": "9876543210"},  # No invisible backend India default
            {"phone": "123", "phone_country": "IN"},
            {"phone": "98765abc10", "phone_country": "IN"},
            {"phone": "9876543210", "phone_country": "ZZ"},
        )
        for bad_phone_fields in bad_cases:
            res = self.client.post(
                "/api/public/bookings",
                json={
                    "full_name": "Invalid Phone Guest",
                    "email": "invalid.phone@example.com",
                    "branch_id": self.branch_hyd.id,
                    "room_id": self.room_hyd_101.id,
                    "booking_type": "hourly",
                    "check_in_at": ci_1.isoformat(),
                    "check_out_at": co_1.isoformat(),
                    **bad_phone_fields,
                },
            )
            self.assertEqual(res.status_code, 400, f"Expected 400 for {bad_phone_fields}")
            self.assertEqual(res.get_json()["error"], "validation_error")
            if bad_phone_fields.get("phone", "").startswith("091"):
                self.assertIn("+91", res.get_json()["message"])

        # 2) First guest booking using local Indian format + explicit country stores canonical E.164
        b1_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Kiran Rao",
                "email": "kiran.rao@example.com",
                "phone": "98765 43210",
                "phone_country": "IN",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_1.isoformat(),
                "check_out_at": co_1.isoformat(),
            },
        )
        self.assertEqual(b1_resp.status_code, 201)
        b1_data = b1_resp.get_json()["booking"]
        self.assertEqual(b1_data["guest"]["phone"], "+919876543210")

        kiran_user = db.session.execute(
            db.select(User).where(User.email == "kiran.rao@example.com")
        ).scalar_one()
        self.assertEqual(kiran_user.phone, "+919876543210")
        self.assertEqual(kiran_user.phone_e164, "+919876543210")

        # 3) Equivalent Indian format (+91 overriding US dropdown) reuses same passwordless guest
        b2_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Kiran Rao",
                "email": "kiran.rao@example.com",
                "phone": "+91-98765-43210",
                "phone_country": "US",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_2.isoformat(),
                "check_out_at": co_2.isoformat(),
            },
        )
        self.assertEqual(b2_resp.status_code, 201)
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count())
                .select_from(User)
                .where(User.phone_e164 == "+919876543210")
            ).scalar_one(),
            1,
        )

        # 4) Same canonical phone + updated email -> 201 Created (contact update permitted)
        diff_email_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Kiran Rao",
                "email": "kiran.updated@example.com",
                "phone": "+919876543210",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_3.isoformat(),
                "check_out_at": co_3.isoformat(),
            },
        )
        self.assertEqual(diff_email_resp.status_code, 201)
        self.assertEqual(
            diff_email_resp.get_json()["booking"]["guest"]["email"],
            "kiran.updated@example.com",
        )

        # 5) Same updated email + updated phone -> 201 Created (phone update permitted)
        diff_phone_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Kiran Rao",
                "email": "kiran.updated@example.com",
                "phone": "+919876543219",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": (ci_3 + timedelta(hours=4)).isoformat(),
                "check_out_at": (co_3 + timedelta(hours=4)).isoformat(),
            },
        )
        self.assertEqual(diff_phone_resp.status_code, 201)
        self.assertEqual(
            diff_phone_resp.get_json()["booking"]["guest"]["phone"],
            "+919876543219",
        )

        # 6) International numbers (+1 US local + country) normalize to E.164 without adding +91
        us_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Alex Morgan",
                "email": "alex.us@example.com",
                "phone": "415 555 0100",
                "phone_country": "US",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "hourly",
                "check_in_at": ci_1.isoformat(),
                "check_out_at": co_1.isoformat(),
            },
        )
        self.assertEqual(us_resp.status_code, 201)
        self.assertEqual(us_resp.get_json()["booking"]["guest"]["phone"], "+14155550100")

        # 7) Protected registered & staff accounts matched via equivalent phone format are rejected
        for protected_email, protected_phone in (
            ("registered.cust@example.com", "9111100001"),
            ("hyd@hotelhgrand.in", "040 4000 1001"),
        ):
            prot_resp = self.client.post(
                "/api/public/bookings",
                json={
                    "full_name": "Probe",
                    "email": protected_email,
                    "phone": protected_phone,
                    "phone_country": "IN",
                    "branch_id": self.branch_lbn.id,
                    "room_id": self.room_lbn_201.id,
                    "booking_type": "hourly",
                    "check_in_at": ci_2.isoformat(),
                    "check_out_at": co_2.isoformat(),
                },
            )
            self.assertEqual(prot_resp.status_code, 409)
            self.assertEqual(prot_resp.get_json()["error"], "guest_contact_unavailable")

        # 8) Legacy '+'-prefixed passwordless user reused safely without altering users.phone;
        # unprefixed legacy user and colliding legacy canonical pairs are rejected cleanly
        legacy_plus = User(
            full_name="Legacy Plus",
            email="legacy.plus@example.com",
            phone="+91-98444-11122",
            phone_e164=None,
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        legacy_unprefixed = User(
            full_name="Legacy Unprefixed",
            email="legacy.unpref@example.com",
            phone="9855500001",
            phone_e164=None,
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        legacy_col_a = User(
            full_name="Legacy Col A",
            email="col.a@example.com",
            phone="+91 98666 11122",
            phone_e164=None,
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        legacy_col_b = User(
            full_name="Legacy Col B",
            email="col.b@example.com",
            phone="+91-98666-11122",
            phone_e164=None,
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        db.session.add_all([legacy_plus, legacy_unprefixed, legacy_col_a, legacy_col_b])
        db.session.commit()

        legacy_reuse_resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Legacy Plus",
                "email": "legacy.plus@example.com",
                "phone": "9844411122",
                "phone_country": "IN",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "hourly",
                "check_in_at": ci_3.isoformat(),
                "check_out_at": co_3.isoformat(),
            },
        )
        self.assertEqual(legacy_reuse_resp.status_code, 201)
        db.session.refresh(legacy_plus)
        self.assertEqual(legacy_plus.phone, "+91-98444-11122")
        self.assertIsNone(legacy_plus.phone_e164)

        unpref_ok = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Legacy Unprefixed",
                "email": "legacy.unpref@example.com",
                "phone": "+919855500001",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "hourly",
                "check_in_at": (ci_3 + timedelta(days=1)).isoformat(),
                "check_out_at": (co_3 + timedelta(days=1)).isoformat(),
            },
        )
        self.assertEqual(unpref_ok.status_code, 201)

        col_ok = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Legacy Col A",
                "email": "col.a@example.com",
                "phone": "+919866611122",
                "branch_id": self.branch_lbn.id,
                "room_id": self.room_lbn_201.id,
                "booking_type": "hourly",
                "check_in_at": (ci_3 + timedelta(days=2)).isoformat(),
                "check_out_at": (co_3 + timedelta(days=2)).isoformat(),
            },
        )
        self.assertEqual(col_ok.status_code, 201)

        # 9) Legacy v1 raw-phone idempotency replay & different phone mismatch check
        ci_idem = ci_1 + timedelta(days=5)
        co_idem = ci_idem + timedelta(hours=2)
        v1_key = str(uuid.uuid4())
        v1_raw_phone = "+91 98333 44556"
        v1_user = User(
            full_name="Legacy Idem Guest",
            email="legacy.idem@example.com",
            phone="+919833344556",
            phone_e164="+919833344556",
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        db.session.add(v1_user)
        db.session.flush()
        v1_bk = Booking(
            booking_reference="HGR-V1-IDEM",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_101.id,
            user_id=v1_user.id,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=ci_idem,
            check_out_at=co_idem,
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
            guest_name="Legacy Idem Guest",
            guest_email="legacy.idem@example.com",
            guest_phone=v1_raw_phone,
        )
        db.session.add(v1_bk)
        db.session.flush()
        v1_hash = compute_public_booking_legacy_request_hash(
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd_101.id,
            booking_type="hourly",
            booking_source="online",
            check_in_at=ci_idem,
            check_out_at=co_idem,
            guest_count=1,
            full_name="Legacy Idem Guest",
            email="legacy.idem@example.com",
            phone=v1_raw_phone,
            special_requests=None,
        )
        v1_exp = ci_idem + timedelta(minutes=30)
        db.session.add(
            BookingIdempotencyRecord(
                idempotency_key=v1_key,
                request_hash=v1_hash,
                booking_id=v1_bk.id,
                token_expires_at=v1_exp,
            )
        )
        db.session.commit()

        v1_replay = self.client.post(
            "/api/public/bookings",
            headers={"Idempotency-Key": v1_key},
            json={
                "full_name": "Legacy Idem Guest",
                "email": "legacy.idem@example.com",
                "phone": v1_raw_phone,
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_idem.isoformat(),
                "check_out_at": co_idem.isoformat(),
            },
        )
        self.assertEqual(v1_replay.status_code, 200)
        self.assertTrue(v1_replay.get_json()["idempotent_replay"])
        self.assertEqual(v1_replay.get_json()["booking"]["booking_reference"], "HGR-V1-IDEM")

        v1_diff_phone = self.client.post(
            "/api/public/bookings",
            headers={"Idempotency-Key": v1_key},
            json={
                "full_name": "Legacy Idem Guest",
                "email": "legacy.idem@example.com",
                "phone": "+919833344559",
                "branch_id": self.branch_hyd.id,
                "room_id": self.room_hyd_101.id,
                "booking_type": "hourly",
                "check_in_at": ci_idem.isoformat(),
                "check_out_at": co_idem.isoformat(),
            },
        )
        self.assertEqual(v1_diff_phone.status_code, 409)
        self.assertEqual(v1_diff_phone.get_json()["error"], "idempotency_payload_mismatch")

        # 10) Concurrency recovery: IntegrityError on users.phone_e164 rolls back full tx,
        # retries once on fresh snapshot, and reuses the committed passwordless guest cleanly
        ci_race = ci_1 + timedelta(days=7)
        co_race = ci_race + timedelta(hours=2)
        resolve_calls = {"n": 0}

        def _racy_resolver():
            resolve_calls["n"] += 1
            if resolve_calls["n"] == 1:
                winner = User(
                    full_name="Race Guest",
                    email="race.guest@example.com",
                    phone="+919822233445",
                    phone_e164="+919822233445",
                    role="customer",
                    branch_id=None,
                    password_hash=None,
                    is_active=True,
                )
                db.session.add(winner)
                db.session.flush()
                db.session.commit()
                raise SAIntegrityError(
                    "INSERT INTO users ...",
                    {},
                    Exception("UNIQUE constraint failed: users.phone_e164"),
                )
            u, err = resolve_or_create_guest_customer(
                "Race Guest",
                "race.guest@example.com",
                "9822233445",
                phone_country="IN",
                branch_id=self.branch_hyd.id,
                room_id=self.room_hyd_101.id,
            )
            return (u.id if u else None), err

        race_bk, race_err = execute_locked_booking_creation(
            room_id=self.room_hyd_101.id,
            supplied_branch_id=self.branch_hyd.id,
            require_branch_match=True,
            booking_type="hourly",
            booking_source="online",
            check_in_at=ci_race,
            check_out_at=co_race,
            guest_count=1,
            special_requests=None,
            status="confirmed",
            resolve_customer_fn=_racy_resolver,
            guest_snapshot=("Race Guest", "race.guest@example.com", "+919822233445"),
            create_notification=True,
        )
        self.assertIsNone(race_err)
        self.assertIsNotNone(race_bk)
        self.assertEqual(resolve_calls["n"], 2)
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count())
                .select_from(User)
                .where(User.phone_e164 == "+919822233445")
            ).scalar_one(),
            1,
        )

    def test_case_insensitive_email_and_indian_ten_digit_phone_booking_with_idempotency(self):
        from app.services.booking_service import resolve_or_create_guest_customer

        existing_guest = User(
            full_name="Case Phone Guest",
            email="mixed.guest@example.com",
            phone="+919876501234",
            phone_e164="+919876501234",
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        db.session.add(existing_guest)
        db.session.commit()

        matched, err = resolve_or_create_guest_customer(
            "Case Phone Guest",
            " MIXED.Guest@Example.COM ",
            "9876501234",
            phone_country="IN",
            branch_id=self.branch_hyd.id,
        )
        self.assertIsNone(err)
        self.assertIsNotNone(matched)
        self.assertEqual(matched.id, existing_guest.id)

        ci = (datetime.now(timezone.utc) + timedelta(days=3)).replace(
            hour=9, minute=0, second=0, microsecond=0
        )
        co = ci + timedelta(hours=2)
        idem_key = str(uuid.uuid4())
        payload = {
            "branch_id": self.branch_hyd.id,
            "category_id": self.cat_hyd_priced.id,
            "booking_type": "hourly",
            "booking_source": "online",
            "check_in_at": ci.isoformat(),
            "check_out_at": co.isoformat(),
            "guest_count": 2,
            "full_name": "Indian Mobile Guest",
            "email": "  Fresh.Guest@Example.COM ",
            "phone": "9876504321",
            "phone_country": "IN",
        }
        r1 = self.client.post(
            "/api/public/bookings",
            headers={"Idempotency-Key": idem_key},
            json=payload,
        )
        self.assertEqual(r1.status_code, 201, r1.get_data(as_text=True))
        ref = r1.get_json()["booking"]["booking_reference"]
        self.assertEqual(r1.get_json()["booking"]["guest"]["email"], "fresh.guest@example.com")
        self.assertEqual(r1.get_json()["booking"]["guest"]["phone"], "+919876504321")
        self.assertEqual(r1.get_json()["booking"]["payment_status"], "unpaid")

        r2 = self.client.post(
            "/api/public/bookings",
            headers={"Idempotency-Key": idem_key},
            json=payload,
        )
        self.assertEqual(r2.status_code, 200)
        self.assertTrue(r2.get_json()["idempotent_replay"])
        self.assertEqual(r2.get_json()["booking"]["booking_reference"], ref)
        self.assertEqual(
            db.session.execute(
                db.select(db.func.count())
                .select_from(Booking)
                .where(Booking.booking_reference == ref)
            ).scalar_one(),
            1,
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
