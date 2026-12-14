import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

from unittest.mock import patch

from sqlalchemy import event
from sqlalchemy.dialects import mysql
from sqlalchemy.engine import Engine
from sqlalchemy.exc import OperationalError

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


class TestPaymentsAPI(unittest.TestCase):
    """Isolated tests for Day 6 payment management APIs."""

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

        self.room_hyd = Room(
            branch_id=self.branch_hyd.id,
            category_id=self.cat_hyd.id,
            room_number="101",
            floor=1,
            status="available",
            is_active=True,
        )
        self.room_blr = Room(
            branch_id=self.branch_blr.id,
            category_id=self.cat_blr.id,
            room_number="201",
            floor=2,
            status="available",
            is_active=True,
        )
        db.session.add_all([self.room_hyd, self.room_blr])
        db.session.flush()

        self.owner = self._create_user("owner@hotelhgrand.in", "owner")
        self.hyd_mgr = self._create_user("hyd@hotelhgrand.in", "branch_manager", self.branch_hyd.id)
        self.blr_mgr = self._create_user("blr@hotelhgrand.in", "branch_manager", self.branch_blr.id)
        self.cust_1 = self._create_user("cust1@example.com", "customer", phone="+91-9000000001")
        self.cust_2 = self._create_user("cust2@example.com", "customer", phone="+91-9000000002")

        t0 = datetime(2026, 12, 10, 10, 0, tzinfo=timezone.utc)
        # HYD booking for cust_1: 3h * 750 = 2250.00
        self.booking_hyd_c1 = Booking(
            booking_reference="HGR-TEST-HYD-1",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd.id,
            user_id=self.cust_1.id,
            booking_type="hourly",
            status="confirmed",
            check_in_at=t0,
            check_out_at=t0 + timedelta(hours=3),
            guest_count=2,
            duration_units=3,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("2250.00"),
        )
        # HYD booking for cust_2: 2h * 750 = 1500.00
        self.booking_hyd_c2 = Booking(
            booking_reference="HGR-TEST-HYD-2",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd.id,
            user_id=self.cust_2.id,
            booking_type="hourly",
            status="pending",
            check_in_at=t0 + timedelta(days=1),
            check_out_at=t0 + timedelta(days=1, hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        # BLR booking for cust_1: 1 day * 7000 = 7000.00
        self.booking_blr_c1 = Booking(
            booking_reference="HGR-TEST-BLR-1",
            branch_id=self.branch_blr.id,
            room_id=self.room_blr.id,
            user_id=self.cust_1.id,
            booking_type="full_day",
            status="confirmed",
            check_in_at=t0 + timedelta(days=2),
            check_out_at=t0 + timedelta(days=3),
            guest_count=2,
            duration_units=1,
            unit_rate=Decimal("7000.00"),
            total_amount=Decimal("7000.00"),
        )
        # Cancelled and no_show bookings for cust_1 in HYD
        self.booking_cancelled = Booking(
            booking_reference="HGR-TEST-CAN-1",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd.id,
            user_id=self.cust_1.id,
            booking_type="hourly",
            status="cancelled",
            check_in_at=t0 + timedelta(days=4),
            check_out_at=t0 + timedelta(days=4, hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        self.booking_noshow = Booking(
            booking_reference="HGR-TEST-NS-1",
            branch_id=self.branch_hyd.id,
            room_id=self.room_hyd.id,
            user_id=self.cust_1.id,
            booking_type="hourly",
            status="no_show",
            check_in_at=t0 + timedelta(days=5),
            check_out_at=t0 + timedelta(days=5, hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        db.session.add_all(
            [
                self.booking_hyd_c1,
                self.booking_hyd_c2,
                self.booking_blr_c1,
                self.booking_cancelled,
                self.booking_noshow,
            ]
        )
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

    def test_successful_creation_methods_and_customer_pending_only_restriction(self):
        # Unauthenticated denied across all endpoints
        self.assertEqual(self.client.post("/api/payments", json={}).status_code, 401)
        self.assertEqual(self.client.get("/api/payments").status_code, 401)
        self.assertEqual(self.client.get("/api/payments/1").status_code, 401)
        self.assertEqual(self.client.patch("/api/payments/1/status", json={}).status_code, 401)
        self.assertEqual(self.client.post("/api/payments/1/refund", json={}).status_code, 401)
        self.assertEqual(self.client.get(f"/api/bookings/{self.booking_hyd_c1.id}/payments").status_code, 401)
        self.assertEqual(self.client.get("/api/payments/summary").status_code, 401)

        # Customer creates pending payment (default status) and forged ownership fields are ignored
        resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "user_id": self.cust_2.id,
                "branch_id": self.branch_blr.id,
                "amount": 500.00,
                "currency": "inr",
                "payment_method": "upi",
                "transaction_reference": "UPI-REF-001",
                "notes": "Advance attempt",
            },
        )
        self.assertEqual(resp.status_code, 201)
        p1 = resp.get_json()["payment"]
        self.assertEqual(p1["status"], "pending")
        self.assertEqual(p1["currency"], "INR")
        self.assertEqual(p1["user_id"], self.cust_1.id)
        self.assertEqual(p1["branch_id"], self.branch_hyd.id)
        self.assertIsNone(p1["paid_at"])
        self.assertEqual(p1["refunded_amount"], 0.0)

        # Customer cannot mark payment completed, failed, or refunded at creation
        for disallowed_status in ("completed", "failed", "refunded", "partially_refunded"):
            denied = self.client.post(
                "/api/payments",
                headers=self._auth(self.cust1_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": 250.00,
                    "payment_method": "card",
                    "status": disallowed_status,
                },
            )
            self.assertEqual(denied.status_code, 403)

        # Customer cannot transition status or initiate refund
        self.assertEqual(
            self.client.patch(
                f"/api/payments/{p1['id']}/status",
                headers=self._auth(self.cust1_tok),
                json={"status": "completed"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                f"/api/payments/{p1['id']}/refund",
                headers=self._auth(self.cust1_tok),
                json={"refund_amount": 100.00},
            ).status_code,
            403,
        )

        # Staff (branch_manager & owner) can record completed desk payments across all 5 methods
        for idx, method in enumerate(("card", "upi", "cash", "bank_transfer", "wallet"), start=1):
            desk = self.client.post(
                "/api/payments",
                headers=self._auth(self.hyd_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": "200.00",
                    "payment_method": method,
                    "status": "completed",
                    "transaction_reference": f"DESK-{idx}" if method != "cash" else "   ",
                },
            )
            self.assertEqual(desk.status_code, 201)
            desk_p = desk.get_json()["payment"]
            self.assertEqual(desk_p["status"], "completed")
            self.assertEqual(desk_p["payment_method"], method)
            self.assertIsNotNone(desk_p["paid_at"])
            self.assertEqual(desk_p["user_id"], self.cust_1.id)
            self.assertEqual(desk_p["branch_id"], self.branch_hyd.id)

        # Staff cannot create a payment directly in terminal/refund statuses
        for bad_init in ("failed", "refunded", "partially_refunded"):
            bad_resp = self.client.post(
                "/api/payments",
                headers=self._auth(self.owner_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": 100.00,
                    "payment_method": "cash",
                    "status": bad_init,
                },
            )
            self.assertEqual(bad_resp.status_code, 400)

    def test_role_isolation_owner_multibranch_and_customer_ownership(self):
        # HYD manager records completed payment for cust_1 in HYD
        hyd_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 1000.00,
                "payment_method": "cash",
                "status": "completed",
            },
        )
        self.assertEqual(hyd_resp.status_code, 201)
        hyd_pid = hyd_resp.get_json()["payment"]["id"]

        # Owner records completed payment for cust_1 in BLR
        blr_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.owner_tok),
            json={
                "booking_id": self.booking_blr_c1.id,
                "amount": 2000.00,
                "payment_method": "card",
                "status": "completed",
            },
        )
        self.assertEqual(blr_resp.status_code, 201)
        blr_pid = blr_resp.get_json()["payment"]["id"]

        # HYD manager creates pending payment for cust_2 in HYD
        c2_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c2.id,
                "amount": 500.00,
                "payment_method": "upi",
                "status": "pending",
            },
        )
        self.assertEqual(c2_resp.status_code, 201)
        c2_pid = c2_resp.get_json()["payment"]["id"]

        # Cross-branch denials for HYD and BLR managers
        self.assertEqual(
            self.client.post(
                "/api/payments",
                headers=self._auth(self.hyd_tok),
                json={
                    "booking_id": self.booking_blr_c1.id,
                    "amount": 500.00,
                    "payment_method": "cash",
                    "status": "completed",
                },
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/payments/{blr_pid}", headers=self._auth(self.hyd_tok)).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/payments/{hyd_pid}", headers=self._auth(self.blr_tok)).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/payments/{c2_pid}/status",
                headers=self._auth(self.blr_tok),
                json={"status": "completed"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                f"/api/payments/{blr_pid}/refund",
                headers=self._auth(self.hyd_tok),
                json={"refund_amount": 100.00},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/bookings/{self.booking_blr_c1.id}/payments",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/payments?branch_id={self.branch_blr.id}",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )

        # HYD manager listing only returns HYD payments (hyd_pid and c2_pid)
        hyd_list = self.client.get("/api/payments", headers=self._auth(self.hyd_tok))
        self.assertEqual(hyd_list.status_code, 200)
        self.assertEqual({p["id"] for p in hyd_list.get_json()["payments"]}, {hyd_pid, c2_pid})

        # Owner listing returns all branches and can filter by branch_id
        owner_all = self.client.get("/api/payments", headers=self._auth(self.owner_tok))
        self.assertEqual(owner_all.status_code, 200)
        self.assertEqual({p["id"] for p in owner_all.get_json()["payments"]}, {hyd_pid, blr_pid, c2_pid})

        owner_blr = self.client.get(
            f"/api/payments?branch_id={self.branch_blr.id}",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(owner_blr.status_code, 200)
        self.assertEqual([p["id"] for p in owner_blr.get_json()["payments"]], [blr_pid])

        # Customer ownership isolation
        self.assertEqual(
            self.client.post(
                "/api/payments",
                headers=self._auth(self.cust2_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": 100.00,
                    "payment_method": "upi",
                },
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/payments/{c2_pid}", headers=self._auth(self.cust1_tok)).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/payments?user_id={self.cust_2.id}",
                headers=self._auth(self.cust1_tok),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/bookings/{self.booking_hyd_c2.id}/payments",
                headers=self._auth(self.cust1_tok),
            ).status_code,
            403,
        )

        cust1_list = self.client.get("/api/payments", headers=self._auth(self.cust1_tok))
        self.assertEqual(cust1_list.status_code, 200)
        self.assertEqual({p["id"] for p in cust1_list.get_json()["payments"]}, {hyd_pid, blr_pid})

    def test_invalid_amounts_methods_currencies_and_disallowed_bookings(self):
        # Invalid amounts: 0, negative, >2 decimal places, non-numeric, bool, None, > Numeric(10, 2) max
        bad_amounts = [0, 0.0, "0.00", -10, "-0.01", 10.123, "10.005", "0.001", "abc", True, None, 100000000.00, "1e-4"]
        for bad in bad_amounts:
            resp = self.client.post(
                "/api/payments",
                headers=self._auth(self.cust1_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": bad,
                    "payment_method": "upi",
                },
            )
            self.assertEqual(resp.status_code, 400, f"Expected 400 for amount={bad!r}")

        # Invalid payment methods
        for bad_method in ("bitcoin", "cheque", "", None, 123):
            resp = self.client.post(
                "/api/payments",
                headers=self._auth(self.cust1_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": 100.00,
                    "payment_method": bad_method,
                },
            )
            self.assertEqual(resp.status_code, 400)

        # Invalid currencies (INR only)
        for bad_currency in ("USD", "EUR", "GBP", "", 840):
            resp = self.client.post(
                "/api/payments",
                headers=self._auth(self.cust1_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": 100.00,
                    "payment_method": "card",
                    "currency": bad_currency,
                },
            )
            self.assertEqual(resp.status_code, 400)

        # Cancelled and no-show bookings rejected (409)
        for dead_booking in (self.booking_cancelled, self.booking_noshow):
            resp = self.client.post(
                "/api/payments",
                headers=self._auth(self.owner_tok),
                json={
                    "booking_id": dead_booking.id,
                    "amount": 100.00,
                    "payment_method": "cash",
                    "status": "completed",
                },
            )
            self.assertEqual(resp.status_code, 409)
            self.assertEqual(resp.get_json()["error"], "invalid_booking_status")

        # Model invariant: Payment.user_id must match Booking.user_id
        mismatched = Payment(
            booking_id=self.booking_hyd_c1.id,
            branch_id=self.branch_hyd.id,
            user_id=self.cust_2.id,
            amount=Decimal("100.00"),
            payment_method="upi",
        )
        db.session.add(mismatched)
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

    def test_status_transitions_completion_failure_and_overpayment_prevention(self):
        # Single payment exceeding booking_total (2250.00) is rejected
        over = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 2250.01,
                "payment_method": "card",
            },
        )
        self.assertEqual(over.status_code, 409)
        self.assertEqual(over.get_json()["error"], "overpayment")

        # Two competing pending payments of 2250.00 each (pending does not reduce balance)
        p_a = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 2250.00,
                "payment_method": "upi",
            },
        )
        p_b = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 2250.00,
                "payment_method": "card",
            },
        )
        self.assertEqual(p_a.status_code, 201)
        self.assertEqual(p_b.status_code, 201)
        pid_a = p_a.get_json()["payment"]["id"]
        pid_b = p_b.get_json()["payment"]["id"]

        # Create a 3rd pending payment for failure test
        p_c = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 500.00,
                "payment_method": "wallet",
            },
        )
        self.assertEqual(p_c.status_code, 201)
        pid_c = p_c.get_json()["payment"]["id"]

        # Complete p_a -> succeeds and sets paid_at
        comp_a = self.client.patch(
            f"/api/payments/{pid_a}/status",
            headers=self._auth(self.hyd_tok),
            json={"status": "completed", "transaction_reference": "GATEWAY-OK-1"},
        )
        self.assertEqual(comp_a.status_code, 200)
        self.assertEqual(comp_a.get_json()["payment"]["status"], "completed")
        self.assertIsNotNone(comp_a.get_json()["payment"]["paid_at"])

        # Completing p_b now fails due to recalculated balance == 0.00 (overpayment prevention)
        comp_b = self.client.patch(
            f"/api/payments/{pid_b}/status",
            headers=self._auth(self.hyd_tok),
            json={"status": "completed"},
        )
        self.assertEqual(comp_b.status_code, 409)
        self.assertEqual(comp_b.get_json()["error"], "overpayment")

        # Mark p_c as failed -> paid_at remains None, and failed is terminal
        fail_c = self.client.patch(
            f"/api/payments/{pid_c}/status",
            headers=self._auth(self.hyd_tok),
            json={"status": "failed", "notes": "Timed out"},
        )
        self.assertEqual(fail_c.status_code, 200)
        self.assertEqual(fail_c.get_json()["payment"]["status"], "failed")
        self.assertIsNone(fail_c.get_json()["payment"]["paid_at"])

        for target in ("pending", "completed", "failed", "partially_refunded", "refunded"):
            self.assertEqual(
                self.client.patch(
                    f"/api/payments/{pid_c}/status",
                    headers=self._auth(self.owner_tok),
                    json={"status": target},
                ).status_code,
                409,
            )

        # Completed payment cannot transition to pending, completed, or failed
        for bad_target in ("pending", "completed", "failed"):
            self.assertEqual(
                self.client.patch(
                    f"/api/payments/{pid_a}/status",
                    headers=self._auth(self.owner_tok),
                    json={"status": bad_target},
                ).status_code,
                409,
            )

        # Direct status patch to refunded/partially_refunded is rejected (must use /refund)
        self.assertEqual(
            self.client.patch(
                f"/api/payments/{pid_a}/status",
                headers=self._auth(self.owner_tok),
                json={"status": "refunded"},
            ).status_code,
            400,
        )

    def test_partial_multiple_and_full_refunds_and_boundaries(self):
        # Create completed payment of 2250.00
        create_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": "2250.00",
                "payment_method": "card",
                "status": "completed",
                "transaction_reference": "CARD-FULL-1",
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        pid = create_resp.get_json()["payment"]["id"]

        # Create pending & failed payments to ensure they cannot be refunded
        pend_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust2_tok),
            json={
                "booking_id": self.booking_hyd_c2.id,
                "amount": "500.00",
                "payment_method": "upi",
            },
        )
        pend_id = pend_resp.get_json()["payment"]["id"]
        self.assertEqual(
            self.client.post(
                f"/api/payments/{pend_id}/refund",
                headers=self._auth(self.hyd_tok),
                json={"refund_amount": 100.00},
            ).status_code,
            409,
        )

        # Invalid refund amounts and empty refund_reason rejected (400)
        for bad_amt in (0, -50, 10.123, "abc", True, None, 100000000.00):
            self.assertEqual(
                self.client.post(
                    f"/api/payments/{pid}/refund",
                    headers=self._auth(self.hyd_tok),
                    json={"refund_amount": bad_amt},
                ).status_code,
                400,
            )
        self.assertEqual(
            self.client.post(
                f"/api/payments/{pid}/refund",
                headers=self._auth(self.hyd_tok),
                json={"refund_amount": 100.00, "refund_reason": "   "},
            ).status_code,
            400,
        )

        # 1st partial refund: 500.00 -> cumulative 500.00 < 2250.00 -> partially_refunded
        r1 = self.client.post(
            f"/api/payments/{pid}/refund",
            headers=self._auth(self.hyd_tok),
            json={"refund_amount": 500.00, "refund_reason": "Room downgrade adjustment"},
        )
        self.assertEqual(r1.status_code, 200)
        p_after_r1 = r1.get_json()["payment"]
        self.assertEqual(p_after_r1["amount"], 2250.0)
        self.assertEqual(p_after_r1["refunded_amount"], 500.0)
        self.assertEqual(p_after_r1["refundable_amount"], 1750.0)
        self.assertEqual(p_after_r1["status"], "partially_refunded")
        self.assertEqual(p_after_r1["refund_reason"], "Room downgrade adjustment")
        self.assertIsNotNone(p_after_r1["refunded_at"])

        # 2nd partial refund: 750.00 -> cumulative 1250.00 < 2250.00 -> partially_refunded
        r2 = self.client.post(
            f"/api/payments/{pid}/refund",
            headers=self._auth(self.owner_tok),
            json={"refund_amount": "750.00"},
        )
        self.assertEqual(r2.status_code, 200)
        p_after_r2 = r2.get_json()["payment"]
        self.assertEqual(p_after_r2["amount"], 2250.0)
        self.assertEqual(p_after_r2["refunded_amount"], 1250.0)
        self.assertEqual(p_after_r2["refundable_amount"], 1000.0)
        self.assertEqual(p_after_r2["status"], "partially_refunded")
        self.assertEqual(p_after_r2["refund_reason"], "Room downgrade adjustment")

        # Exceeding remaining refundable amount (1000.01 > 1000.00) is rejected
        over_refund = self.client.post(
            f"/api/payments/{pid}/refund",
            headers=self._auth(self.hyd_tok),
            json={"refund_amount": 1000.01},
        )
        self.assertEqual(over_refund.status_code, 409)
        self.assertEqual(over_refund.get_json()["error"], "refund_exceeds_limit")

        # Remaining balance on booking is now 2250 - (2250 - 1250) = 1250.00;
        # a replacement payment of 500.00 fits, while 1250.01 is blocked
        self.assertEqual(
            self.client.post(
                "/api/payments",
                headers=self._auth(self.hyd_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": 1250.01,
                    "payment_method": "upi",
                    "status": "completed",
                },
            ).status_code,
            409,
        )

        # Final refund of exact remaining 1000.00 -> cumulative 2250.00 == amount -> refunded
        r3 = self.client.post(
            f"/api/payments/{pid}/refund",
            headers=self._auth(self.owner_tok),
            json={"refund_amount": 1000.00, "refund_reason": "Full cancellation credit"},
        )
        self.assertEqual(r3.status_code, 200)
        p_after_r3 = r3.get_json()["payment"]
        self.assertEqual(p_after_r3["amount"], 2250.0)
        self.assertEqual(p_after_r3["refunded_amount"], 2250.0)
        self.assertEqual(p_after_r3["refundable_amount"], 0.0)
        self.assertEqual(p_after_r3["status"], "refunded")

        # Refunded payment is terminal: further refunds or status transitions rejected
        self.assertEqual(
            self.client.post(
                f"/api/payments/{pid}/refund",
                headers=self._auth(self.owner_tok),
                json={"refund_amount": 1.00},
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/payments/{pid}/status",
                headers=self._auth(self.owner_tok),
                json={"status": "completed"},
            ).status_code,
            409,
        )

    def test_booking_payment_summary_and_balance_calculations(self):
        # Booking total = 2250.00
        # 1) Pending 1000.00 -> must NOT reduce balance
        self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 1000.00,
                "payment_method": "upi",
            },
        )
        # 2) Failed 500.00 -> must NOT reduce balance
        p_fail = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 500.00,
                "payment_method": "wallet",
            },
        ).get_json()["payment"]["id"]
        self.client.patch(
            f"/api/payments/{p_fail}/status",
            headers=self._auth(self.hyd_tok),
            json={"status": "failed"},
        )
        # 3) Completed 1500.00, then partially refunded 300.00 -> net 1200.00
        p_part = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 1500.00,
                "payment_method": "card",
                "status": "completed",
            },
        ).get_json()["payment"]["id"]
        self.client.post(
            f"/api/payments/{p_part}/refund",
            headers=self._auth(self.hyd_tok),
            json={"refund_amount": 300.00, "refund_reason": "Partial discount"},
        )
        # 4) Completed 400.00 -> net 400.00
        self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 400.00,
                "payment_method": "cash",
                "status": "completed",
            },
        )
        # 5) Completed 200.00, then fully refunded 200.00 -> net 0.00, refunded +200.00
        p_full_ref = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 200.00,
                "payment_method": "bank_transfer",
                "status": "completed",
            },
        ).get_json()["payment"]["id"]
        self.client.post(
            f"/api/payments/{p_full_ref}/refund",
            headers=self._auth(self.hyd_tok),
            json={"refund_amount": 200.00, "refund_reason": "Duplicate transfer"},
        )

        summary_resp = self.client.get(
            f"/api/bookings/{self.booking_hyd_c1.id}/payments",
            headers=self._auth(self.cust1_tok),
        )
        self.assertEqual(summary_resp.status_code, 200)
        body = summary_resp.get_json()
        self.assertEqual(body["booking_total"], 2250.0)
        # Net paid = (1500 - 300) + 400 + (200 - 200) = 1600.00
        self.assertEqual(body["paid_amount"], 1600.0)
        # Total refunded = 300 + 200 = 500.00
        self.assertEqual(body["refunded_amount"], 500.0)
        # Outstanding = 2250 - 1600 = 650.00
        self.assertEqual(body["outstanding_balance"], 650.0)
        self.assertEqual(len(body["payments"]), 5)

    def test_payment_summary_analytics_filters_and_role_restrictions(self):
        # Customer denied /api/payments/summary
        self.assertEqual(
            self.client.get("/api/payments/summary", headers=self._auth(self.cust1_tok)).status_code,
            403,
        )

        # HYD payments:
        # 1) completed 1500.00 card -> partially_refunded 500.00
        p1 = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 1500.00,
                "payment_method": "card",
                "status": "completed",
            },
        ).get_json()["payment"]["id"]
        self.client.post(
            f"/api/payments/{p1}/refund",
            headers=self._auth(self.hyd_tok),
            json={"refund_amount": 500.00},
        )
        # 2) pending 400.00 upi (excluded from gross/net)
        self.client.post(
            "/api/payments",
            headers=self._auth(self.cust2_tok),
            json={
                "booking_id": self.booking_hyd_c2.id,
                "amount": 400.00,
                "payment_method": "upi",
            },
        )

        # BLR payment:
        # 3) completed 3000.00 bank_transfer -> fully refunded 3000.00
        p3 = self.client.post(
            "/api/payments",
            headers=self._auth(self.blr_tok),
            json={
                "booking_id": self.booking_blr_c1.id,
                "amount": 3000.00,
                "payment_method": "bank_transfer",
                "status": "completed",
            },
        ).get_json()["payment"]["id"]
        self.client.post(
            f"/api/payments/{p3}/refund",
            headers=self._auth(self.blr_tok),
            json={"refund_amount": 3000.00},
        )
        # 4) completed 2000.00 cash in BLR
        p4 = self.client.post(
            "/api/payments",
            headers=self._auth(self.blr_tok),
            json={
                "booking_id": self.booking_blr_c1.id,
                "amount": 2000.00,
                "payment_method": "cash",
                "status": "completed",
            },
        ).get_json()["payment"]["id"]

        # Backdate p4 to test owner date range filtering
        p4_row = db.session.get(Payment, p4)
        p4_row.created_at = datetime(2026, 1, 15, 12, 0, tzinfo=timezone.utc)
        db.session.commit()

        # Owner global summary
        owner_sum = self.client.get("/api/payments/summary", headers=self._auth(self.owner_tok))
        self.assertEqual(owner_sum.status_code, 200)
        s_all = owner_sum.get_json()
        self.assertIsNone(s_all["branch_id"])
        # Gross = 1500 + 3000 + 2000 = 6500; Refunded = 500 + 3000 = 3500; Net = 3000
        self.assertEqual(s_all["gross_collected_amount"], 6500.0)
        self.assertEqual(s_all["total_refunded_amount"], 3500.0)
        self.assertEqual(s_all["net_collected_amount"], 3000.0)
        self.assertEqual(s_all["total_payments"], 4)
        self.assertEqual(
            s_all["counts_by_status"],
            {
                "pending": 1,
                "completed": 1,
                "failed": 0,
                "partially_refunded": 1,
                "refunded": 1,
            },
        )
        self.assertEqual(
            s_all["counts_by_method"],
            {
                "card": 1,
                "upi": 1,
                "cash": 1,
                "bank_transfer": 1,
                "wallet": 0,
                "netbanking": 0,
            },
        )

        # Owner filtered by branch_id=BLR and date range matching Jan 2026 only
        owner_jan_blr = self.client.get(
            f"/api/payments/summary?branch_id={self.branch_blr.id}&start_date=2026-01-01&end_date=2026-01-31",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(owner_jan_blr.status_code, 200)
        s_jan = owner_jan_blr.get_json()
        self.assertEqual(s_jan["branch_id"], self.branch_blr.id)
        self.assertEqual(s_jan["gross_collected_amount"], 2000.0)
        self.assertEqual(s_jan["total_refunded_amount"], 0.0)
        self.assertEqual(s_jan["net_collected_amount"], 2000.0)
        self.assertEqual(s_jan["total_payments"], 1)

        # Invalid date range rejected (400)
        self.assertEqual(
            self.client.get(
                "/api/payments/summary?start_date=2026-02-01&end_date=2026-01-01",
                headers=self._auth(self.owner_tok),
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.get(
                "/api/payments/summary?start_date=2026-01-01T10:00:00",
                headers=self._auth(self.owner_tok),
            ).status_code,
            400,
        )

        # Branch manager restricted to own branch; passing another branch_id returns 403
        self.assertEqual(
            self.client.get(
                f"/api/payments/summary?branch_id={self.branch_blr.id}",
                headers=self._auth(self.hyd_tok),
            ).status_code,
            403,
        )
        hyd_sum = self.client.get("/api/payments/summary", headers=self._auth(self.hyd_tok))
        self.assertEqual(hyd_sum.status_code, 200)
        s_hyd = hyd_sum.get_json()
        self.assertEqual(s_hyd["branch_id"], self.branch_hyd.id)
        self.assertEqual(s_hyd["gross_collected_amount"], 1500.0)
        self.assertEqual(s_hyd["total_refunded_amount"], 500.0)
        self.assertEqual(s_hyd["net_collected_amount"], 1000.0)
        self.assertEqual(s_hyd["total_payments"], 2)

    def test_duplicate_transaction_references_and_mysql_for_update_sql(self):
        """Verify duplicate transaction_reference handling and MySQL FOR UPDATE SQL compilation.

        Note: In-memory SQLite ignores FOR UPDATE and does not exercise InnoDB
        multi-connection row-lock contention; real concurrency safety must be
        verified against MySQL 8.
        """
        booking_lock_sql = str(
            db.select(Booking)
            .where(Booking.id == self.booking_hyd_c1.id)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        payment_lock_sql = str(
            db.select(Payment)
            .where(Payment.booking_id == self.booking_hyd_c1.id)
            .with_for_update()
            .compile(dialect=mysql.dialect())
        )
        self.assertIn("FOR UPDATE", booking_lock_sql)
        self.assertIn("FOR UPDATE", payment_lock_sql)

        r1 = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 500.00,
                "payment_method": "upi",
                "transaction_reference": "UNIQUE-TXN-999",
            },
        )
        self.assertEqual(r1.status_code, 201)

        # Duplicate transaction_reference on creation returns 409
        dup_create = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 300.00,
                "payment_method": "upi",
                "status": "completed",
                "transaction_reference": "UNIQUE-TXN-999",
            },
        )
        self.assertEqual(dup_create.status_code, 409)
        self.assertEqual(dup_create.get_json()["error"], "duplicate_transaction_reference")

        # Create a 2nd pending payment without reference, then fail completion with duplicate reference
        r2 = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 300.00,
                "payment_method": "card",
            },
        )
        self.assertEqual(r2.status_code, 201)
        p2_id = r2.get_json()["payment"]["id"]

        dup_patch = self.client.patch(
            f"/api/payments/{p2_id}/status",
            headers=self._auth(self.hyd_tok),
            json={"status": "completed", "transaction_reference": "UNIQUE-TXN-999"},
        )
        self.assertEqual(dup_patch.status_code, 409)
        self.assertEqual(dup_patch.get_json()["error"], "duplicate_transaction_reference")

    def test_summary_strict_date_and_datetime_validation(self):
        # Create a payment with an explicit UTC timestamp in 2026-03-10T10:00:00Z (15:30 IST)
        resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 1000.00,
                "payment_method": "upi",
                "status": "completed",
            },
        )
        self.assertEqual(resp.status_code, 201)
        pid = resp.get_json()["payment"]["id"]
        row = db.session.get(Payment, pid)
        row.created_at = datetime(2026, 3, 10, 10, 0, tzinfo=timezone.utc)
        db.session.commit()

        # Valid YYYY-MM-DD single-day range
        day_ok = self.client.get(
            "/api/payments/summary?start_date=2026-03-10&end_date=2026-03-10",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(day_ok.status_code, 200)
        self.assertEqual(day_ok.get_json()["total_payments"], 1)
        self.assertEqual(day_ok.get_json()["net_collected_amount"], 1000.0)

        # Valid timezone-aware ISO-8601 datetimes (+05:30 and Z)
        tz_ok = self.client.get(
            "/api/payments/summary?start_date=2026-03-10T15:00:00%2B05:30&end_date=2026-03-10T10:30:00Z",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(tz_ok.status_code, 200)
        self.assertEqual(tz_ok.get_json()["total_payments"], 1)

        # Reject invalid calendar dates, ISO week-date formats, malformed dates, and naive datetimes
        bad_dates = [
            "2026-02-30",
            "2026-13-01",
            "2026-W01-1",
            "2026-W01-1T10:00:00Z",
            "20260310",
            "not-a-date",
            "2026-03-10T10:00:00",
        ]
        for bad in bad_dates:
            for param in ("start_date", "end_date"):
                bad_resp = self.client.get(
                    f"/api/payments/summary?{param}={bad}",
                    headers=self._auth(self.owner_tok),
                )
                self.assertEqual(bad_resp.status_code, 400, f"Expected 400 for {param}={bad!r}")
                self.assertEqual(bad_resp.get_json()["error"], "validation_error")

    def test_pending_payment_completion_blocked_after_booking_cancelled_or_no_show(self):
        # Create pending payments while bookings are active
        p_can = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 1000.00,
                "payment_method": "upi",
            },
        ).get_json()["payment"]["id"]

        p_ns = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust2_tok),
            json={
                "booking_id": self.booking_hyd_c2.id,
                "amount": 500.00,
                "payment_method": "card",
            },
        ).get_json()["payment"]["id"]

        # Transition bookings to cancelled and no_show
        db.session.get(Booking, self.booking_hyd_c1.id).status = "cancelled"
        db.session.get(Booking, self.booking_hyd_c2.id).status = "no_show"
        db.session.commit()

        # Completing either pending payment must be rejected (409)
        for pid in (p_can, p_ns):
            comp_resp = self.client.patch(
                f"/api/payments/{pid}/status",
                headers=self._auth(self.hyd_tok),
                json={"status": "completed"},
            )
            self.assertEqual(comp_resp.status_code, 409)
            self.assertEqual(comp_resp.get_json()["error"], "invalid_booking_status")
            self.assertEqual(db.session.get(Payment, pid).status, "pending")

        # Marking a pending payment on a cancelled booking as failed still succeeds
        fail_resp = self.client.patch(
            f"/api/payments/{p_can}/status",
            headers=self._auth(self.hyd_tok),
            json={"status": "failed"},
        )
        self.assertEqual(fail_resp.status_code, 200)
        self.assertEqual(fail_resp.get_json()["payment"]["status"], "failed")

    def test_failed_payment_cannot_be_refunded_and_replacement_after_full_refund(self):
        # Failed payment cannot be refunded
        p_fail = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 500.00,
                "payment_method": "wallet",
            },
        ).get_json()["payment"]["id"]
        self.assertEqual(
            self.client.patch(
                f"/api/payments/{p_fail}/status",
                headers=self._auth(self.hyd_tok),
                json={"status": "failed"},
            ).status_code,
            200,
        )
        fail_refund = self.client.post(
            f"/api/payments/{p_fail}/refund",
            headers=self._auth(self.hyd_tok),
            json={"refund_amount": 100.00},
        )
        self.assertEqual(fail_refund.status_code, 409)
        self.assertEqual(fail_refund.get_json()["error"], "invalid_transition")

        # Full payment followed by full refund restores full outstanding balance (2250.00)
        p_orig = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 2250.00,
                "payment_method": "card",
                "status": "completed",
            },
        ).get_json()["payment"]["id"]

        full_ref = self.client.post(
            f"/api/payments/{p_orig}/refund",
            headers=self._auth(self.hyd_tok),
            json={"refund_amount": 2250.00, "refund_reason": "Card reversal"},
        )
        self.assertEqual(full_ref.status_code, 200)
        self.assertEqual(full_ref.get_json()["payment"]["status"], "refunded")

        # Replacement payment of 2250.00 can now be created and settles the balance to 0.00
        replacement = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 2250.00,
                "payment_method": "upi",
                "status": "completed",
                "transaction_reference": "REPLACEMENT-UPI-1",
            },
        )
        self.assertEqual(replacement.status_code, 201)

        summary = self.client.get(
            f"/api/bookings/{self.booking_hyd_c1.id}/payments",
            headers=self._auth(self.cust1_tok),
        )
        self.assertEqual(summary.status_code, 200)
        data = summary.get_json()
        self.assertEqual(data["booking_total"], 2250.0)
        self.assertEqual(data["paid_amount"], 2250.0)
        self.assertEqual(data["refunded_amount"], 2250.0)
        self.assertEqual(data["outstanding_balance"], 0.0)

    def test_decimal_edge_cases_filters_404s_malformed_json_and_rollback_integrity(self):
        # Create a completed payment to test refunds, filters, and rollback invariants
        created = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 1000.00,
                "payment_method": "card",
                "status": "completed",
            },
        )
        self.assertEqual(created.status_code, 201)
        pid = created.get_json()["payment"]["id"]

        # Decimal validation rejects NaN, Infinity, -Infinity, False, and whitespace-only strings
        edge_bad_amounts = [
            "NaN",
            "Infinity",
            "-Infinity",
            float("nan"),
            float("inf"),
            float("-inf"),
            False,
            "   ",
        ]
        for bad in edge_bad_amounts:
            r_create = self.client.post(
                "/api/payments",
                headers=self._auth(self.cust1_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": bad,
                    "payment_method": "upi",
                },
            )
            self.assertEqual(r_create.status_code, 400, f"Expected 400 create for amount={bad!r}")

            r_refund = self.client.post(
                f"/api/payments/{pid}/refund",
                headers=self._auth(self.hyd_tok),
                json={"refund_amount": bad},
            )
            self.assertEqual(r_refund.status_code, 400, f"Expected 400 refund for amount={bad!r}")

        # GET /api/payments invalid query filters return 400
        for query in ("status=settled", "payment_method=crypto", "booking_id=0", "booking_id=abc"):
            bad_filter = self.client.get(f"/api/payments?{query}", headers=self._auth(self.owner_tok))
            self.assertEqual(bad_filter.status_code, 400, f"Expected 400 for query {query!r}")

        # Valid GET /api/payments filters work
        ok_filter = self.client.get(
            f"/api/payments?booking_id={self.booking_hyd_c1.id}&status=completed&payment_method=card",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(ok_filter.status_code, 200)
        self.assertEqual([p["id"] for p in ok_filter.get_json()["payments"]], [pid])

        # Nonexistent payment and booking IDs return 404
        self.assertEqual(
            self.client.post(
                "/api/payments",
                headers=self._auth(self.owner_tok),
                json={"booking_id": 999999, "amount": 100.00, "payment_method": "cash"},
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.get("/api/payments/999999", headers=self._auth(self.owner_tok)).status_code,
            404,
        )
        self.assertEqual(
            self.client.patch(
                "/api/payments/999999/status",
                headers=self._auth(self.owner_tok),
                json={"status": "completed"},
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.post(
                "/api/payments/999999/refund",
                headers=self._auth(self.owner_tok),
                json={"refund_amount": 100.00},
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.get(
                "/api/bookings/999999/payments",
                headers=self._auth(self.owner_tok),
            ).status_code,
            404,
        )

        # Malformed or non-object JSON payloads return 400
        for method, url in (
            ("post", "/api/payments"),
            ("patch", f"/api/payments/{pid}/status"),
            ("post", f"/api/payments/{pid}/refund"),
        ):
            raw_resp = getattr(self.client, method)(
                url,
                headers={**self._auth(self.hyd_tok), "Content-Type": "application/json"},
                data="{bad json",
            )
            self.assertEqual(raw_resp.status_code, 400)
            arr_resp = getattr(self.client, method)(
                url,
                headers=self._auth(self.hyd_tok),
                json=[1, 2, 3],
            )
            self.assertEqual(arr_resp.status_code, 400)

        # Failed overpayment & over-refund do not persist partial changes
        p_pend_resp = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 1250.00,
                "payment_method": "upi",
            },
        )
        self.assertEqual(p_pend_resp.status_code, 201)
        p_pend = p_pend_resp.get_json()["payment"]["id"]

        # Record another completed payment of 500.00 so remaining balance becomes 750.00
        self.assertEqual(
            self.client.post(
                "/api/payments",
                headers=self._auth(self.hyd_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": 500.00,
                    "payment_method": "cash",
                    "status": "completed",
                },
            ).status_code,
            201,
        )

        # Completing 1250.00 when only 750.00 remains fails (409) and leaves p_pend pending with paid_at=None
        self.assertEqual(
            self.client.patch(
                f"/api/payments/{p_pend}/status",
                headers=self._auth(self.hyd_tok),
                json={"status": "completed", "notes": "Should roll back"},
            ).status_code,
            409,
        )
        db.session.expire_all()
        pend_row = db.session.get(Payment, p_pend)
        self.assertEqual(pend_row.status, "pending")
        self.assertIsNone(pend_row.paid_at)
        self.assertIsNone(pend_row.notes)

        # Over-refund fails (409) and leaves pid completed with refunded_amount=0.00
        self.assertEqual(
            self.client.post(
                f"/api/payments/{pid}/refund",
                headers=self._auth(self.hyd_tok),
                json={"refund_amount": 1000.01, "refund_reason": "Should not save"},
            ).status_code,
            409,
        )
        db.session.expire_all()
        paid_row = db.session.get(Payment, pid)
        self.assertEqual(paid_row.status, "completed")
        self.assertEqual(paid_row.refunded_amount, Decimal("0.00"))
        self.assertIsNone(paid_row.refunded_at)
        self.assertIsNone(paid_row.refund_reason)

    def test_unexpected_sqlalchemy_error_rolls_back_and_returns_safe_503(self):
        # Create a payment for status/refund error-path tests
        p_pend = self.client.post(
            "/api/payments",
            headers=self._auth(self.cust1_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 500.00,
                "payment_method": "upi",
            },
        ).get_json()["payment"]["id"]
        p_comp = self.client.post(
            "/api/payments",
            headers=self._auth(self.hyd_tok),
            json={
                "booking_id": self.booking_hyd_c1.id,
                "amount": 500.00,
                "payment_method": "cash",
                "status": "completed",
            },
        ).get_json()["payment"]["id"]

        db_exc = OperationalError(
            "SELECT * FROM bookings WHERE secret_host='10.0.0.5'",
            {},
            Exception("Deadlock found when trying to get lock; password=secret"),
        )

        # 1) create_payment DB error
        with patch("app.routes.payments._lock_booking_for_update", side_effect=db_exc):
            r1 = self.client.post(
                "/api/payments",
                headers=self._auth(self.cust1_tok),
                json={
                    "booking_id": self.booking_hyd_c1.id,
                    "amount": 100.00,
                    "payment_method": "upi",
                },
            )
            self.assertEqual(r1.status_code, 503)
            self.assertEqual(r1.get_json()["error"], "database_error")
            self.assertNotIn("secret", r1.get_data(as_text=True))
            self.assertNotIn("SELECT", r1.get_data(as_text=True))

        # 2) update_payment_status DB error
        with patch("app.routes.payments._lock_booking_for_update", side_effect=db_exc):
            r2 = self.client.patch(
                f"/api/payments/{p_pend}/status",
                headers=self._auth(self.hyd_tok),
                json={"status": "completed"},
            )
            self.assertEqual(r2.status_code, 503)
            self.assertEqual(r2.get_json()["error"], "database_error")
            self.assertNotIn("secret", r2.get_data(as_text=True))
        self.assertEqual(db.session.get(Payment, p_pend).status, "pending")

        # 3) refund_payment DB error
        with patch("app.routes.payments._lock_booking_for_update", side_effect=db_exc):
            r3 = self.client.post(
                f"/api/payments/{p_comp}/refund",
                headers=self._auth(self.hyd_tok),
                json={"refund_amount": 100.00},
            )
            self.assertEqual(r3.status_code, 503)
            self.assertEqual(r3.get_json()["error"], "database_error")
            self.assertNotIn("secret", r3.get_data(as_text=True))
        self.assertEqual(db.session.get(Payment, p_comp).refunded_amount, Decimal("0.00"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
