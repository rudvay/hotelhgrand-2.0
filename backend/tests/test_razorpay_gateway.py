import hashlib
import hmac
import io
import json
import os
import urllib.error
import urllib.parse
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from app import create_app
from app.extensions import db
from app.models import (
    Booking,
    Branch,
    DashboardNotification,
    Payment,
    PaymentAttempt,
    PaymentWebhookEvent,
    Room,
    RoomCategory,
    User,
)
from app.services.booking_service import cancel_expired_unpaid_bookings
from app.services.online_payment_service import (
    initiate_or_resume_guest_order,
    verify_guest_payment,
)
from app.services.payment_gateway import (
    GatewayTimeoutError,
    RazorpayAdapter,
)


def _razorpay_checkout_sig(key_secret: str, order_id: str, payment_id: str) -> str:
    return hmac.new(
        key_secret.encode("utf-8"),
        f"{order_id}|{payment_id}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def _razorpay_webhook_sig(webhook_secret: str, raw_body: bytes) -> str:
    return hmac.new(
        webhook_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()


def _razorpay_http_error(code: int, error_body: dict) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(
        url="https://api.razorpay.com/v1/orders",
        code=code,
        msg="Bad Request",
        hdrs=None,
        fp=io.BytesIO(json.dumps(error_body).encode("utf-8")),
    )


def _extract_query_param(url: str, key: str) -> str | None:
    vals = urllib.parse.parse_qs(urllib.parse.urlparse(url).query).get(key)
    return vals[0] if vals else None


class FakeHTTPResponse:
    """Minimal context-managed response object mimicking urllib.request.urlopen."""

    def __init__(self, payload: dict, status: int = 200) -> None:
        self._body = json.dumps(payload).encode("utf-8")
        self.status = status

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class TestRazorpayGatewayIntegration(unittest.TestCase):
    KEY_ID = "rzp_test_HotelHGrand01"
    KEY_SECRET = "rzp_test_secret_not_real_123456"
    WEBHOOK_SECRET = "rp_webhook_secret_not_real_7890"

    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self._db_path = Path(self._tmpdir.name) / "razorpay_test.db"
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": f"sqlite:///{self._db_path.as_posix()}",
                "SQLALCHEMY_ENGINE_OPTIONS": {"connect_args": {"check_same_thread": False, "timeout": 15}},
                "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                "PUBLIC_PAYMENT_RATE_LIMIT_ENABLED": False,
                "ONLINE_PAYMENTS_ENABLED": True,
                "RAZORPAY_ENVIRONMENT": "test",
                "RAZORPAY_LIVE_MODE_APPROVED": False,
                "RAZORPAY_KEY_ID": self.KEY_ID,
                "RAZORPAY_KEY_SECRET": self.KEY_SECRET,
                "RAZORPAY_WEBHOOK_SECRET": self.WEBHOOK_SECRET,
                "ONLINE_PAYMENT_MAX_RETRY_COUNT": None,
                "ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES": 30,
            }
        )
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()
        self.client = self.app.test_client()

        self.owner = User(
            full_name="Srikanth Owner",
            email="owner@hotelhgrand.in",
            role="owner",
            branch_id=None,
            is_active=True,
        )
        self.owner.set_password("OwnerPass#2026")
        db.session.add(self.owner)

        self.branch_vns = Branch(
            name="HotelHGrand Vanasthalipuram",
            code="VNS",
            address="Plot 12, Vanasthalipuram",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-24001100",
            is_active=True,
        )
        self.branch_lbn = Branch(
            name="HotelHGrand LB Nagar",
            code="LBN",
            address="Plot 24, LB Nagar",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-24002200",
            is_active=True,
        )
        db.session.add_all([self.branch_vns, self.branch_lbn])
        db.session.flush()

        self.mgr_vns = User(
            full_name="VNS Manager",
            email="mgr.vns@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.branch_vns.id,
            is_active=True,
        )
        self.mgr_vns.set_password("MgrPass#2026")
        self.mgr_lbn = User(
            full_name="LBN Manager",
            email="mgr.lbn@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.branch_lbn.id,
            is_active=True,
        )
        self.mgr_lbn.set_password("MgrPass#2026")
        db.session.add_all([self.mgr_vns, self.mgr_lbn])
        db.session.flush()

        self.cat_vns = RoomCategory(
            branch_id=self.branch_vns.id,
            name="Deluxe Executive",
            base_hourly_rate=Decimal("600.25"),
            base_full_day_rate=Decimal("2400.50"),
            max_occupancy=2,
            min_booking_hours=2,
            is_active=True,
        )
        self.cat_lbn = RoomCategory(
            branch_id=self.branch_lbn.id,
            name="Classic Suite",
            base_hourly_rate=Decimal("500.00"),
            base_full_day_rate=Decimal("2000.00"),
            max_occupancy=2,
            min_booking_hours=2,
            is_active=True,
        )
        db.session.add_all([self.cat_vns, self.cat_lbn])
        db.session.flush()

        self.room_vns_101 = Room(
            branch_id=self.branch_vns.id,
            category_id=self.cat_vns.id,
            room_number="101",
            floor=1,
            status="available",
            is_active=True,
            is_ac=True,
        )
        self.room_lbn_201 = Room(
            branch_id=self.branch_lbn.id,
            category_id=self.cat_lbn.id,
            room_number="201",
            floor=2,
            status="available",
            is_active=True,
            is_ac=True,
        )
        db.session.add_all([self.room_vns_101, self.room_lbn_201])
        db.session.commit()

        self.branch_vns_id = self.branch_vns.id
        self.branch_lbn_id = self.branch_lbn.id
        self.room_vns_101_id = self.room_vns_101.id
        self.room_lbn_201_id = self.room_lbn_201.id

        self.owner_tok = self._login("owner@hotelhgrand.in", "OwnerPass#2026")
        self.mgr_vns_tok = self._login("mgr.vns@hotelhgrand.in", "MgrPass#2026")
        self.mgr_lbn_tok = self._login("mgr.lbn@hotelhgrand.in", "MgrPass#2026")

    def tearDown(self):
        db.session.remove()
        db.engine.dispose()
        self.ctx.pop()
        self._tmpdir.cleanup()

    def _login(self, email: str, password: str) -> str:
        resp = self.client.post("/api/auth/login", json={"email": email, "password": password})
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()["access_token"]

    def _auth(self, token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    def _create_online_booking(
        self,
        *,
        branch: Branch | None = None,
        room: Room | None = None,
        email: str = "guest.one@example.com",
        phone: str = "+91-9876500001",
        booking_date: str = "2027-02-10",
        start_time: str = "14:00",
        duration: int = 2,
    ) -> tuple[dict, str]:
        target_branch_id = self.branch_lbn_id if branch is self.branch_lbn else self.branch_vns_id
        target_room_id = self.room_lbn_201_id if room is self.room_lbn_201 else self.room_vns_101_id
        resp = self.client.post(
            "/api/public/bookings",
            json={
                "full_name": "Ananya Rao",
                "email": email,
                "phone": phone,
                "branch_id": target_branch_id,
                "room_id": target_room_id,
                "booking_type": "hourly",
                "booking_date": booking_date,
                "start_time": start_time,
                "duration": duration,
                "guest_count": 2,
            },
        )
        self.assertEqual(resp.status_code, 201, resp.get_json())
        body = resp.get_json()
        return body["booking"], body["guest_token"]

    def _setup_mock_adapter(self, urlopen_fn) -> RazorpayAdapter:
        adapter = RazorpayAdapter(
            key_id=self.KEY_ID,
            key_secret=self.KEY_SECRET,
            webhook_secret=self.WEBHOOK_SECRET,
            environment="test",
            live_mode_approved=False,
            urlopen_fn=urlopen_fn,
        )
        self.app.config["PAYMENT_GATEWAY_ADAPTER_OVERRIDE"] = adapter
        return adapter

    # ------------------------------------------------------------------
    # 1. Adapter Contract, Order Creation & Test-Mode Security Guards
    # ------------------------------------------------------------------
    def test_order_creation_paise_precision_resumption_and_no_secret_exposure(self):
        captured_requests = []

        def fake_urlopen(req, timeout=10):
            captured_requests.append(
                {
                    "method": req.get_method(),
                    "url": req.full_url,
                    "auth": req.headers.get("Authorization"),
                    "body": json.loads(req.data.decode("utf-8")) if req.data else None,
                }
            )
            return FakeHTTPResponse(
                {
                    "id": "order_RzpOrder001",
                    "entity": "order",
                    "amount": 120050,
                    "currency": "INR",
                    "receipt": captured_requests[-1]["body"]["receipt"],
                    "status": "created",
                    "attempts": 0,
                    "notes": captured_requests[-1]["body"]["notes"],
                }
            )

        self._setup_mock_adapter(fake_urlopen)
        booking, guest_token = self._create_online_booking()
        # Room VNS 101 hourly = 600.25 * 2 = 1200.50 INR -> 120050 paise
        self.assertEqual(booking["total_amount"], 1200.5)
        self.assertEqual(booking["payment_status"], "unpaid")

        resp = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": guest_token},
            json={},
        )
        self.assertEqual(resp.status_code, 201, resp.get_json())
        data = resp.get_json()
        self.assertEqual(len(captured_requests), 1)
        req_sent = captured_requests[0]
        self.assertEqual(req_sent["method"], "POST")
        self.assertTrue(req_sent["url"].endswith("/orders"))
        self.assertTrue(req_sent["auth"].startswith("Basic "))
        self.assertEqual(req_sent["body"]["amount"], 120050)
        self.assertEqual(req_sent["body"]["currency"], "INR")
        self.assertEqual(req_sent["body"]["receipt"], data["attempt"]["attempt_reference"])
        self.assertEqual(
            req_sent["body"]["notes"]["booking_reference"], booking["booking_reference"]
        )

        # No secrets leaked in response
        raw_text = json.dumps(data)
        self.assertNotIn(self.KEY_SECRET, raw_text)
        self.assertNotIn(self.WEBHOOK_SECRET, raw_text)
        self.assertEqual(data["checkout"]["order_id"], "order_RzpOrder001")
        self.assertEqual(data["checkout"]["key_id"], self.KEY_ID)
        self.assertEqual(data["checkout"]["amount_paise"], 120050)
        self.assertEqual(data["attempt"]["attempt_status"], "pending")
        self.assertEqual(data["payment_status"], "unpaid")

        # Database has PaymentAttempt pending and ZERO Payment ledger rows
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 0)
        self.assertEqual(PaymentAttempt.query.filter_by(booking_id=booking["id"]).count(), 1)

        # Calling /order again resumes existing pending order WITHOUT calling Razorpay again
        resp2 = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(resp2.status_code, 200)
        data2 = resp2.get_json()
        self.assertTrue(data2["resumed"])
        self.assertEqual(data2["attempt"]["attempt_reference"], data["attempt"]["attempt_reference"])
        self.assertEqual(len(captured_requests), 1)

    def test_environment_and_live_mode_guards(self):
        booking, guest_token = self._create_online_booking()

        # Live mode blocked without explicit RAZORPAY_LIVE_MODE_APPROVED
        self.app.config.pop("PAYMENT_GATEWAY_ADAPTER_OVERRIDE", None)
        self.app.config["RAZORPAY_ENVIRONMENT"] = "live"
        self.app.config["RAZORPAY_LIVE_MODE_APPROVED"] = False
        self.app.config["RAZORPAY_KEY_ID"] = "rzp_live_123456"
        resp = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(resp.status_code, 503)
        self.assertEqual(resp.get_json()["error"], "live_mode_not_approved")

        # Live key rejected in test mode
        self.app.config["RAZORPAY_ENVIRONMENT"] = "test"
        self.app.config["RAZORPAY_KEY_ID"] = "rzp_live_123456"
        resp2 = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(resp2.status_code, 503)
        self.assertEqual(resp2.get_json()["error"], "gateway_configuration_error")

    # ------------------------------------------------------------------
    # 2. Full Online Payment Enforcement & Exact INR Validation
    # ------------------------------------------------------------------
    def test_full_online_payment_and_amount_tampering_rejected(self):
        self._setup_mock_adapter(lambda req, timeout=10: FakeHTTPResponse({}))
        booking, guest_token = self._create_online_booking()
        ref = booking["booking_reference"]

        # Partial flag rejected
        r1 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
            json={"partial": True},
        )
        self.assertEqual(r1.status_code, 400)
        self.assertEqual(r1.get_json()["error"], "partial_payment_not_allowed")

        # Partial amount rejected
        r2 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
            json={"amount": 500.0},
        )
        self.assertEqual(r2.status_code, 400)
        self.assertEqual(r2.get_json()["error"], "full_online_payment_required")

        # Pay at property / cash rejected
        r3 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
            json={"payment_method": "pay_at_property"},
        )
        self.assertEqual(r3.status_code, 400)
        self.assertEqual(r3.get_json()["error"], "pay_at_property_not_allowed")

        # Non-INR currency rejected
        r4 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
            json={"currency": "USD"},
        )
        self.assertEqual(r4.status_code, 400)

        # Ineligible booking statuses (cancelled / no_show / checked_out / zero total) rejected
        bk_row = db.session.get(Booking, booking["id"])
        bk_row.total_amount = Decimal("0.00")
        db.session.commit()
        r5 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r5.status_code, 400)
        self.assertEqual(r5.get_json()["error"], "pricing_not_configured")

        bk_row.total_amount = Decimal("1200.50")
        bk_row.status = "cancelled"
        db.session.commit()
        r6 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r6.status_code, 409)
        self.assertEqual(r6.get_json()["error"], "invalid_booking_status")

        bk_row.status = "no_show"
        db.session.commit()
        r7 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r7.status_code, 409)

        bk_row.status = "checked_out"
        db.session.commit()
        r8 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r8.status_code, 409)

    def test_offline_booking_rejected_for_public_online_checkout(self):
        # Create offline booking via staff endpoint and forge a guest token for its ref
        from app.auth.guest_tokens import create_guest_booking_token

        cust = User(full_name="Walk In", email="walk@example.com", role="customer", is_active=True)
        db.session.add(cust)
        db.session.flush()
        bk = Booking(
            booking_reference="HGR-OFFLINE001",
            branch_id=self.branch_vns.id,
            room_id=self.room_vns_101.id,
            user_id=cust.id,
            booking_type="hourly",
            booking_source="offline",
            status="confirmed",
            check_in_at=datetime(2027, 3, 1, 10, 0, tzinfo=timezone.utc),
            check_out_at=datetime(2027, 3, 1, 12, 0, tzinfo=timezone.utc),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("600.25"),
            total_amount=Decimal("1200.50"),
        )
        db.session.add(bk)
        db.session.commit()
        tok, _ = create_guest_booking_token(bk)

        self._setup_mock_adapter(lambda req, timeout=10: FakeHTTPResponse({}))
        r = self.client.post(
            f"/api/public/bookings/{bk.booking_reference}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["error"], "invalid_booking_source")

    # ------------------------------------------------------------------
    # 3. Signature Verification, NetBanking Mapping, Uncaptured & Failed
    # ------------------------------------------------------------------
    def test_verify_captured_netbanking_payment_and_reject_invalid_signature_or_uncaptured(self):
        def router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                body = json.loads(req.data.decode("utf-8"))
                return FakeHTTPResponse(
                    {
                        "id": "order_RzpNetBank01",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "created",
                        "notes": body["notes"],
                    }
                )
            if method == "GET" and url.endswith("/payments/pay_auth_only"):
                return FakeHTTPResponse(
                    {
                        "id": "pay_auth_only",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "authorized",
                        "captured": False,
                        "order_id": "order_RzpNetBank01",
                        "method": "card",
                        "created_at": 1790000000,
                    }
                )
            if method == "GET" and url.endswith("/payments/pay_wrong_amt"):
                return FakeHTTPResponse(
                    {
                        "id": "pay_wrong_amt",
                        "entity": "payment",
                        "amount": 10000,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_RzpNetBank01",
                        "method": "upi",
                        "created_at": 1790000000,
                    }
                )
            if method == "GET" and url.endswith("/payments/pay_netbank_ok"):
                return FakeHTTPResponse(
                    {
                        "id": "pay_netbank_ok",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_RzpNetBank01",
                        "method": "netbanking",
                        "bank": "HDFC",
                        "created_at": 1790000100,
                    }
                )
            raise AssertionError(f"Unexpected HTTP call: {method} {url}")

        self._setup_mock_adapter(router)
        booking, guest_token = self._create_online_booking()
        ref = booking["booking_reference"]

        order_resp = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(order_resp.status_code, 201)

        # 1. Invalid signature rejected -> 400
        bad_sig = self.client.post(
            f"/api/public/bookings/{ref}/payments/verify",
            headers={"X-Guest-Token": guest_token},
            json={
                "razorpay_order_id": "order_RzpNetBank01",
                "razorpay_payment_id": "pay_netbank_ok",
                "razorpay_signature": "tampered_signature_000",
            },
        )
        self.assertEqual(bad_sig.status_code, 400)
        self.assertEqual(bad_sig.get_json()["error"], "invalid_gateway_signature")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 0)

        # 2. Authorized-only (uncaptured) payment MUST NOT settle booking -> 409
        auth_sig = _razorpay_checkout_sig(self.KEY_SECRET, "order_RzpNetBank01", "pay_auth_only")
        auth_resp = self.client.post(
            f"/api/public/bookings/{ref}/payments/verify",
            headers={"X-Guest-Token": guest_token},
            json={
                "razorpay_order_id": "order_RzpNetBank01",
                "razorpay_payment_id": "pay_auth_only",
                "razorpay_signature": auth_sig,
            },
        )
        self.assertEqual(auth_resp.status_code, 409)
        self.assertEqual(auth_resp.get_json()["error"], "payment_not_captured")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 0)

        # 3. Amount mismatch rejected -> 409
        wrong_sig = _razorpay_checkout_sig(self.KEY_SECRET, "order_RzpNetBank01", "pay_wrong_amt")
        wrong_resp = self.client.post(
            f"/api/public/bookings/{ref}/payments/verify",
            headers={"X-Guest-Token": guest_token},
            json={
                "razorpay_order_id": "order_RzpNetBank01",
                "razorpay_payment_id": "pay_wrong_amt",
                "razorpay_signature": wrong_sig,
            },
        )
        self.assertEqual(wrong_resp.status_code, 409)
        self.assertEqual(wrong_resp.get_json()["error"], "amount_mismatch")

        # 4. Captured NetBanking payment succeeds & maps cleanly to 'netbanking' (not bank_transfer)
        ok_sig = _razorpay_checkout_sig(self.KEY_SECRET, "order_RzpNetBank01", "pay_netbank_ok")
        ok_resp = self.client.post(
            f"/api/public/bookings/{ref}/payments/verify",
            headers={"X-Guest-Token": guest_token},
            json={
                "razorpay_order_id": "order_RzpNetBank01",
                "razorpay_payment_id": "pay_netbank_ok",
                "razorpay_signature": ok_sig,
            },
        )
        self.assertEqual(ok_resp.status_code, 200, ok_resp.get_json())
        ok_body = ok_resp.get_json()
        self.assertEqual(ok_body["payment_status"], "paid")
        self.assertEqual(ok_body["attempt"]["attempt_status"], "succeeded")
        self.assertEqual(ok_body["attempt"]["gateway_method"], "netbanking")

        payment_row = db.session.get(Payment, ok_body["payment_id"])
        self.assertIsNotNone(payment_row)
        self.assertEqual(payment_row.payment_method, "netbanking")
        self.assertEqual(payment_row.status, "completed")
        self.assertEqual(Decimal(str(payment_row.amount)), Decimal("1200.50"))
        self.assertFalse(payment_row.post_cancellation)

        # Already-paid booking cannot initiate a new order
        re_order = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(re_order.status_code, 409)
        self.assertEqual(re_order.get_json()["error"], "booking_already_paid")

    def test_failed_payment_and_configurable_retry_policy_safeguards(self):
        order_seq = {"n": 0}

        def router(req, timeout=10):
            method = req.get_method()
            url = req.full_url
            if method == "POST" and url.endswith("/orders"):
                order_seq["n"] += 1
                body = json.loads(req.data.decode("utf-8"))
                return FakeHTTPResponse(
                    {
                        "id": f"order_retry_{order_seq['n']}",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "created",
                        "notes": body["notes"],
                    }
                )
            if method == "GET" and url.endswith("/payments/pay_failed_1"):
                return FakeHTTPResponse(
                    {
                        "id": "pay_failed_1",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "failed",
                        "captured": False,
                        "order_id": "order_retry_1",
                        "method": "upi",
                        "error_code": "BAD_REQUEST_ERROR",
                        "error_description": "Payment was declined by customer bank.",
                    }
                )
            if method == "GET" and url.endswith("/payments/pay_failed_2"):
                return FakeHTTPResponse(
                    {
                        "id": "pay_failed_2",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "failed",
                        "captured": False,
                        "order_id": "order_retry_2",
                        "method": "upi",
                        "error_code": "GATEWAY_ERROR",
                        "error_description": "Second attempt failed.",
                    }
                )
            raise AssertionError(f"Unexpected HTTP call: {method} {url}")

        self._setup_mock_adapter(router)
        booking, guest_token = self._create_online_booking()
        ref = booking["booking_reference"]

        # First order allowed without retry policy configured
        r1 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r1.status_code, 201)

        # Verify returns payment_failed (409) & marks attempt failed
        sig1 = _razorpay_checkout_sig(self.KEY_SECRET, "order_retry_1", "pay_failed_1")
        v1 = self.client.post(
            f"/api/public/bookings/{ref}/payments/verify",
            headers={"X-Guest-Token": guest_token},
            json={
                "razorpay_order_id": "order_retry_1",
                "razorpay_payment_id": "pay_failed_1",
                "razorpay_signature": sig1,
            },
        )
        self.assertEqual(v1.status_code, 409)
        self.assertEqual(v1.get_json()["error"], "payment_failed")

        # Retrying when deadline is explicitly unset (None) fails safely (503)
        self.app.config["ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES"] = None
        r_missing_cfg = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r_missing_cfg.status_code, 503)
        self.assertEqual(r_missing_cfg.get_json()["error"], "payment_retry_policy_not_configured")

        # Configure optional explicit cap (1) + 30-min check-in deadline -> verifies optional cap works if set
        self.app.config["ONLINE_PAYMENT_MAX_RETRY_COUNT"] = 1
        self.app.config["ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES"] = 30

        r2 = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r2.status_code, 201)
        self.assertEqual(r2.get_json()["checkout"]["order_id"], "order_retry_2")

        # Fail the 2nd attempt -> now failed_count == 2 > max_retry_count (1)
        sig2 = _razorpay_checkout_sig(self.KEY_SECRET, "order_retry_2", "pay_failed_2")
        v2 = self.client.post(
            f"/api/public/bookings/{ref}/payments/verify",
            headers={"X-Guest-Token": guest_token},
            json={
                "razorpay_order_id": "order_retry_2",
                "razorpay_payment_id": "pay_failed_2",
                "razorpay_signature": sig2,
            },
        )
        self.assertEqual(v2.status_code, 409)

        r3_blocked = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r3_blocked.status_code, 409)
        self.assertEqual(r3_blocked.get_json()["error"], "payment_retry_limit_exceeded")

        # Approved policy: unlimited retries (MAX_RETRY_COUNT = None) until check_in_at + 30 minutes
        self.app.config["ONLINE_PAYMENT_MAX_RETRY_COUNT"] = None
        bk_row = db.session.get(Booking, booking["id"])
        # Still inside check_in_at + 30 min window when check_in_at is 20 minutes ago
        bk_row.check_in_at = datetime.now(timezone.utc) - timedelta(minutes=20)
        bk_row.check_out_at = bk_row.check_in_at + timedelta(hours=2)
        db.session.commit()
        st_open = self.client.get(
            f"/api/public/bookings/{ref}/payments/status",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(st_open.status_code, 200)
        rp_open = st_open.get_json()["retry_policy"]
        self.assertTrue(rp_open["configured"])
        self.assertTrue(rp_open["unlimited_retries"])
        self.assertIsNone(rp_open["max_retry_count"])
        self.assertEqual(rp_open["retry_deadline_anchor"], "check_in_at")
        self.assertTrue(rp_open["allowed"])

        # Independent of UNPAID_BOOKING_GRACE_MINUTES: setting grace=180 MUST NOT extend 30m retry deadline
        self.app.config["UNPAID_BOOKING_GRACE_MINUTES"] = 180
        bk_row = db.session.get(Booking, booking["id"])
        bk_row.check_in_at = datetime.now(timezone.utc) - timedelta(minutes=31)
        bk_row.check_out_at = bk_row.check_in_at + timedelta(hours=2)
        db.session.commit()

        st_exp = self.client.get(
            f"/api/public/bookings/{ref}/payments/status",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(st_exp.status_code, 200)
        rp_exp = st_exp.get_json()["retry_policy"]
        self.assertFalse(rp_exp["allowed"])
        self.assertEqual(rp_exp["reason_code"], "payment_retry_deadline_exceeded")

        r_expired = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(r_expired.status_code, 409)
        self.assertEqual(r_expired.get_json()["error"], "payment_retry_deadline_exceeded")

    # ------------------------------------------------------------------
    # 4. Timeout Recovery via GET /v1/orders?receipt=... (Never Blind POST)
    # ------------------------------------------------------------------
    def test_timeout_recovery_not_created_and_existing_order_and_captured(self):
        # Case A: Timeout on create_order -> stays reconciling -> lookup returns 0 orders -> fails cleanly
        calls = {"post_orders": 0, "get_receipt": 0}

        def timeout_then_empty(req, timeout=10):
            if req.get_method() == "POST" and req.full_url.endswith("/orders"):
                calls["post_orders"] += 1
                raise GatewayTimeoutError("gateway_timeout", "Simulated read timeout.")
            if req.get_method() == "GET" and "/orders?receipt=" in req.full_url:
                calls["get_receipt"] += 1
                return FakeHTTPResponse({"entity": "collection", "count": 0, "items": []})
            raise AssertionError(f"Unexpected call: {req.get_method()} {req.full_url}")

        self._setup_mock_adapter(timeout_then_empty)
        booking_a, tok_a = self._create_online_booking(
            email="timeout.a@example.com",
            phone="+91-9876500011",
            booking_date="2027-02-11",
        )
        r_timeout = self.client.post(
            f"/api/public/bookings/{booking_a['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_a},
        )
        self.assertEqual(r_timeout.status_code, 503)
        self.assertEqual(r_timeout.get_json()["error"], "payment_reconciliation_required")
        attempt_a = PaymentAttempt.query.filter_by(booking_id=booking_a["id"]).one()
        attempt_a_id = attempt_a.id
        self.assertEqual(attempt_a.attempt_status, "reconciling")
        self.assertEqual(attempt_a.reconciliation_status, "pending_lookup")

        # Next /order call MUST reconcile read-only via GET /orders?receipt= and NOT POST /orders blindly!
        r_rec = self.client.post(
            f"/api/public/bookings/{booking_a['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_a},
        )
        self.assertEqual(r_rec.status_code, 409)
        self.assertEqual(r_rec.get_json()["error"], "payment_attempt_reconciled_failed")
        self.assertEqual(calls["post_orders"], 1)
        self.assertEqual(calls["get_receipt"], 1)
        attempt_a = db.session.get(PaymentAttempt, attempt_a_id)
        self.assertEqual(attempt_a.attempt_status, "failed")
        self.assertEqual(attempt_a.reconciliation_status, "reconciled_not_created")

        # Case B: Timeout where Razorpay ACTUALLY created order + captured payment -> reconciles to paid!
        b_calls = {"post_orders": 0, "get_receipt": 0, "get_payments": 0}

        def timeout_then_captured(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                b_calls["post_orders"] += 1
                raise GatewayTimeoutError("gateway_timeout", "Simulated timeout after Razorpay persisted.")
            if method == "GET" and "/orders?" in url:
                b_calls["get_receipt"] += 1
                self.assertEqual(_extract_query_param(url, "count"), "100")
                receipt_val = _extract_query_param(url, "receipt")
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "order_Recovered99",
                                "entity": "order",
                                "amount": 120050,
                                "currency": "INR",
                                "receipt": receipt_val,
                                "status": "paid",
                            }
                        ],
                    }
                )
            if method == "GET" and url.endswith("/orders/order_Recovered99/payments"):
                b_calls["get_payments"] += 1
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "pay_Recovered99",
                                "entity": "payment",
                                "amount": 120050,
                                "currency": "INR",
                                "status": "captured",
                                "captured": True,
                                "order_id": "order_Recovered99",
                                "method": "upi",
                                "created_at": 1790000200,
                            }
                        ],
                    }
                )
            raise AssertionError(f"Unexpected call: {method} {url}")

        self._setup_mock_adapter(timeout_then_captured)
        booking_b, tok_b = self._create_online_booking(
            email="timeout.b@example.com",
            phone="+91-9876500012",
            booking_date="2027-02-12",
        )
        r_b1 = self.client.post(
            f"/api/public/bookings/{booking_b['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_b},
        )
        self.assertEqual(r_b1.status_code, 503)

        # Guest hits /status?reconcile=true -> settles cleanly, zero duplicate orders or Payments!
        r_status = self.client.get(
            f"/api/public/bookings/{booking_b['booking_reference']}/payments/status?reconcile=true",
            headers={"X-Guest-Token": tok_b},
        )
        self.assertEqual(r_status.status_code, 200)
        st_body = r_status.get_json()
        self.assertEqual(st_body["payment_status"], "paid")
        self.assertEqual(st_body["paid_amount"], 1200.5)
        self.assertEqual(st_body["latest_attempt"]["gateway_order_id"], "order_Recovered99")
        self.assertEqual(st_body["latest_attempt"]["attempt_status"], "succeeded")
        self.assertEqual(b_calls["post_orders"], 1)
        self.assertEqual(b_calls["get_receipt"], 1)
        self.assertEqual(b_calls["get_payments"], 1)
        self.assertEqual(Payment.query.filter_by(booking_id=booking_b["id"]).count(), 1)

        # Case C: Timeout where Razorpay created 1 UNPAID order -> resumes same order_id & receipt!
        c_calls = {"post_orders": 0, "get_receipt": 0, "get_payments": 0}

        def timeout_then_unpaid(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                c_calls["post_orders"] += 1
                raise GatewayTimeoutError("gateway_timeout", "Simulated timeout after order create.")
            if method == "GET" and "/orders?" in url:
                c_calls["get_receipt"] += 1
                receipt_val = _extract_query_param(url, "receipt")
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "order_RecoveredUnpaid1",
                                "entity": "order",
                                "amount": 120050,
                                "currency": "INR",
                                "receipt": receipt_val,
                                "status": "created",
                            }
                        ],
                    }
                )
            if method == "GET" and url.endswith("/orders/order_RecoveredUnpaid1/payments"):
                c_calls["get_payments"] += 1
                return FakeHTTPResponse({"entity": "collection", "count": 0, "items": []})
            raise AssertionError(f"Unexpected call: {method} {url}")

        self._setup_mock_adapter(timeout_then_unpaid)
        booking_c, tok_c = self._create_online_booking(
            email="timeout.c@example.com",
            phone="+91-9876500013",
            booking_date="2027-02-13",
        )
        r_c1 = self.client.post(
            f"/api/public/bookings/{booking_c['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_c},
        )
        self.assertEqual(r_c1.status_code, 503)
        orig_attempt_c = PaymentAttempt.query.filter_by(booking_id=booking_c["id"]).one()
        orig_receipt_c = orig_attempt_c.attempt_reference

        # Next /order reconciles 1 matching unpaid order & resumes SAME receipt + SAME order_id!
        r_c2 = self.client.post(
            f"/api/public/bookings/{booking_c['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_c},
        )
        self.assertEqual(r_c2.status_code, 200)
        c2_body = r_c2.get_json()
        self.assertTrue(c2_body["resumed"])
        self.assertTrue(c2_body["reconciled"])
        self.assertEqual(c2_body["checkout"]["order_id"], "order_RecoveredUnpaid1")
        self.assertEqual(c2_body["attempt"]["attempt_reference"], orig_receipt_c)
        self.assertEqual(c2_body["attempt"]["attempt_status"], "pending")
        self.assertEqual(c2_body["attempt"]["reconciliation_status"], "reconciled_existing_order")
        self.assertEqual(c_calls["post_orders"], 1)
        self.assertEqual(Payment.query.filter_by(booking_id=booking_c["id"]).count(), 0)

    # ------------------------------------------------------------------
    # 5. Webhooks: Signature, Dedup, Out-of-Order, Early Unmatched Drain
    # ------------------------------------------------------------------
    def _post_webhook(self, payload: dict, *, event_id: str | None = "evt_001", sig: str | None = None):
        raw_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if event_id is not None:
            headers["X-Razorpay-Event-Id"] = event_id
        computed_sig = sig if sig is not None else _razorpay_webhook_sig(self.WEBHOOK_SECRET, raw_bytes)
        if computed_sig != "__OMIT__":
            headers["X-Razorpay-Signature"] = computed_sig
        return self.client.post("/api/webhooks/payments/razorpay", data=raw_bytes, headers=headers)

    def test_webhook_signature_dedup_and_out_of_order_events(self):
        def router(req, timeout=10):
            body = json.loads(req.data.decode("utf-8"))
            return FakeHTTPResponse(
                {
                    "id": "order_WhTest01",
                    "entity": "order",
                    "amount": 120050,
                    "currency": "INR",
                    "receipt": body["receipt"],
                    "status": "created",
                    "notes": body["notes"],
                }
            )

        self._setup_mock_adapter(router)
        booking, tok = self._create_online_booking()
        ref = booking["booking_reference"]
        r_ord = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        attempt_ref = r_ord.get_json()["attempt"]["attempt_reference"]

        captured_payload = {
            "event": "payment.captured",
            "account_id": "acc_test01",
            "created_at": 1790000500,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_WhCap01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_WhTest01",
                        "method": "wallet",
                        "wallet": "payzapp",
                        "notes": {"attempt_reference": attempt_ref},
                        "created_at": 1790000500,
                    }
                }
            },
        }

        # Invalid signature rejected (401)
        bad = self._post_webhook(captured_payload, event_id="evt_bad", sig="deadbeef")
        self.assertEqual(bad.status_code, 401)
        self.assertEqual(PaymentWebhookEvent.query.count(), 0)

        # Missing event id rejected (400)
        no_id = self._post_webhook(captured_payload, event_id=None)
        self.assertEqual(no_id.status_code, 400)
        self.assertEqual(no_id.get_json()["error"], "missing_webhook_event_id")

        # Valid payment.captured settles booking cleanly
        ok1 = self._post_webhook(captured_payload, event_id="evt_cap_01")
        self.assertEqual(ok1.status_code, 200)
        self.assertEqual(ok1.get_json()["status"], "captured_settled")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)

        # Duplicate webhook event_id ignored cleanly
        ok_dup = self._post_webhook(captured_payload, event_id="evt_cap_01")
        self.assertEqual(ok_dup.status_code, 200)
        self.assertEqual(ok_dup.get_json()["status"], "duplicate_ignored")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)

        # Out-of-order delayed payment.failed MUST NOT overwrite succeeded state
        failed_late = {
            "event": "payment.failed",
            "created_at": 1790000400,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_WhFailLate",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "failed",
                        "captured": False,
                        "order_id": "order_WhTest01",
                        "method": "wallet",
                        "error_code": "BAD_REQUEST_ERROR",
                        "error_description": "Timed out",
                    }
                }
            },
        }
        ooo_resp = self._post_webhook(failed_late, event_id="evt_fail_ooo_01")
        self.assertEqual(ooo_resp.status_code, 200)
        self.assertEqual(ooo_resp.get_json()["status"], "ignored_out_of_order")
        attempt_row = PaymentAttempt.query.filter_by(booking_id=booking["id"]).one()
        self.assertEqual(attempt_row.attempt_status, "succeeded")
        payment_row = Payment.query.filter_by(booking_id=booking["id"]).one()
        self.assertEqual(payment_row.status, "completed")

        # order.paid arriving afterward is also idempotent (zero duplicate Payments)
        order_paid = {
            "event": "order.paid",
            "created_at": 1790000510,
            "payload": {
                "payment": captured_payload["payload"]["payment"],
                "order": {
                    "entity": {
                        "id": "order_WhTest01",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": attempt_ref,
                        "status": "paid",
                    }
                },
            },
        }
        op_resp = self._post_webhook(order_paid, event_id="evt_order_paid_01")
        self.assertEqual(op_resp.status_code, 200)
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)

    def test_unmatched_early_webhook_queued_and_drained_by_transaction_b(self):
        # Simulate webhook arriving BEFORE gateway_order_id is known (and lacking attempt_reference)
        early_payload = {
            "event": "payment.captured",
            "created_at": 1790000600,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_Early01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_Early01",
                        "method": "upi",
                        "created_at": 1790000600,
                    }
                }
            },
        }
        r_wh = self._post_webhook(early_payload, event_id="evt_early_unmatched")
        self.assertEqual(r_wh.status_code, 200)
        self.assertEqual(r_wh.get_json()["status"], "queued_unmatched")
        evt_row = PaymentWebhookEvent.query.filter_by(provider_event_id="evt_early_unmatched").one()
        evt_row_id = evt_row.id
        self.assertEqual(evt_row.processing_status, "unmatched_retry_pending")

        # Now order creation commits order_Early01 -> Transaction B drains unmatched webhook and settles!
        def create_early_order(req, timeout=10):
            body = json.loads(req.data.decode("utf-8"))
            return FakeHTTPResponse(
                {
                    "id": "order_Early01",
                    "entity": "order",
                    "amount": 120050,
                    "currency": "INR",
                    "receipt": body["receipt"],
                    "status": "created",
                    "notes": body["notes"],
                }
            )

        self._setup_mock_adapter(create_early_order)
        booking, tok = self._create_online_booking()
        r_ord = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(r_ord.status_code, 200)
        self.assertEqual(r_ord.get_json()["payment_status"], "paid")
        evt_row = db.session.get(PaymentWebhookEvent, evt_row_id)
        self.assertEqual(evt_row.processing_status, "processed")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)

    # ------------------------------------------------------------------
    # 6. Cancelled Booking Late Payment (Stays Cancelled, Notifies Manager)
    # ------------------------------------------------------------------
    def test_late_captured_payment_after_cancellation_and_refund_resolution(self):
        def router(req, timeout=10):
            body = json.loads(req.data.decode("utf-8"))
            return FakeHTTPResponse(
                {
                    "id": "order_LateCancel01",
                    "entity": "order",
                    "amount": 120050,
                    "currency": "INR",
                    "receipt": body["receipt"],
                    "status": "created",
                    "notes": body["notes"],
                }
            )

        self._setup_mock_adapter(router)
        booking, tok = self._create_online_booking()
        ref = booking["booking_reference"]
        r_ord = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(r_ord.status_code, 201)
        attempt_ref = r_ord.get_json()["attempt"]["attempt_reference"]

        # Cancel booking (simulating 30-min unpaid expiry or guest cancellation before capture)
        cancel_resp = self.client.patch(
            f"/api/public/bookings/{ref}/cancel",
            headers={"X-Guest-Token": tok},
            json={"cancellation_reason": "Guest cancelled before payment arrived."},
        )
        self.assertEqual(cancel_resp.status_code, 200)

        # Now Razorpay webhook delivers a verified payment.captured for that cancelled booking
        late_wh = {
            "event": "payment.captured",
            "created_at": 1790000700,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_LateCap01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_LateCancel01",
                        "method": "card",
                        "notes": {"attempt_reference": attempt_ref},
                        "created_at": 1790000700,
                    }
                }
            },
        }
        wh_resp = self._post_webhook(late_wh, event_id="evt_late_cancel_01")
        self.assertEqual(wh_resp.status_code, 200)
        wh_body = wh_resp.get_json()
        self.assertEqual(wh_body["status"], "late_payment_review")
        self.assertEqual(wh_body["booking_status"], "cancelled")
        self.assertEqual(wh_body["attempt_status"], "late_after_cancellation")

        # Booking stays cancelled, never reactivated, and balance/payment_status are NOT falsely 'paid'
        bk_row = db.session.get(Booking, booking["id"])
        self.assertEqual(bk_row.status, "cancelled")

        guest_get = self.client.get(
            f"/api/public/bookings/{ref}",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(guest_get.status_code, 200)
        g_bk = guest_get.get_json()["booking"]
        self.assertEqual(g_bk["status"], "cancelled")
        self.assertEqual(g_bk["payment_status"], "unpaid")
        self.assertTrue(g_bk["late_payment_review"])

        # Flagged Payment record preserved
        late_payment = Payment.query.filter_by(booking_id=booking["id"]).one()
        self.assertEqual(late_payment.status, "completed")
        self.assertTrue(late_payment.post_cancellation)
        self.assertTrue(late_payment.requires_investigation)
        self.assertEqual(late_payment.investigation_status, "late_payment_review")

        # Summary keeps earned revenue clean while surfacing late review count/amount
        summary = self.client.get(
            f"/api/payments/summary?branch_id={self.branch_vns_id}",
            headers=self._auth(self.mgr_vns_tok),
        ).get_json()
        self.assertEqual(summary["gross_collected_amount"], 0.0)
        self.assertEqual(summary["net_collected_amount"], 0.0)
        self.assertEqual(summary["late_payment_review_count"], 1)
        self.assertEqual(summary["late_payment_unapplied_amount"], 1200.5)

        # VNS Branch Manager & Owner receive late_payment_after_cancellation notification alongside booking confirmation; LBN does NOT!
        vns_notifs = self.client.get(
            "/api/notifications?notification_type=late_payment_after_cancellation",
            headers=self._auth(self.mgr_vns_tok),
        ).get_json()["notifications"]
        self.assertEqual(len(vns_notifs), 1)
        self.assertEqual(vns_notifs[0]["payment_id"], late_payment.id)
        self.assertEqual(vns_notifs[0]["booking_id"], booking["id"])

        lbn_notifs = self.client.get(
            "/api/notifications?notification_type=late_payment_after_cancellation",
            headers=self._auth(self.mgr_lbn_tok),
        ).get_json()["notifications"]
        self.assertEqual(len(lbn_notifs), 0)

        owner_notifs = self.client.get(
            "/api/notifications",
            headers=self._auth(self.owner_tok),
        ).get_json()["notifications"]
        self.assertEqual(
            {item["notification_type"] for item in owner_notifs},
            {"guest_booking_confirmed", "booking_cancelled", "late_payment_after_cancellation"},
        )

        # Manual staff refund resolves late_payment_review cleanly
        refund_resp = self.client.post(
            f"/api/payments/{late_payment.id}/refund",
            headers=self._auth(self.mgr_vns_tok),
            json={"refund_amount": 1200.5, "refund_reason": "Manual refund after late capture investigation."},
        )
        self.assertEqual(refund_resp.status_code, 200)
        ref_pay = refund_resp.get_json()["payment"]
        self.assertEqual(ref_pay["status"], "refunded")
        self.assertFalse(ref_pay["requires_investigation"])
        self.assertEqual(ref_pay["investigation_status"], "resolved")

    # ------------------------------------------------------------------
    # 7. Concurrent Duplicate Verification
    # ------------------------------------------------------------------
    def test_concurrent_duplicate_payment_verification_creates_single_payment(self):
        def router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                body = json.loads(req.data.decode("utf-8"))
                return FakeHTTPResponse(
                    {
                        "id": "order_Conc01",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "created",
                        "notes": body["notes"],
                    }
                )
            if method == "GET" and url.endswith("/payments/pay_Conc01"):
                return FakeHTTPResponse(
                    {
                        "id": "pay_Conc01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_Conc01",
                        "method": "upi",
                        "created_at": 1790000800,
                    }
                )
            raise AssertionError(f"Unexpected HTTP call: {method} {url}")

        self._setup_mock_adapter(router)
        booking, tok = self._create_online_booking()
        ref = booking["booking_reference"]
        r_ord = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(r_ord.status_code, 201)
        sig = _razorpay_checkout_sig(self.KEY_SECRET, "order_Conc01", "pay_Conc01")
        verify_payload = {
            "razorpay_order_id": "order_Conc01",
            "razorpay_payment_id": "pay_Conc01",
            "razorpay_signature": sig,
        }

        barrier = threading.Barrier(2)
        results = []

        def worker():
            with self.app.app_context():
                barrier.wait(timeout=5)
                body, err = verify_guest_payment(
                    booking_id=booking["id"],
                    booking_reference=ref,
                    payload=verify_payload,
                )
                results.append((body, err))

        t1 = threading.Thread(target=worker)
        t2 = threading.Thread(target=worker)
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)

        self.assertEqual(len(results), 2)
        for body, err in results:
            self.assertIsNone(err, f"Unexpected error: {err}")
            self.assertEqual(body["payment_status"], "paid")

        db.session.remove()
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)
        attempt = PaymentAttempt.query.filter_by(booking_id=booking["id"]).one()
        self.assertEqual(attempt.attempt_status, "succeeded")

    # ------------------------------------------------------------------
    # 8. Guest-Token Isolation, Header-Only Security & Auto-Cancel Interaction
    # ------------------------------------------------------------------
    def test_guest_token_security_and_unauthenticated_rejections(self):
        booking_a, tok_a = self._create_online_booking(
            email="sec.a@example.com",
            phone="+91-9876500021",
            booking_date="2027-02-15",
        )
        booking_b, tok_b = self._create_online_booking(
            branch=self.branch_lbn,
            room=self.room_lbn_201,
            email="sec.b@example.com",
            phone="+91-9876500022",
            booking_date="2027-02-16",
        )
        ref_a = booking_a["booking_reference"]
        ref_b = booking_b["booking_reference"]

        # Unauthenticated requests rejected (401)
        self.assertEqual(self.client.post(f"/api/public/bookings/{ref_a}/payments/order").status_code, 401)
        self.assertEqual(
            self.client.post(
                f"/api/public/bookings/{ref_a}/payments/verify",
                json={"razorpay_order_id": "o", "razorpay_payment_id": "p", "razorpay_signature": "s"},
            ).status_code,
            401,
        )
        self.assertEqual(self.client.get(f"/api/public/bookings/{ref_a}/payments/status").status_code, 401)

        # Staff JWT cannot substitute for X-Guest-Token
        staff_try = self.client.post(
            f"/api/public/bookings/{ref_a}/payments/order",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(staff_try.status_code, 401)

        # Query-param guest_token rejected (400)
        q_try = self.client.get(f"/api/public/bookings/{ref_a}/payments/status?guest_token={tok_a}")
        self.assertEqual(q_try.status_code, 400)

        # Body guest_token rejected (400)
        b_try = self.client.post(
            f"/api/public/bookings/{ref_a}/payments/order",
            headers={"X-Guest-Token": tok_a},
            json={"guest_token": tok_a},
        )
        self.assertEqual(b_try.status_code, 400)

        # Cross-booking token rejected (403)
        self.assertEqual(
            self.client.post(
                f"/api/public/bookings/{ref_b}/payments/order",
                headers={"X-Guest-Token": tok_a},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/public/bookings/{ref_b}/payments/status",
                headers={"X-Guest-Token": tok_a},
            ).status_code,
            403,
        )

    def test_pending_attempt_does_not_block_unpaid_auto_cancellation_and_settled_payment_does(self):
        def router(req, timeout=10):
            if req.get_method() == "POST" and req.full_url.endswith("/orders"):
                body = json.loads(req.data.decode("utf-8"))
                oid = "order_ExpPending" if body["notes"]["booking_reference"] == ref_1 else "order_ExpPaid"
                return FakeHTTPResponse(
                    {
                        "id": oid,
                        "entity": "order",
                        "amount": body["amount"],
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "created",
                        "notes": body["notes"],
                    }
                )
            if req.get_method() == "GET" and req.full_url.endswith("/payments/pay_ExpPaid"):
                return FakeHTTPResponse(
                    {
                        "id": "pay_ExpPaid",
                        "entity": "payment",
                        "amount": 100000,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_ExpPaid",
                        "method": "upi",
                        "created_at": 1790000900,
                    }
                )
            raise AssertionError(f"Unexpected call: {req.get_method()} {req.full_url}")

        self._setup_mock_adapter(router)
        bk_1, tok_1 = self._create_online_booking(
            email="exp.1@example.com",
            phone="+91-9876500031",
            booking_date="2027-02-20",
        )
        bk_2, tok_2 = self._create_online_booking(
            branch=self.branch_lbn,
            room=self.room_lbn_201,
            email="exp.2@example.com",
            phone="+91-9876500032",
            booking_date="2027-02-20",
        )
        ref_1 = bk_1["booking_reference"]
        ref_2 = bk_2["booking_reference"]

        # Both create orders; only bk_2 completes capture
        self.assertEqual(
            self.client.post(f"/api/public/bookings/{ref_1}/payments/order", headers={"X-Guest-Token": tok_1}).status_code,
            201,
        )
        self.assertEqual(
            self.client.post(f"/api/public/bookings/{ref_2}/payments/order", headers={"X-Guest-Token": tok_2}).status_code,
            201,
        )
        sig_2 = _razorpay_checkout_sig(self.KEY_SECRET, "order_ExpPaid", "pay_ExpPaid")
        self.assertEqual(
            self.client.post(
                f"/api/public/bookings/{ref_2}/payments/verify",
                headers={"X-Guest-Token": tok_2},
                json={
                    "razorpay_order_id": "order_ExpPaid",
                    "razorpay_payment_id": "pay_ExpPaid",
                    "razorpay_signature": sig_2,
                },
            ).status_code,
            200,
        )

        # Backdate both bookings' check_in_at past 30-min grace and execute cancel_expired_unpaid_bookings
        row_1 = db.session.get(Booking, bk_1["id"])
        row_2 = db.session.get(Booking, bk_2["id"])
        past_ref = datetime.now(timezone.utc)
        row_1.check_in_at = past_ref - timedelta(minutes=35)
        row_1.check_out_at = past_ref + timedelta(hours=2)
        row_2.check_in_at = past_ref - timedelta(minutes=35)
        row_2.check_out_at = past_ref + timedelta(hours=2)
        db.session.commit()

        res = cancel_expired_unpaid_bookings(reference_time=past_ref)
        self.assertIn(bk_1["id"], res["cancelled_booking_ids"])
        self.assertNotIn(bk_2["id"], res["cancelled_booking_ids"])
        self.assertEqual(db.session.get(Booking, bk_1["id"]).status, "cancelled")
        self.assertEqual(db.session.get(Booking, bk_2["id"]).status, "confirmed")

    def test_early_webhook_via_attempt_reference_and_failed_then_captured_recovery_and_staff_offline_guard(self):
        # 1. Simulate early webhook arriving while create_order is still in-flight (status='initiating', gateway_order_id=None)
        def slow_order_creation_with_early_webhook(req, timeout=10):
            body = json.loads(req.data.decode("utf-8"))
            early_wh = {
                "event": "payment.captured",
                "created_at": 1790001000,
                "payload": {
                    "payment": {
                        "entity": {
                            "id": "pay_EarlyRef01",
                            "entity": "payment",
                            "amount": 120050,
                            "currency": "INR",
                            "status": "captured",
                            "captured": True,
                            "order_id": "order_EarlyRef01",
                            "method": "upi",
                            "notes": {"attempt_reference": body["receipt"]},
                            "created_at": 1790001000,
                        }
                    }
                },
            }
            with self.app.test_client() as wh_client:
                raw_bytes = json.dumps(early_wh, separators=(",", ":")).encode("utf-8")
                sig = _razorpay_webhook_sig(self.WEBHOOK_SECRET, raw_bytes)
                resp = wh_client.post(
                    "/api/webhooks/payments/razorpay",
                    data=raw_bytes,
                    headers={
                        "Content-Type": "application/json",
                        "X-Razorpay-Event-Id": "evt_early_ref_01",
                        "X-Razorpay-Signature": sig,
                    },
                )
                self.assertEqual(resp.status_code, 200)
                self.assertEqual(resp.get_json()["status"], "captured_settled")
            return FakeHTTPResponse(
                {
                    "id": "order_EarlyRef01",
                    "entity": "order",
                    "amount": 120050,
                    "currency": "INR",
                    "receipt": body["receipt"],
                    "status": "created",
                    "notes": body["notes"],
                }
            )

        self._setup_mock_adapter(slow_order_creation_with_early_webhook)
        bk_early, tok_early = self._create_online_booking(
            email="early.ref@example.com",
            phone="+91-9876500041",
            booking_date="2027-02-22",
        )
        r_early = self.client.post(
            f"/api/public/bookings/{bk_early['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_early},
        )
        self.assertEqual(r_early.status_code, 200)
        self.assertEqual(r_early.get_json()["payment_status"], "paid")
        self.assertEqual(Payment.query.filter_by(booking_id=bk_early["id"]).count(), 1)

        # 2. Failed webhook arrives before delayed payment.captured -> recovers cleanly without duplicate Payment
        def create_ooo_order(req, timeout=10):
            body = json.loads(req.data.decode("utf-8"))
            return FakeHTTPResponse(
                {
                    "id": "order_OooRecover01",
                    "entity": "order",
                    "amount": 120050,
                    "currency": "INR",
                    "receipt": body["receipt"],
                    "status": "created",
                    "notes": body["notes"],
                }
            )

        self._setup_mock_adapter(create_ooo_order)
        bk_ooo, tok_ooo = self._create_online_booking(
            email="ooo.recover@example.com",
            phone="+91-9876500042",
            booking_date="2027-02-23",
        )
        self.assertEqual(
            self.client.post(
                f"/api/public/bookings/{bk_ooo['booking_reference']}/payments/order",
                headers={"X-Guest-Token": tok_ooo},
            ).status_code,
            201,
        )
        fail_first = {
            "event": "payment.failed",
            "created_at": 1790001100,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_OooFail",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "failed",
                        "captured": False,
                        "order_id": "order_OooRecover01",
                        "method": "upi",
                        "error_code": "TEMP_FAIL",
                        "error_description": "Transient bank fail",
                    }
                }
            },
        }
        self.assertEqual(
            self._post_webhook(fail_first, event_id="evt_ooo_fail_first").get_json()["status"],
            "payment_failed_recorded",
        )
        cap_second = {
            "event": "payment.captured",
            "created_at": 1790001110,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_OooCapSecond",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_OooRecover01",
                        "method": "upi",
                        "created_at": 1790001110,
                    }
                }
            },
        }
        self.assertEqual(
            self._post_webhook(cap_second, event_id="evt_ooo_cap_second").get_json()["status"],
            "captured_settled",
        )
        self.assertEqual(Payment.query.filter_by(booking_id=bk_ooo["id"]).count(), 1)

        # 3. Offline staff POST /api/payments still rejects 'netbanking', while GET /api/payments?payment_method=netbanking works
        offline_netbanking = self.client.post(
            "/api/payments",
            headers=self._auth(self.mgr_vns_tok),
            json={
                "booking_id": bk_ooo["id"],
                "amount": 100.0,
                "payment_method": "netbanking",
                "status": "completed",
            },
        )
        self.assertEqual(offline_netbanking.status_code, 400)
        list_netbank = self.client.get(
            "/api/payments?payment_method=netbanking",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(list_netbank.status_code, 200)

    def test_ambiguous_multiple_orders_on_reconcile_fails_safely(self):
        ambig_calls = {"post_orders": 0, "get_receipt": 0}

        def ambiguous_router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                ambig_calls["post_orders"] += 1
                raise GatewayTimeoutError("gateway_timeout", "Simulated timeout.")
            if method == "GET" and "/orders?" in url:
                ambig_calls["get_receipt"] += 1
                receipt_val = _extract_query_param(url, "receipt")
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 2,
                        "items": [
                            {"id": "order_dup1", "entity": "order", "amount": 120050, "currency": "INR", "receipt": receipt_val},
                            {"id": "order_dup2", "entity": "order", "amount": 120050, "currency": "INR", "receipt": receipt_val},
                        ],
                    }
                )
            raise AssertionError(f"Unexpected call: {method} {url}")

        self._setup_mock_adapter(ambiguous_router)
        booking, tok = self._create_online_booking(
            email="ambig@example.com",
            phone="+91-9876500051",
            booking_date="2027-02-24",
        )
        ref = booking["booking_reference"]
        self.assertEqual(
            self.client.post(f"/api/public/bookings/{ref}/payments/order", headers={"X-Guest-Token": tok}).status_code,
            503,
        )
        rec = self.client.post(f"/api/public/bookings/{ref}/payments/order", headers={"X-Guest-Token": tok})
        self.assertEqual(rec.status_code, 503)
        self.assertEqual(rec.get_json()["error"], "payment_reconciliation_required")
        attempt = PaymentAttempt.query.filter_by(booking_id=booking["id"]).one()
        self.assertEqual(attempt.attempt_status, "reconciling")
        self.assertEqual(attempt.reconciliation_status, "manual_review_required")

        # Subsequent /order and /status?reconcile=true preserve manual_review_required without extra calls!
        rec_again = self.client.post(f"/api/public/bookings/{ref}/payments/order", headers={"X-Guest-Token": tok})
        self.assertEqual(rec_again.status_code, 503)
        st_again = self.client.get(
            f"/api/public/bookings/{ref}/payments/status?reconcile=true",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(st_again.status_code, 200)
        self.assertTrue(st_again.get_json()["reconciliation_pending"])
        self.assertEqual(st_again.get_json()["latest_attempt"]["reconciliation_status"], "manual_review_required")
        self.assertEqual(ambig_calls["post_orders"], 1)
        self.assertEqual(ambig_calls["get_receipt"], 1)
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 0)

    def test_recovery_api_timeout_preserves_reconciling_and_creates_no_second_order(self):
        calls = {"post_orders": 0, "get_receipt": 0}

        def both_timeout(req, timeout=10):
            if req.get_method() == "POST" and req.full_url.endswith("/orders"):
                calls["post_orders"] += 1
                raise GatewayTimeoutError("gateway_timeout", "Create timed out.")
            if req.get_method() == "GET" and "/orders?" in req.full_url:
                calls["get_receipt"] += 1
                raise GatewayTimeoutError("gateway_timeout", "Lookup timed out.")
            raise AssertionError(f"Unexpected call: {req.get_method()} {req.full_url}")

        self._setup_mock_adapter(both_timeout)
        booking, tok = self._create_online_booking(
            email="lookup.timeout@example.com",
            phone="+91-9876500052",
            booking_date="2027-02-25",
        )
        ref = booking["booking_reference"]
        r1 = self.client.post(f"/api/public/bookings/{ref}/payments/order", headers={"X-Guest-Token": tok})
        self.assertEqual(r1.status_code, 503)

        r2 = self.client.post(f"/api/public/bookings/{ref}/payments/order", headers={"X-Guest-Token": tok})
        self.assertEqual(r2.status_code, 503)
        self.assertEqual(r2.get_json()["error"], "payment_reconciliation_required")

        r3 = self.client.get(
            f"/api/public/bookings/{ref}/payments/status?reconcile=true",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(r3.status_code, 200)
        body3 = r3.get_json()
        self.assertEqual(body3["payment_status"], "unpaid")
        self.assertTrue(body3["reconciliation_pending"])
        self.assertEqual(body3["latest_attempt"]["attempt_status"], "reconciling")
        self.assertEqual(body3["latest_attempt"]["reconciliation_status"], "pending_lookup")
        self.assertEqual(calls["post_orders"], 1)
        self.assertEqual(calls["get_receipt"], 2)
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 0)

    def test_recovery_rejects_unverified_paid_order_authorized_only_and_amount_mismatch(self):
        # 1. Recovered order with status="paid" but NO captured payment -> manual_review_required, NEVER paid
        def paid_without_capture(req, timeout=10):
            url = req.full_url
            if req.get_method() == "POST" and url.endswith("/orders"):
                raise GatewayTimeoutError("gateway_timeout", "Simulated timeout.")
            if req.get_method() == "GET" and "/orders?" in url:
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "order_PaidNoCap",
                                "entity": "order",
                                "amount": 120050,
                                "currency": "INR",
                                "receipt": _extract_query_param(url, "receipt"),
                                "status": "paid",
                            }
                        ],
                    }
                )
            if req.get_method() == "GET" and url.endswith("/orders/order_PaidNoCap/payments"):
                return FakeHTTPResponse({"entity": "collection", "count": 0, "items": []})
            raise AssertionError(f"Unexpected call: {req.get_method()} {url}")

        self._setup_mock_adapter(paid_without_capture)
        bk1, tok1 = self._create_online_booking(
            email="paidnocap@example.com",
            phone="+91-9876500053",
            booking_date="2027-02-26",
        )
        self.assertEqual(
            self.client.post(f"/api/public/bookings/{bk1['booking_reference']}/payments/order", headers={"X-Guest-Token": tok1}).status_code,
            503,
        )
        rec1 = self.client.post(
            f"/api/public/bookings/{bk1['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok1},
        )
        self.assertEqual(rec1.status_code, 503)
        att1 = PaymentAttempt.query.filter_by(booking_id=bk1["id"]).one()
        self.assertEqual(att1.attempt_status, "reconciling")
        self.assertEqual(att1.reconciliation_status, "manual_review_required")
        self.assertEqual(att1.failure_code, "order_paid_missing_capture")
        self.assertEqual(Payment.query.filter_by(booking_id=bk1["id"]).count(), 0)

        # 2. Recovered order with authorized-only (captured=False) payment -> NOT paid, resumes pending
        def authorized_only_router(req, timeout=10):
            url = req.full_url
            if req.get_method() == "POST" and url.endswith("/orders"):
                raise GatewayTimeoutError("gateway_timeout", "Simulated timeout.")
            if req.get_method() == "GET" and "/orders?" in url:
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "order_AuthOnlyRec",
                                "entity": "order",
                                "amount": 120050,
                                "currency": "INR",
                                "receipt": _extract_query_param(url, "receipt"),
                                "status": "attempted",
                            }
                        ],
                    }
                )
            if req.get_method() == "GET" and url.endswith("/orders/order_AuthOnlyRec/payments"):
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "pay_AuthOnlyRec",
                                "entity": "payment",
                                "amount": 120050,
                                "currency": "INR",
                                "status": "authorized",
                                "captured": False,
                                "order_id": "order_AuthOnlyRec",
                                "method": "card",
                            }
                        ],
                    }
                )
            raise AssertionError(f"Unexpected call: {req.get_method()} {url}")

        self._setup_mock_adapter(authorized_only_router)
        bk2, tok2 = self._create_online_booking(
            email="authrec@example.com",
            phone="+91-9876500054",
            booking_date="2027-02-27",
        )
        self.assertEqual(
            self.client.post(f"/api/public/bookings/{bk2['booking_reference']}/payments/order", headers={"X-Guest-Token": tok2}).status_code,
            503,
        )
        rec2 = self.client.post(
            f"/api/public/bookings/{bk2['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok2},
        )
        self.assertEqual(rec2.status_code, 200)
        self.assertEqual(rec2.get_json()["payment_status"], "unpaid")
        self.assertEqual(Payment.query.filter_by(booking_id=bk2["id"]).count(), 0)

        # 3. Recovered order with wrong amount -> manual_review_required, never resumed
        def amount_mismatch_router(req, timeout=10):
            url = req.full_url
            if req.get_method() == "POST" and url.endswith("/orders"):
                raise GatewayTimeoutError("gateway_timeout", "Simulated timeout.")
            if req.get_method() == "GET" and "/orders?" in url:
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "order_WrongAmt",
                                "entity": "order",
                                "amount": 99900,
                                "currency": "INR",
                                "receipt": _extract_query_param(url, "receipt"),
                                "status": "created",
                            }
                        ],
                    }
                )
            if req.get_method() == "GET" and url.endswith("/orders/order_WrongAmt/payments"):
                return FakeHTTPResponse({"entity": "collection", "count": 0, "items": []})
            raise AssertionError(f"Unexpected call: {req.get_method()} {url}")

        self._setup_mock_adapter(amount_mismatch_router)
        bk3, tok3 = self._create_online_booking(
            email="amtrec@example.com",
            phone="+91-9876500055",
            booking_date="2027-02-28",
        )
        self.assertEqual(
            self.client.post(f"/api/public/bookings/{bk3['booking_reference']}/payments/order", headers={"X-Guest-Token": tok3}).status_code,
            503,
        )
        rec3 = self.client.post(
            f"/api/public/bookings/{bk3['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok3},
        )
        self.assertEqual(rec3.status_code, 503)
        att3 = PaymentAttempt.query.filter_by(booking_id=bk3["id"]).one()
        self.assertEqual(att3.reconciliation_status, "manual_review_required")
        self.assertEqual(att3.failure_code, "reconciled_order_mismatch")

    def test_duplicate_receipt_http_400_and_concurrent_lock_recovery(self):
        # Case A: ORD-05 400 "Order receipt should be unique." with metadata.order_id -> recovers via GET /orders/:id
        a_calls = {"post_orders": 0, "get_order": 0, "get_payments": 0}
        saved_receipt_a = {"val": None}

        def dup_with_metadata_router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                a_calls["post_orders"] += 1
                saved_receipt_a["val"] = json.loads(req.data.decode("utf-8"))["receipt"]
                raise _razorpay_http_error(
                    400,
                    {
                        "error": {
                            "code": "BAD_REQUEST_ERROR",
                            "description": "Order receipt should be unique.",
                            "reason": "input_validation_failed",
                            "metadata": {"order_id": "order_ExistingMeta01"},
                        }
                    },
                )
            if method == "GET" and url.endswith("/orders/order_ExistingMeta01"):
                a_calls["get_order"] += 1
                return FakeHTTPResponse(
                    {
                        "id": "order_ExistingMeta01",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": saved_receipt_a["val"],
                        "status": "created",
                    }
                )
            if method == "GET" and url.endswith("/orders/order_ExistingMeta01/payments"):
                a_calls["get_payments"] += 1
                return FakeHTTPResponse({"entity": "collection", "count": 0, "items": []})
            raise AssertionError(f"Unexpected call: {method} {url}")

        self._setup_mock_adapter(dup_with_metadata_router)
        bk_a, tok_a = self._create_online_booking(
            email="dup.meta@example.com",
            phone="+91-9876500056",
            booking_date="2027-03-01",
        )
        r_a = self.client.post(
            f"/api/public/bookings/{bk_a['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_a},
        )
        self.assertEqual(r_a.status_code, 200)
        body_a = r_a.get_json()
        self.assertTrue(body_a["resumed"])
        self.assertTrue(body_a["reconciled"])
        self.assertEqual(body_a["checkout"]["order_id"], "order_ExistingMeta01")
        self.assertEqual(a_calls["post_orders"], 1)
        self.assertEqual(a_calls["get_order"], 1)
        self.assertEqual(PaymentAttempt.query.filter_by(booking_id=bk_a["id"]).count(), 1)

        # Case B: 400 "Duplicate request. This request has already been processed." without metadata.order_id,
        # and receipt lookup returns 0 matches (contradictory state) -> manual_review_required, NEVER marks failed!
        b_calls = {"post_orders": 0, "get_receipt": 0}

        def dup_contradictory_router(req, timeout=10):
            if req.get_method() == "POST" and req.full_url.endswith("/orders"):
                b_calls["post_orders"] += 1
                raise _razorpay_http_error(
                    400,
                    {
                        "error": {
                            "code": "BAD_REQUEST_ERROR",
                            "description": "Duplicate request. This request has already been processed.",
                            "reason": "input_validation_failed",
                        }
                    },
                )
            if req.get_method() == "GET" and "/orders?" in req.full_url:
                b_calls["get_receipt"] += 1
                return FakeHTTPResponse({"entity": "collection", "count": 0, "items": []})
            raise AssertionError(f"Unexpected call: {req.get_method()} {req.full_url}")

        self._setup_mock_adapter(dup_contradictory_router)
        bk_b, tok_b = self._create_online_booking(
            email="dup.contra@example.com",
            phone="+91-9876500057",
            booking_date="2027-03-02",
        )
        r_b = self.client.post(
            f"/api/public/bookings/{bk_b['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_b},
        )
        self.assertEqual(r_b.status_code, 503)
        self.assertEqual(r_b.get_json()["error"], "payment_reconciliation_required")
        att_b = PaymentAttempt.query.filter_by(booking_id=bk_b["id"]).one()
        self.assertEqual(att_b.attempt_status, "reconciling")
        self.assertEqual(att_b.reconciliation_status, "manual_review_required")
        self.assertEqual(att_b.failure_code, "duplicate_receipt_unresolvable")
        self.assertEqual(b_calls["post_orders"], 1)

        # Case C: Concurrent lock 400 "Another request in progress for the same process." -> reconciling/pending_lookup
        def concurrent_lock_router(req, timeout=10):
            if req.get_method() == "POST" and req.full_url.endswith("/orders"):
                raise _razorpay_http_error(
                    400,
                    {
                        "error": {
                            "code": "BAD_REQUEST_ERROR",
                            "description": "Another request in progress for the same process.",
                        }
                    },
                )
            raise AssertionError(f"Unexpected call: {req.get_method()} {req.full_url}")

        self._setup_mock_adapter(concurrent_lock_router)
        bk_c, tok_c = self._create_online_booking(
            email="dup.lock@example.com",
            phone="+91-9876500058",
            booking_date="2027-03-03",
        )
        r_c = self.client.post(
            f"/api/public/bookings/{bk_c['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok_c},
        )
        self.assertEqual(r_c.status_code, 503)
        att_c = PaymentAttempt.query.filter_by(booking_id=bk_c["id"]).one()
        self.assertEqual(att_c.attempt_status, "reconciling")
        self.assertEqual(att_c.reconciliation_status, "pending_lookup")

    def test_unique_receipt_flag_reuse_and_idempotent_paid_replay_requires_capture(self):
        # When RAZORPAY_USE_UNIQUE_RECEIPT=True, adapter sends unique_receipt=True.
        # Even if POST /v1/orders replays an order whose status="paid", authoritative /payments fetch MUST confirm capture.
        calls = {"post_orders": 0, "get_order": 0, "get_payments": 0}
        sent_bodies = []

        def unique_receipt_router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                calls["post_orders"] += 1
                body = json.loads(req.data.decode("utf-8"))
                sent_bodies.append(body)
                return FakeHTTPResponse(
                    {
                        "id": "order_UniquePaid01",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "paid",
                        "notes": body["notes"],
                    }
                )
            if method == "GET" and url.endswith("/orders/order_UniquePaid01"):
                calls["get_order"] += 1
                return FakeHTTPResponse(
                    {
                        "id": "order_UniquePaid01",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": sent_bodies[-1]["receipt"],
                        "status": "paid",
                    }
                )
            if method == "GET" and url.endswith("/orders/order_UniquePaid01/payments"):
                calls["get_payments"] += 1
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "pay_UniqueCap01",
                                "entity": "payment",
                                "amount": 120050,
                                "currency": "INR",
                                "status": "captured",
                                "captured": True,
                                "order_id": "order_UniquePaid01",
                                "method": "upi",
                                "created_at": 1790001200,
                            }
                        ],
                    }
                )
            raise AssertionError(f"Unexpected call: {method} {url}")

        self.app.config["RAZORPAY_USE_UNIQUE_RECEIPT"] = True
        adapter = RazorpayAdapter(
            key_id=self.KEY_ID,
            key_secret=self.KEY_SECRET,
            webhook_secret=self.WEBHOOK_SECRET,
            environment="test",
            live_mode_approved=False,
            unique_receipt=True,
            urlopen_fn=unique_receipt_router,
        )
        self.app.config["PAYMENT_GATEWAY_ADAPTER_OVERRIDE"] = adapter

        booking, tok = self._create_online_booking(
            email="unique.rec@example.com",
            phone="+91-9876500059",
            booking_date="2027-03-04",
        )
        r = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertTrue(sent_bodies[0].get("unique_receipt"))
        self.assertEqual(body["payment_status"], "paid")
        self.assertEqual(calls["post_orders"], 1)
        self.assertEqual(calls["get_order"], 1)
        self.assertEqual(calls["get_payments"], 1)
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)
        self.assertEqual(PaymentAttempt.query.filter_by(booking_id=booking["id"]).count(), 1)

    def test_verify_timeout_transitions_to_reconciling_and_recovers_via_status_reconcile(self):
        state = {"phase": "timeout", "post_orders": 0}

        def timeout_then_capture_router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                state["post_orders"] += 1
                body = json.loads(req.data.decode("utf-8"))
                return FakeHTTPResponse(
                    {
                        "id": "order_VerTimeout01",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "created",
                    }
                )
            if method == "GET" and url.endswith("/payments/pay_VerTimeout01"):
                if state["phase"] == "timeout":
                    raise GatewayTimeoutError("gateway_timeout", "Simulated timeout on verify fetch.")
                if state["phase"] == "still_unknown":
                    raise GatewayTimeoutError("gateway_timeout", "Still timing out.")
                return FakeHTTPResponse(
                    {
                        "id": "pay_VerTimeout01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_VerTimeout01",
                        "method": "upi",
                        "created_at": 1790001300,
                    }
                )
            if method == "GET" and url.endswith("/orders/order_VerTimeout01"):
                return FakeHTTPResponse(
                    {
                        "id": "order_VerTimeout01",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "paid" if state["phase"] == "captured" else "attempted",
                    }
                )
            if method == "GET" and url.endswith("/orders/order_VerTimeout01/payments"):
                if state["phase"] == "captured":
                    return FakeHTTPResponse(
                        {
                            "entity": "collection",
                            "count": 1,
                            "items": [
                                {
                                    "id": "pay_VerTimeout01",
                                    "entity": "payment",
                                    "amount": 120050,
                                    "currency": "INR",
                                    "status": "captured",
                                    "captured": True,
                                    "order_id": "order_VerTimeout01",
                                    "method": "upi",
                                    "created_at": 1790001300,
                                }
                            ],
                        }
                    )
                return FakeHTTPResponse({"entity": "collection", "count": 0, "items": []})
            raise AssertionError(f"Unexpected call: {method} {url}")

        self._setup_mock_adapter(timeout_then_capture_router)
        booking, tok = self._create_online_booking(
            email="ver.timeout@example.com",
            phone="+91-9876500060",
            booking_date="2027-03-05",
        )
        ord_res = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(ord_res.status_code, 201)
        attempt_ref = ord_res.get_json()["attempt"]["attempt_reference"]

        sig = _razorpay_checkout_sig(self.KEY_SECRET, "order_VerTimeout01", "pay_VerTimeout01")
        ver_res = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/verify",
            headers={"X-Guest-Token": tok},
            json={
                "attempt_reference": attempt_ref,
                "razorpay_order_id": "order_VerTimeout01",
                "razorpay_payment_id": "pay_VerTimeout01",
                "razorpay_signature": sig,
            },
        )
        self.assertEqual(ver_res.status_code, 503)
        self.assertEqual(ver_res.get_json()["error"], "payment_reconciliation_required")

        # Persisted reconciling state must survive refresh and prevent duplicate order creation
        state["phase"] = "still_unknown"
        st1 = self.client.get(
            f"/api/public/bookings/{booking['booking_reference']}/payments/status?reconcile=true",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(st1.status_code, 200)
        st1_body = st1.get_json()
        self.assertEqual(st1_body["payment_status"], "unpaid")
        self.assertTrue(st1_body["reconciliation_pending"])
        self.assertEqual(st1_body["latest_attempt"]["attempt_status"], "reconciling")
        self.assertEqual(st1_body["latest_attempt"]["gateway_payment_id"], "pay_VerTimeout01")
        self.assertEqual(st1_body["latest_attempt"]["failure_code"], "verification_lookup_timeout")

        dup_order_try = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(dup_order_try.status_code, 503)
        self.assertEqual(state["post_orders"], 1)
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 0)

        # Once gateway captures, status?reconcile=true settles idempotently
        state["phase"] = "captured"
        st2 = self.client.get(
            f"/api/public/bookings/{booking['booking_reference']}/payments/status?reconcile=true",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(st2.status_code, 200)
        st2_body = st2.get_json()
        self.assertEqual(st2_body["payment_status"], "paid")
        self.assertFalse(st2_body["reconciliation_pending"])
        self.assertEqual(st2_body["latest_attempt"]["attempt_status"], "succeeded")
        self.assertIsNone(st2_body["latest_attempt"]["failure_code"])
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)
        self.assertEqual(state["post_orders"], 1)

    def test_authorized_uncaptured_payment_stays_reconciling_until_delayed_webhook(self):
        state = {"captured": False, "post_orders": 0}

        def auth_then_webhook_router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                state["post_orders"] += 1
                body = json.loads(req.data.decode("utf-8"))
                return FakeHTTPResponse(
                    {
                        "id": "order_AuthRec02",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "created",
                    }
                )
            if method == "GET" and url.endswith("/payments/pay_AuthRec02"):
                return FakeHTTPResponse(
                    {
                        "id": "pay_AuthRec02",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured" if state["captured"] else "authorized",
                        "captured": state["captured"],
                        "order_id": "order_AuthRec02",
                        "method": "card",
                        "created_at": 1790001400,
                    }
                )
            if method == "GET" and url.endswith("/orders/order_AuthRec02"):
                return FakeHTTPResponse(
                    {
                        "id": "order_AuthRec02",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "paid" if state["captured"] else "attempted",
                    }
                )
            if method == "GET" and url.endswith("/orders/order_AuthRec02/payments"):
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "pay_AuthRec02",
                                "entity": "payment",
                                "amount": 120050,
                                "currency": "INR",
                                "status": "captured" if state["captured"] else "authorized",
                                "captured": state["captured"],
                                "order_id": "order_AuthRec02",
                                "method": "card",
                                "created_at": 1790001400,
                            }
                        ],
                    }
                )
            raise AssertionError(f"Unexpected call: {method} {url}")

        self._setup_mock_adapter(auth_then_webhook_router)
        booking, tok = self._create_online_booking(
            email="auth.hold@example.com",
            phone="+91-9876500061",
            booking_date="2027-03-06",
        )
        ord_res = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(ord_res.status_code, 201)
        attempt_ref = ord_res.get_json()["attempt"]["attempt_reference"]

        ver_res = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/verify",
            headers={"X-Guest-Token": tok},
            json={
                "attempt_reference": attempt_ref,
                "razorpay_order_id": "order_AuthRec02",
                "razorpay_payment_id": "pay_AuthRec02",
                "razorpay_signature": _razorpay_checkout_sig(self.KEY_SECRET, "order_AuthRec02", "pay_AuthRec02"),
            },
        )
        self.assertEqual(ver_res.status_code, 409)
        self.assertEqual(ver_res.get_json()["error"], "payment_not_captured")

        st1 = self.client.get(
            f"/api/public/bookings/{booking['booking_reference']}/payments/status?reconcile=true",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(st1.status_code, 200)
        st1_body = st1.get_json()
        self.assertEqual(st1_body["payment_status"], "unpaid")
        self.assertTrue(st1_body["reconciliation_pending"])
        self.assertEqual(st1_body["latest_attempt"]["attempt_status"], "reconciling")
        self.assertEqual(st1_body["latest_attempt"]["failure_code"], "payment_not_captured")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 0)

        # Trying to initiate a new order while payment is awaiting capture must not create a second order
        order_retry = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(order_retry.status_code, 409)
        self.assertEqual(state["post_orders"], 1)

        # Delayed captured webhook arrives -> booking becomes paid
        state["captured"] = True
        cap_payload = json.dumps(
            {
                "event": "payment.captured",
                "payload": {
                    "payment": {
                        "entity": {
                            "id": "pay_AuthRec02",
                            "order_id": "order_AuthRec02",
                            "amount": 120050,
                            "currency": "INR",
                            "status": "captured",
                            "captured": True,
                            "method": "card",
                            "notes": {"attempt_reference": attempt_ref},
                        }
                    }
                },
            }
        ).encode("utf-8")
        wh_ok = self.client.post(
            "/api/webhooks/payments/razorpay",
            data=cap_payload,
            content_type="application/json",
            headers={
                "X-Razorpay-Signature": _razorpay_webhook_sig(self.WEBHOOK_SECRET, cap_payload),
                "X-Razorpay-Event-Id": "evt_auth_cap_02",
            },
        )
        self.assertEqual(wh_ok.status_code, 200)

        # Out-of-order delayed failed webhook must NEVER regress captured state
        fail_payload = json.dumps(
            {
                "event": "payment.failed",
                "payload": {
                    "payment": {
                        "entity": {
                            "id": "pay_AuthRec02_fail_dup",
                            "order_id": "order_AuthRec02",
                            "amount": 120050,
                            "currency": "INR",
                            "status": "failed",
                            "captured": False,
                            "method": "card",
                            "error_code": "BAD_REQUEST_ERROR",
                            "error_description": "Late failed notification",
                        }
                    }
                },
            }
        ).encode("utf-8")
        wh_fail = self.client.post(
            "/api/webhooks/payments/razorpay",
            data=fail_payload,
            content_type="application/json",
            headers={
                "X-Razorpay-Signature": _razorpay_webhook_sig(self.WEBHOOK_SECRET, fail_payload),
                "X-Razorpay-Event-Id": "evt_auth_fail_late_02",
            },
        )
        self.assertEqual(wh_fail.status_code, 200)
        self.assertEqual(wh_fail.get_json()["status"], "ignored_out_of_order")

        st2 = self.client.get(
            f"/api/public/bookings/{booking['booking_reference']}/payments/status?reconcile=true",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(st2.status_code, 200)
        st2_body = st2.get_json()
        self.assertEqual(st2_body["payment_status"], "paid")
        self.assertFalse(st2_body["reconciliation_pending"])
        self.assertEqual(st2_body["latest_attempt"]["attempt_status"], "succeeded")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)

    def test_pending_attempt_reconciles_concurrently_with_webhook_no_duplicate_payment(self):
        import time

        state = {"post_orders": 0}

        def captured_order_router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                state["post_orders"] += 1
                body = json.loads(req.data.decode("utf-8"))
                return FakeHTTPResponse(
                    {
                        "id": "order_ConcPend03",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "created",
                    }
                )
            if method == "GET" and url.endswith("/orders/order_ConcPend03"):
                return FakeHTTPResponse(
                    {
                        "id": "order_ConcPend03",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "paid",
                    }
                )
            if method == "GET" and url.endswith("/orders/order_ConcPend03/payments"):
                time.sleep(0.03)
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": "pay_ConcPend03",
                                "entity": "payment",
                                "amount": 120050,
                                "currency": "INR",
                                "status": "captured",
                                "captured": True,
                                "order_id": "order_ConcPend03",
                                "method": "netbanking",
                                "created_at": 1790001500,
                            }
                        ],
                    }
                )
            raise AssertionError(f"Unexpected call: {method} {url}")

        self._setup_mock_adapter(captured_order_router)
        booking, tok = self._create_online_booking(
            email="conc.pend@example.com",
            phone="+91-9876500062",
            booking_date="2027-03-07",
        )
        ord_res = self.client.post(
            f"/api/public/bookings/{booking['booking_reference']}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(ord_res.status_code, 201)
        attempt_ref = ord_res.get_json()["attempt"]["attempt_reference"]

        wh_payload = json.dumps(
            {
                "event": "payment.captured",
                "payload": {
                    "payment": {
                        "entity": {
                            "id": "pay_ConcPend03",
                            "order_id": "order_ConcPend03",
                            "amount": 120050,
                            "currency": "INR",
                            "status": "captured",
                            "captured": True,
                            "method": "netbanking",
                            "notes": {"attempt_reference": attempt_ref},
                        }
                    }
                },
            }
        ).encode("utf-8")
        wh_sig = _razorpay_webhook_sig(self.WEBHOOK_SECRET, wh_payload)

        results = []

        def run_status_reconcile():
            with self.app.test_client() as c:
                r = c.get(
                    f"/api/public/bookings/{booking['booking_reference']}/payments/status?reconcile=true",
                    headers={"X-Guest-Token": tok},
                )
                results.append(("status", r.status_code, r.get_json()))

        def run_webhook():
            with self.app.test_client() as c:
                r = c.post(
                    "/api/webhooks/payments/razorpay",
                    data=wh_payload,
                    content_type="application/json",
                    headers={
                        "X-Razorpay-Signature": wh_sig,
                        "X-Razorpay-Event-Id": "evt_conc_pend_03",
                    },
                )
                results.append(("webhook", r.status_code, r.get_json()))

        t1 = threading.Thread(target=run_status_reconcile)
        t2 = threading.Thread(target=run_status_reconcile)
        t3 = threading.Thread(target=run_webhook)
        t1.start()
        t2.start()
        t3.start()
        t1.join(timeout=10)
        t2.join(timeout=10)
        t3.join(timeout=10)

        self.assertEqual(len(results), 3)
        for kind, code, _ in results:
            self.assertEqual(code, 200, f"{kind} returned unexpected code")
        self.assertEqual(state["post_orders"], 1)
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)
        att = PaymentAttempt.query.filter_by(booking_id=booking["id"]).one()
        self.assertEqual(att.attempt_status, "succeeded")
        self.assertEqual(att.gateway_payment_id, "pay_ConcPend03")

    def test_approved_unlimited_retries_and_concurrent_retry_and_grace_independence(self):
        # 1. Unlimited retries (ONLINE_PAYMENT_MAX_RETRY_COUNT=None) permitted across 3+ failures before check_in_at + 30m
        import threading

        state = {"post_orders": 0}
        lock = threading.Lock()

        def unlimited_retry_router(req, timeout=10):
            method = req.get_method()
            url = req.full_url
            if method == "POST" and url.endswith("/orders"):
                with lock:
                    state["post_orders"] += 1
                    idx = state["post_orders"]
                body = json.loads(req.data.decode("utf-8"))
                return FakeHTTPResponse(
                    {
                        "id": f"order_UnlRetry_{idx}",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "receipt": body["receipt"],
                        "status": "created",
                        "notes": body["notes"],
                    }
                )
            if method == "GET" and "/payments/pay_UnlFail_" in url:
                pid = url.rsplit("/", 1)[-1]
                oid = f"order_UnlRetry_{pid.rsplit('_', 1)[-1]}"
                return FakeHTTPResponse(
                    {
                        "id": pid,
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "failed",
                        "captured": False,
                        "order_id": oid,
                        "method": "upi",
                        "error_code": "BAD_REQUEST_ERROR",
                        "error_description": "Bank decline",
                    }
                )
            if method == "GET" and url.endswith("/orders/order_UnlRetry_4"):
                return FakeHTTPResponse(
                    {
                        "id": "order_UnlRetry_4",
                        "entity": "order",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "created",
                    }
                )
            if method == "GET" and url.endswith("/orders/order_UnlRetry_4/payments"):
                return FakeHTTPResponse({"entity": "collection", "count": 0, "items": []})
            raise AssertionError(f"Unexpected HTTP call: {method} {url}")

        self._setup_mock_adapter(unlimited_retry_router)
        booking, tok = self._create_online_booking(
            email="unl.retry@example.com",
            phone="+91-9876500071",
            booking_date="2027-03-10",
        )
        ref = booking["booking_reference"]

        for attempt_num in (1, 2, 3):
            ord_res = self.client.post(
                f"/api/public/bookings/{ref}/payments/order",
                headers={"X-Guest-Token": tok},
            )
            self.assertEqual(ord_res.status_code, 201)
            oid = ord_res.get_json()["checkout"]["order_id"]
            self.assertEqual(oid, f"order_UnlRetry_{attempt_num}")
            pid = f"pay_UnlFail_{attempt_num}"
            ver_res = self.client.post(
                f"/api/public/bookings/{ref}/payments/verify",
                headers={"X-Guest-Token": tok},
                json={
                    "razorpay_order_id": oid,
                    "razorpay_payment_id": pid,
                    "razorpay_signature": _razorpay_checkout_sig(self.KEY_SECRET, oid, pid),
                },
            )
            self.assertEqual(ver_res.status_code, 409)
            self.assertEqual(ver_res.get_json()["error"], "payment_failed")

        # Concurrent retry POSTs after 3 failures must create strictly ONE 4th Razorpay order
        conc_results = []

        def concurrent_retry_call():
            with self.app.test_client() as c:
                r = c.post(
                    f"/api/public/bookings/{ref}/payments/order",
                    headers={"X-Guest-Token": tok},
                )
                conc_results.append((r.status_code, r.get_json()))

        threads = [threading.Thread(target=concurrent_retry_call) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        self.assertEqual(state["post_orders"], 4)
        self.assertEqual(PaymentAttempt.query.filter_by(booking_id=booking["id"]).count(), 4)
        ok_codes = [code for code, _ in conc_results if code in (200, 201)]
        self.assertGreaterEqual(len(ok_codes), 1)
        for code, body in conc_results:
            self.assertIn(code, (200, 201, 409))
            if code in (200, 201):
                self.assertEqual(body["checkout"]["order_id"], "order_UnlRetry_4")

        # Retrying while 4th attempt is unresolved/pending returns existing order rather than creating a 5th
        pending_check = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(pending_check.status_code, 200)
        self.assertTrue(pending_check.get_json()["resumed"])
        self.assertEqual(state["post_orders"], 4)

        # Changing ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES=10 must NOT alter UNPAID_BOOKING_GRACE_MINUTES=30 auto-cancel
        self.app.config["ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES"] = 10
        self.app.config["UNPAID_BOOKING_GRACE_MINUTES"] = 30
        bk_row = db.session.get(Booking, booking["id"])
        # Set check_in_at = now - 20m -> retry expired (10m < 20m), but auto-cancel grace (30m) NOT reached!
        bk_row.check_in_at = datetime.now(timezone.utc) - timedelta(minutes=20)
        bk_row.check_out_at = bk_row.check_in_at + timedelta(hours=2)
        db.session.commit()
        cancel_res = cancel_expired_unpaid_bookings(reference_time=datetime.now(timezone.utc))
        self.assertEqual(cancel_res["cancelled_count"], 0)
        bk_row_after = db.session.get(Booking, booking["id"])
        self.assertEqual(bk_row_after.status, "confirmed")

    # ------------------------------------------------------------------
    # 7. Unmatched Webhook Crash & Retry Recovery (Phase 1.1)
    # ------------------------------------------------------------------
    def test_unmatched_webhook_retry_increments_backoff_and_rejects_bad_signature(self):
        unmatched_payload = {
            "event": "payment.captured",
            "created_at": 1790001600,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_UnmBackoff01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_UnmBackoff01",
                        "method": "upi",
                        "created_at": 1790001600,
                    }
                }
            },
        }
        r1 = self._post_webhook(unmatched_payload, event_id="evt_unm_backoff_01")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.get_json()["status"], "queued_unmatched")
        row = PaymentWebhookEvent.query.filter_by(provider_event_id="evt_unm_backoff_01").one()
        self.assertEqual(row.processing_status, "unmatched_retry_pending")
        self.assertEqual(row.retry_count, 0)
        first_next_retry = row.next_retry_at

        # Invalid signature on retry MUST stay rejected (401) without mutating retry_count
        bad_sig = self._post_webhook(
            unmatched_payload,
            event_id="evt_unm_backoff_01",
            sig="tampered_signature",
        )
        self.assertEqual(bad_sig.status_code, 401)
        db.session.expire_all()
        self.assertEqual(
            PaymentWebhookEvent.query.filter_by(provider_event_id="evt_unm_backoff_01").one().retry_count,
            0,
        )

        # Valid retry while still unmatched increments retry_count & updates backoff cleanly
        r2 = self._post_webhook(unmatched_payload, event_id="evt_unm_backoff_01")
        self.assertEqual(r2.status_code, 200)
        body2 = r2.get_json()
        self.assertEqual(body2["status"], "queued_unmatched")
        self.assertEqual(body2["retry_count"], 1)

        r3 = self._post_webhook(unmatched_payload, event_id="evt_unm_backoff_01")
        self.assertEqual(r3.status_code, 200)
        body3 = r3.get_json()
        self.assertEqual(body3["status"], "queued_unmatched")
        self.assertEqual(body3["retry_count"], 2)

        db.session.expire_all()
        rows = PaymentWebhookEvent.query.filter_by(provider_event_id="evt_unm_backoff_01").all()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0].retry_count, 2)
        self.assertEqual(rows[0].processing_status, "unmatched_retry_pending")
        self.assertGreaterEqual(rows[0].next_retry_at, first_next_retry)

    def test_unmatched_webhook_retry_recovers_after_crash_gap_and_dedups_subsequent(self):
        booking, _ = self._create_online_booking(
            email="crash.gap@example.com",
            phone="+91-9876500081",
            booking_date="2027-03-11",
        )
        payload = {
            "event": "payment.captured",
            "created_at": 1790001700,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_CrashGap01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_CrashGap01",
                        "method": "card",
                        "created_at": 1790001700,
                    }
                }
            },
        }
        # 1. Early webhook arrives before PaymentAttempt exists -> unmatched_retry_pending
        r1 = self._post_webhook(payload, event_id="evt_crash_gap_01")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.get_json()["status"], "queued_unmatched")

        # 2. Simulate attempt becoming associated later WITHOUT Transaction B's drain function running
        attempt = PaymentAttempt(
            booking_id=booking["id"],
            attempt_reference="HGR-ATT-CRASHGAP01",
            provider="razorpay",
            gateway_order_id="order_CrashGap01",
            idempotency_key="HGR-ATT-CRASHGAP01",
            amount_paise=120050,
            currency="INR",
            attempt_status="pending",
            reconciliation_status="not_needed",
            active_slot_booking_id=booking["id"],
        )
        db.session.add(attempt)
        db.session.commit()

        # 3. Razorpay retries the EXACT SAME event_id -> must reconsider & settle the payment!
        r2 = self._post_webhook(payload, event_id="evt_crash_gap_01")
        self.assertEqual(r2.status_code, 200)
        body2 = r2.get_json()
        self.assertEqual(body2["status"], "captured_settled")
        self.assertEqual(body2["attempt_status"], "succeeded")

        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)
        p_row = Payment.query.filter_by(booking_id=booking["id"]).one()
        self.assertEqual(p_row.status, "completed")
        self.assertEqual(p_row.transaction_reference, "pay_CrashGap01")
        evt_row = PaymentWebhookEvent.query.filter_by(provider_event_id="evt_crash_gap_01").one()
        self.assertEqual(evt_row.processing_status, "processed")

        # 4. Subsequent replay of same event_id is ignored safely without creating duplicates
        r3 = self._post_webhook(payload, event_id="evt_crash_gap_01")
        self.assertEqual(r3.status_code, 200)
        self.assertEqual(r3.get_json()["status"], "duplicate_ignored")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)

    def test_unmatched_webhook_concurrent_retries_create_single_payment_no_integrity_error(self):
        import threading

        booking, _ = self._create_online_booking(
            email="conc.unm@example.com",
            phone="+91-9876500082",
            booking_date="2027-03-12",
        )
        payload = {
            "event": "payment.captured",
            "created_at": 1790001800,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_ConcUnm01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_ConcUnm01",
                        "method": "upi",
                        "created_at": 1790001800,
                    }
                }
            },
        }
        r1 = self._post_webhook(payload, event_id="evt_conc_unm_01")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.get_json()["status"], "queued_unmatched")

        attempt = PaymentAttempt(
            booking_id=booking["id"],
            attempt_reference="HGR-ATT-CONCUNM01",
            provider="razorpay",
            gateway_order_id="order_ConcUnm01",
            idempotency_key="HGR-ATT-CONCUNM01",
            amount_paise=120050,
            currency="INR",
            attempt_status="pending",
            reconciliation_status="not_needed",
            active_slot_booking_id=booking["id"],
        )
        db.session.add(attempt)
        db.session.commit()

        raw_bytes = json.dumps(payload).encode("utf-8")
        wh_sig = _razorpay_webhook_sig(self.WEBHOOK_SECRET, raw_bytes)
        barrier = threading.Barrier(3)
        outcomes = []

        def retry_worker():
            with self.app.test_client() as c:
                barrier.wait(timeout=5)
                res = c.post(
                    "/api/webhooks/payments/razorpay",
                    data=raw_bytes,
                    content_type="application/json",
                    headers={
                        "X-Razorpay-Signature": wh_sig,
                        "X-Razorpay-Event-Id": "evt_conc_unm_01",
                    },
                )
                outcomes.append((res.status_code, res.get_json()))

        threads = [threading.Thread(target=retry_worker) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        self.assertEqual(len(outcomes), 3)
        for status_code, body in outcomes:
            self.assertEqual(status_code, 200, body)
        statuses = [body["status"] for _, body in outcomes]
        for s in statuses:
            self.assertIn(s, ("captured_settled", "duplicate_ignored"))
        self.assertGreaterEqual(statuses.count("captured_settled"), 1)
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)
        self.assertEqual(
            PaymentWebhookEvent.query.filter_by(provider_event_id="evt_conc_unm_01")
            .one()
            .processing_status,
            "processed",
        )
        replay = self._post_webhook(payload, event_id="evt_conc_unm_01")
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.get_json()["status"], "duplicate_ignored")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)

    def test_unmatched_failed_webhook_retry_cannot_regress_settled_payment(self):
        booking, _ = self._create_online_booking(
            email="unm.fail@example.com",
            phone="+91-9876500083",
            booking_date="2027-03-13",
        )
        fail_payload = {
            "event": "payment.failed",
            "created_at": 1790001900,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_UnmFailFirst",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "failed",
                        "captured": False,
                        "order_id": "order_UnmFailOrder01",
                        "method": "card",
                        "error_code": "BAD_REQUEST_ERROR",
                        "error_description": "Delayed failure",
                    }
                }
            },
        }
        # Queue payment.failed while unmatched
        r1 = self._post_webhook(fail_payload, event_id="evt_unm_fail_01")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.get_json()["status"], "queued_unmatched")

        attempt = PaymentAttempt(
            booking_id=booking["id"],
            attempt_reference="HGR-ATT-UNMFAIL01",
            provider="razorpay",
            gateway_order_id="order_UnmFailOrder01",
            idempotency_key="HGR-ATT-UNMFAIL01",
            amount_paise=120050,
            currency="INR",
            attempt_status="pending",
            reconciliation_status="not_needed",
            active_slot_booking_id=booking["id"],
        )
        db.session.add(attempt)
        db.session.commit()

        # Meanwhile payment.captured arrives and settles the booking cleanly
        cap_payload = {
            "event": "payment.captured",
            "created_at": 1790001910,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_UnmCapWin01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_UnmFailOrder01",
                        "method": "card",
                        "created_at": 1790001910,
                    }
                }
            },
        }
        r_cap = self._post_webhook(cap_payload, event_id="evt_cap_win_01")
        self.assertEqual(r_cap.status_code, 200)
        self.assertEqual(r_cap.get_json()["status"], "captured_settled")

        # Retrying the earlier unmatched payment.failed event MUST NOT regress succeeded payment
        r_fail_retry = self._post_webhook(fail_payload, event_id="evt_unm_fail_01")
        self.assertEqual(r_fail_retry.status_code, 200)
        self.assertEqual(r_fail_retry.get_json()["status"], "ignored_out_of_order")
        self.assertEqual(Payment.query.filter_by(booking_id=booking["id"]).count(), 1)
        db.session.expire_all()
        self.assertEqual(
            PaymentAttempt.query.filter_by(booking_id=booking["id"]).one().attempt_status,
            "succeeded",
        )
        self.assertEqual(
            PaymentWebhookEvent.query.filter_by(provider_event_id="evt_unm_fail_01")
            .one()
            .processing_status,
            "processed",
        )

    def test_unmatched_late_capture_after_cancellation_triggers_late_payment_review_and_notification(self):
        booking, _ = self._create_online_booking(
            email="unm.late@example.com",
            phone="+91-9876500084",
            booking_date="2027-03-14",
        )
        late_payload = {
            "event": "payment.captured",
            "created_at": 1790002000,
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_UnmLate01",
                        "entity": "payment",
                        "amount": 120050,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": "order_UnmLate01",
                        "method": "netbanking",
                        "created_at": 1790002000,
                    }
                }
            },
        }
        r1 = self._post_webhook(late_payload, event_id="evt_unm_late_01")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.get_json()["status"], "queued_unmatched")

        attempt = PaymentAttempt(
            booking_id=booking["id"],
            attempt_reference="HGR-ATT-UNMLATE01",
            provider="razorpay",
            gateway_order_id="order_UnmLate01",
            idempotency_key="HGR-ATT-UNMLATE01",
            amount_paise=120050,
            currency="INR",
            attempt_status="pending",
            reconciliation_status="not_needed",
            active_slot_booking_id=booking["id"],
        )
        db.session.add(attempt)
        bk_row = db.session.get(Booking, booking["id"])
        bk_row.status = "cancelled"
        bk_row.cancelled_at = datetime.now(timezone.utc)
        bk_row.cancellation_reason = "Unpaid booking cancelled at check-in + 30 min cutoff."
        db.session.commit()

        # Retrying same event_id after booking cancellation MUST trigger late_payment_review + notification
        r2 = self._post_webhook(late_payload, event_id="evt_unm_late_01")
        self.assertEqual(r2.status_code, 200)
        body2 = r2.get_json()
        self.assertEqual(body2["status"], "late_payment_review")
        self.assertEqual(body2["booking_status"], "cancelled")
        self.assertEqual(body2["attempt_status"], "late_after_cancellation")

        db.session.expire_all()
        self.assertEqual(db.session.get(Booking, booking["id"]).status, "cancelled")
        p_row = Payment.query.filter_by(booking_id=booking["id"]).one()
        self.assertTrue(p_row.post_cancellation)
        self.assertTrue(p_row.requires_investigation)
        self.assertEqual(p_row.investigation_status, "late_payment_review")
        notif = DashboardNotification.query.filter_by(
            booking_id=booking["id"],
            notification_type="late_payment_after_cancellation",
        ).one()
        self.assertEqual(notif.branch_id, booking["branch_id"])
        self.assertEqual(notif.payment_id, p_row.id)

    def test_category_booking_end_to_end_order_verify_webhook_and_confirmation(self):
        """Category booking -> Razorpay order -> server verify -> duplicate webhook -> paid confirmation."""
        order_id = "order_cat_e2e_001"
        payment_id = "pay_cat_e2e_001"
        captured_amount_paise = 120050

        def router(req, timeout=10):
            url = req.full_url
            method = req.get_method()
            if method == "POST" and url.endswith("/orders"):
                body = json.loads(req.data.decode("utf-8"))
                return FakeHTTPResponse(
                    {
                        "id": order_id,
                        "entity": "order",
                        "amount": body["amount"],
                        "currency": body["currency"],
                        "receipt": body["receipt"],
                        "status": "created",
                        "notes": body["notes"],
                    }
                )
            if method == "GET" and url.endswith(f"/payments/{payment_id}"):
                return FakeHTTPResponse(
                    {
                        "id": payment_id,
                        "entity": "payment",
                        "amount": captured_amount_paise,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "order_id": order_id,
                        "method": "upi",
                        "created_at": 1790000100,
                    }
                )
            if method == "GET" and url.endswith(f"/orders/{order_id}/payments"):
                return FakeHTTPResponse(
                    {
                        "entity": "collection",
                        "count": 1,
                        "items": [
                            {
                                "id": payment_id,
                                "entity": "payment",
                                "amount": captured_amount_paise,
                                "currency": "INR",
                                "status": "captured",
                                "captured": True,
                                "order_id": order_id,
                                "method": "upi",
                                "created_at": 1790000100,
                            }
                        ],
                    }
                )
            raise AssertionError(f"Unexpected HTTP call: {method} {url}")

        self._setup_mock_adapter(router)

        ci = datetime.now(timezone.utc) + timedelta(hours=3)
        co = ci + timedelta(hours=2)
        booking_resp = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branch_vns.id,
                "category_id": self.cat_vns.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 2,
                "full_name": "Category Checkout Guest",
                "email": "cat.checkout@example.com",
                "phone": "+919876500112",
            },
        )
        self.assertEqual(booking_resp.status_code, 201)
        booking_data = booking_resp.get_json()
        ref = booking_data["booking"]["booking_reference"]
        tok = booking_data["guest_token"]
        self.assertEqual(booking_data["booking"]["payment_status"], "unpaid")

        # 1) Create backend Razorpay order
        order_resp = self.client.post(
            f"/api/public/bookings/{ref}/payments/order",
            headers={"X-Guest-Token": tok},
            json={},
        )
        self.assertEqual(order_resp.status_code, 201)
        order_body = order_resp.get_json()
        checkout_cfg = order_body["checkout"]
        self.assertEqual(checkout_cfg["order_id"], order_id)
        attempt_ref = order_body["attempt"]["attempt_reference"]
        self.assertEqual(checkout_cfg["currency"], "INR")
        self.assertEqual(checkout_cfg["amount_paise"], order_body["attempt"]["amount_paise"])
        self.assertEqual(checkout_cfg["amount_paise"], captured_amount_paise)

        # 2) Verify captured payment server-side
        sig = _razorpay_checkout_sig(self.KEY_SECRET, order_id, payment_id)
        verify_resp = self.client.post(
            f"/api/public/bookings/{ref}/payments/verify",
            headers={"X-Guest-Token": tok},
            json={
                "razorpay_order_id": order_id,
                "razorpay_payment_id": payment_id,
                "razorpay_signature": sig,
                "attempt_reference": attempt_ref,
            },
        )
        self.assertEqual(verify_resp.status_code, 200)
        verify_body = verify_resp.get_json()
        self.assertEqual(verify_body["payment_status"], "paid")
        self.assertEqual(verify_body["attempt"]["attempt_status"], "succeeded")
        self.assertEqual(verify_body["attempt"]["gateway_method"], "upi")

        # 3) Duplicate payment.captured webhook is idempotent (single Payment ledger row)
        dup_webhook_payload = {
            "event": "payment.captured",
            "payload": {
                "payment": {
                    "entity": {
                        "id": payment_id,
                        "order_id": order_id,
                        "amount": checkout_cfg["amount_paise"],
                        "currency": "INR",
                        "status": "captured",
                        "method": "upi",
                        "captured": True,
                        "notes": {
                            "booking_reference": ref,
                            "attempt_reference": attempt_ref,
                        },
                    }
                }
            },
        }
        wh_resp = self._post_webhook(dup_webhook_payload, event_id="evt_cat_e2e_dup_001")
        self.assertEqual(wh_resp.status_code, 200)
        self.assertEqual(Payment.query.filter_by(booking_id=booking_data["booking"]["id"]).count(), 1)

        # 4) Booking detail & payment status endpoints reflect confirmed & paid
        conf_resp = self.client.get(
            f"/api/public/bookings/{ref}",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(conf_resp.status_code, 200)
        conf_booking = conf_resp.get_json()["booking"]
        self.assertEqual(conf_booking["status"], "confirmed")
        self.assertEqual(conf_booking["payment_status"], "paid")
        self.assertEqual(conf_booking["outstanding_balance"], 0.0)

        status_resp = self.client.get(
            f"/api/public/bookings/{ref}/payments/status?reconcile=true",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(status_resp.status_code, 200)
        self.assertEqual(status_resp.get_json()["payment_status"], "paid")

    def test_online_payments_paused_by_default_even_with_credentials(self):
        orig_env = os.environ.pop("ONLINE_PAYMENTS_ENABLED", None)
        tmpdir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        try:
            db_path = Path(tmpdir.name) / "paused_default_test.db"
            paused_app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                    "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                    "PUBLIC_PAYMENT_RATE_LIMIT_ENABLED": False,
                    "RAZORPAY_ENVIRONMENT": "test",
                    "RAZORPAY_LIVE_MODE_APPROVED": False,
                    "RAZORPAY_KEY_ID": self.KEY_ID,
                    "RAZORPAY_KEY_SECRET": self.KEY_SECRET,
                    "RAZORPAY_WEBHOOK_SECRET": self.WEBHOOK_SECRET,
                }
            )
            self.assertIs(paused_app.config.get("ONLINE_PAYMENTS_ENABLED"), False)
            client = paused_app.test_client()
            with paused_app.app_context():
                db.create_all()
                b = Branch(
                    name="Paused Flag Branch",
                    code="HGR-PAU-01",
                    address="Road 1",
                    city="Hyderabad",
                    state="Telangana",
                    country="India",
                    phone="+91-40-41000001",
                    is_active=True,
                )
                db.session.add(b)
                db.session.flush()
                cat = RoomCategory(
                    branch_id=b.id,
                    name="Non-AC Standard",
                    base_hourly_rate=Decimal("250.00"),
                    base_full_day_rate=Decimal("1500.00"),
                    max_occupancy=4,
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
                    is_ac=False,
                    status="available",
                    is_active=True,
                )
                db.session.add(room)
                db.session.commit()
                b_id = b.id
                cat_id = cat.id

            ci = datetime.now(timezone.utc) + timedelta(days=2)
            co = ci + timedelta(hours=2)
            booking_resp = client.post(
                "/api/public/bookings",
                json={
                    "branch_id": b_id,
                    "category_id": cat_id,
                    "is_ac": False,
                    "booking_type": "hourly",
                    "check_in_at": ci.isoformat(),
                    "check_out_at": co.isoformat(),
                    "guest_count": 2,
                    "full_name": "Paused Flag Guest",
                    "email": "paused.flag@example.com",
                    "phone": "+919876500999",
                },
            )
            self.assertEqual(booking_resp.status_code, 201)
            ref = booking_resp.get_json()["booking"]["booking_reference"]
            tok = booking_resp.get_json()["guest_token"]

            st_resp = client.get(
                f"/api/public/bookings/{ref}/payments/status",
                headers={"X-Guest-Token": tok},
            )
            self.assertEqual(st_resp.status_code, 200)
            st_json = st_resp.get_json()
            self.assertIs(st_json["gateway_configured"], False)
            self.assertIs(st_json["payments_enabled"], False)
            self.assertEqual(st_json["payment_status"], "unpaid")

            ord_resp = client.post(
                f"/api/public/bookings/{ref}/payments/order",
                headers={"X-Guest-Token": tok},
                json={},
            )
            self.assertEqual(ord_resp.status_code, 503)
            self.assertEqual(ord_resp.get_json()["error"], "online_payments_paused")

            ver_resp = client.post(
                f"/api/public/bookings/{ref}/payments/verify",
                headers={"X-Guest-Token": tok},
                json={
                    "razorpay_order_id": "order_fake_1",
                    "razorpay_payment_id": "pay_fake_1",
                    "razorpay_signature": "sig_fake_1",
                },
            )
            self.assertEqual(ver_resp.status_code, 503)
            self.assertEqual(ver_resp.get_json()["error"], "online_payments_paused")

            wh_resp = client.post(
                "/api/webhooks/payments/razorpay",
                data=b'{"event":"payment.captured"}',
                content_type="application/json",
                headers={
                    "X-Razorpay-Signature": "sig_fake",
                    "X-Razorpay-Event-Id": "evt_paused_01",
                },
            )
            self.assertEqual(wh_resp.status_code, 503)
            self.assertEqual(wh_resp.get_json()["error"], "online_payments_paused")

            with paused_app.app_context():
                self.assertEqual(Payment.query.count(), 0)
                self.assertEqual(PaymentAttempt.query.count(), 0)

            conf_resp = client.get(
                f"/api/public/bookings/{ref}",
                headers={"X-Guest-Token": tok},
            )
            self.assertEqual(conf_resp.status_code, 200)
            self.assertEqual(conf_resp.get_json()["booking"]["payment_status"], "unpaid")
        finally:
            if orig_env is not None:
                os.environ["ONLINE_PAYMENTS_ENABLED"] = orig_env
            tmpdir.cleanup()

    def test_razorpay_provider_loading_and_validation(self):
        from app.services.payment_gateway import is_razorpay_gateway_configured

        self.assertEqual(self.app.config.get("RAZORPAY_PROVIDER"), "razorpay")
        self.assertTrue(is_razorpay_gateway_configured(self.app.config))

        bad_cfg = dict(self.app.config)
        bad_cfg["RAZORPAY_PROVIDER"] = "unsupported_gateway"
        self.assertFalse(is_razorpay_gateway_configured(bad_cfg))

        orig_provider = self.app.config.get("RAZORPAY_PROVIDER")
        self.app.config["RAZORPAY_PROVIDER"] = "unsupported_gateway"
        try:
            ci = datetime.now(timezone.utc) + timedelta(days=2)
            co = ci + timedelta(hours=2)
            booking_resp = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": self.branch_vns.id,
                    "category_id": self.cat_vns.id,
                    "is_ac": True,
                    "booking_type": "hourly",
                    "check_in_at": ci.isoformat(),
                    "check_out_at": co.isoformat(),
                    "guest_count": 2,
                    "full_name": "Provider Guard Guest",
                    "email": "provider.guard@example.com",
                    "phone": "+919876500123",
                },
            )
            self.assertEqual(booking_resp.status_code, 201)
            ref = booking_resp.get_json()["booking"]["booking_reference"]
            tok = booking_resp.get_json()["guest_token"]

            ord_resp = self.client.post(
                f"/api/public/bookings/{ref}/payments/order",
                headers={"X-Guest-Token": tok},
                json={},
            )
            self.assertEqual(ord_resp.status_code, 503)
            self.assertEqual(ord_resp.get_json()["error"], "gateway_configuration_error")
        finally:
            self.app.config["RAZORPAY_PROVIDER"] = orig_provider


if __name__ == "__main__":
    unittest.main()
