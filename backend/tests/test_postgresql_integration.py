import hashlib
import hmac
import io
import json
import os
import sys
import threading
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from flask_migrate import downgrade, upgrade
from sqlalchemy import inspect as sa_inspect, text
from sqlalchemy.exc import IntegrityError

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import (
    Booking,
    Branch,
    BranchPricingRule,
    CustomerFeedback,
    DashboardNotification,
    Expense,
    Payment,
    PaymentAttempt,
    PaymentWebhookEvent,
    Room,
    RoomCategory,
    User,
)
from app.services.booking_service import (
    PROPERTY_TIMEZONE,
    _is_user_uniqueness_integrity_error,
    cancel_expired_unpaid_bookings,
)
from app.services.production_pricing_seed import seed_approved_production_pricing_core

_PG_TEST_URL = (os.getenv("PG_TEST_DATABASE_URL") or "").strip()
_MIGRATIONS_DIR = str(BACKEND_DIR / "migrations")


class _FakeHTTPResponse:
    def __init__(self, payload: dict, status: int = 200) -> None:
        self._body = json.dumps(payload).encode("utf-8")
        self.status = status

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


def _razorpay_checkout_sig(secret: str, order_id: str, payment_id: str) -> str:
    return hmac.new(
        secret.encode("utf-8"),
        f"{order_id}|{payment_id}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def _razorpay_webhook_sig(secret: str, raw_body: bytes) -> str:
    return hmac.new(
        secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()


def _future_ist_weekday_utc(target_weekday: int, hour_ist: int = 14) -> datetime:
    """Return a future UTC datetime whose Asia/Kolkata weekday matches target_weekday (0=Mon..6=Sun)."""
    now_ist = datetime.now(PROPERTY_TIMEZONE).replace(
        hour=hour_ist, minute=0, second=0, microsecond=0
    )
    delta_days = (target_weekday - now_ist.weekday()) % 7
    if delta_days == 0:
        delta_days = 7
    return (now_ist + timedelta(days=delta_days)).astimezone(timezone.utc)


def _pg_app_config(*, rate_limits: bool = False) -> dict:
    return {
        "TESTING": True,
        "SQLALCHEMY_DATABASE_URI": _PG_TEST_URL,
        "SECRET_KEY": "pg-integration-test-secret-key-at-least-32-bytes",
        "JWT_SECRET_KEY": "pg-integration-jwt-secret-key-at-least-32-bytes",
        "ONLINE_PAYMENTS_ENABLED": True,
        "RAZORPAY_ENVIRONMENT": "test",
        "RAZORPAY_LIVE_MODE_APPROVED": False,
        "RAZORPAY_KEY_ID": "rzp_test_HotelHGrandPG",
        "RAZORPAY_KEY_SECRET": "rzp_test_pg_secret_123456",
        "RAZORPAY_WEBHOOK_SECRET": "rzp_pg_webhook_secret_7890",
        "RAZORPAY_USE_UNIQUE_RECEIPT": True,
        "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": rate_limits,
        "PUBLIC_PAYMENT_RATE_LIMIT_ENABLED": rate_limits,
        "PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED": rate_limits,
        "PUBLIC_GUEST_READ_RATE_LIMIT_ENABLED": rate_limits,
        "PUBLIC_GUEST_CANCEL_RATE_LIMIT_ENABLED": rate_limits,
        "PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_ENABLED": rate_limits,
        "OPERATIONS_RATE_LIMIT_ENABLED": rate_limits,
        "AUTH_RATE_LIMIT_ENABLED": rate_limits,
        "OWNER_SETTINGS_RATE_LIMIT_ENABLED": rate_limits,
    }


@unittest.skipUnless(
    bool(_PG_TEST_URL),
    "PG_TEST_DATABASE_URL is not set; skipping real PostgreSQL integration tests.",
)
class PostgreSQLIntegrationTestCase(unittest.TestCase):
    """End-to-end integration tests executed against a real disposable PostgreSQL 16 instance."""

    @classmethod
    def setUpClass(cls):
        cls.app = create_app(_pg_app_config())
        with cls.app.app_context():
            cls._reset_schema_and_replay_migrations()

    @classmethod
    def tearDownClass(cls):
        with cls.app.app_context():
            db.session.remove()
            db.engine.dispose()

    @classmethod
    def _reset_schema_and_replay_migrations(cls):
        db.session.remove()
        db.session.execute(text("DROP SCHEMA public CASCADE"))
        db.session.execute(text("CREATE SCHEMA public"))
        db.session.commit()
        upgrade(directory=_MIGRATIONS_DIR, revision="head")

    def setUp(self):
        with self.app.app_context():
            db.session.remove()
            db.session.execute(
                text(
                    "TRUNCATE TABLE "
                    "customer_feedbacks, dashboard_notifications, payment_webhook_events, "
                    "payment_attempts, payments, booking_idempotency_records, bookings, "
                    "expenses, pricing_audit_logs, branch_pricing_rules, rooms, "
                    "room_categories, token_blocklist, users, branches "
                    "RESTART IDENTITY CASCADE"
                )
            )
            db.session.commit()

    def tearDown(self):
        with self.app.app_context():
            db.session.remove()

    def _login(self, client, email: str, password: str, expected_role: str | None = None) -> str:
        payload = {"email": email, "password": password}
        if expected_role is not None:
            payload["expected_role"] = expected_role
        resp = client.post("/api/auth/login", json=payload)
        self.assertEqual(resp.status_code, 200, resp.get_data(as_text=True))
        return resp.get_json()["access_token"]

    def _seed_standard_setup(self):
        owner = User(
            full_name="Owner User",
            email="owner@hotelhgrand.in",
            phone="+919900000001",
            phone_e164="+919900000001",
            role="owner",
            is_active=True,
        )
        owner.set_password("StrongOwnerPass!2026")
        b1 = Branch(
            name="Hastinapuram",
            code="HGR-HYD-01",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001001",
            is_active=True,
        )
        b2 = Branch(
            name="Panjagutta",
            code="HGR-HYD-02",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001002",
            is_active=True,
        )
        db.session.add_all([owner, b1, b2])
        db.session.flush()

        mgr1 = User(
            full_name="Manager One",
            email="mgr1@hotelhgrand.in",
            phone="+919900000002",
            phone_e164="+919900000002",
            role="branch_manager",
            branch_id=b1.id,
            branch=b1,
            is_active=True,
        )
        mgr1.set_password("StrongMgrPass!2026")

        c1 = RoomCategory(branch_id=b1.id, branch=b1, name="Standard", max_occupancy=4, is_active=True)
        c2 = RoomCategory(branch_id=b2.id, branch=b2, name="Standard", max_occupancy=4, is_active=True)
        db.session.add_all([mgr1, c1, c2])
        db.session.flush()

        r1_non_ac = Room(branch=b1, category=c1, room_number="101", is_ac=False, is_active=True)
        r1_ac = Room(branch=b1, category=c1, room_number="201", is_ac=True, is_active=True)
        r2_non_ac = Room(branch=b2, category=c2, room_number="101", is_ac=False, is_active=True)
        db.session.add_all([r1_non_ac, r1_ac, r2_non_ac])
        db.session.commit()

        seed_approved_production_pricing_core(db.session.connection())
        db.session.commit()
        return {
            "owner": owner,
            "mgr1": mgr1,
            "b1": b1,
            "b2": b2,
            "c1": c1,
            "c2": c2,
            "r1_non_ac": r1_non_ac,
            "r1_ac": r1_ac,
            "r2_non_ac": r2_non_ac,
        }

    def test_01_full_alembic_replay_schema_and_functional_index_roundtrip(self):
        with self.app.app_context():
            self._reset_schema_and_replay_migrations()

            rev = db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            self.assertEqual(rev, "d8b4f1a92e30")

            insp = sa_inspect(db.engine)
            self.assertEqual(insp.dialect.name, "postgresql")
            tables = set(insp.get_table_names())
            expected_tables = {
                "alembic_version",
                "booking_idempotency_records",
                "bookings",
                "branch_pricing_rules",
                "branch_staff",
                "branches",
                "customer_feedbacks",
                "dashboard_notifications",
                "expenses",
                "payment_attempts",
                "payment_webhook_events",
                "payments",
                "pricing_audit_logs",
                "room_categories",
                "rooms",
                "staff_attendance",
                "staff_salary_payments",
                "token_blocklist",
                "users",
            }
            self.assertEqual(tables, expected_tables)

            pg_indexes = set(
                db.session.execute(
                    text("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")
                ).scalars().all()
            )
            for idx_name in (
                "uq_users_email_lower",
                "uq_branches_code_upper",
                "uq_room_categories_branch_name_lower",
                "uq_rooms_branch_room_number_lower",
            ):
                self.assertIn(idx_name, pg_indexes)

            # Verify downgrade removes functional indexes cleanly and re-upgrade restores them
            db.session.remove()
            downgrade(directory=_MIGRATIONS_DIR, revision="f8c2d9a14e70")
            self.assertEqual(
                db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                "f8c2d9a14e70",
            )
            after_down = set(
                db.session.execute(
                    text("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")
                ).scalars().all()
            )
            self.assertNotIn("uq_users_email_lower", after_down)

            db.session.remove()
            upgrade(directory=_MIGRATIONS_DIR, revision="head")
            self.assertEqual(
                db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                "d8b4f1a92e30",
            )

    def test_02_case_insensitive_functional_unique_indexes_reject_variants(self):
        with self.app.app_context():
            data = self._seed_standard_setup()

            # 1. LOWER(users.email)
            with self.assertRaises(IntegrityError) as user_ctx:
                db.session.execute(
                    text(
                        "INSERT INTO users (full_name, email, role, is_active, token_version, created_at, updated_at) "
                        "VALUES ('Dup Owner', 'OWNER@HotelHGrand.in', 'customer', true, 1, NOW(), NOW())"
                    )
                )
                db.session.commit()
            db.session.rollback()
            self.assertTrue(_is_user_uniqueness_integrity_error(user_ctx.exception))

            # 2. UPPER(branches.code)
            with self.assertRaises(IntegrityError):
                db.session.execute(
                    text(
                        "INSERT INTO branches (name, code, city, country, phone, is_active, created_at, updated_at) "
                        "VALUES ('Other', 'hgr-hyd-01', 'Hyderabad', 'India', '+91-40-40009999', true, NOW(), NOW())"
                    )
                )
                db.session.commit()
            db.session.rollback()

            # 3. LOWER(room_categories.name) scoped by branch_id
            with self.assertRaises(IntegrityError):
                db.session.execute(
                    text(
                        "INSERT INTO room_categories (branch_id, name, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                        "VALUES (:bid, 'standard', 4, 1, true, NOW(), NOW())"
                    ),
                    {"bid": data["b1"].id},
                )
                db.session.commit()
            db.session.rollback()

            # 4. LOWER(rooms.room_number) scoped by branch_id:
            # Insert '101A' first, then '101a' must fail in same branch, while '101A' succeeds in branch 2
            db.session.execute(
                text(
                    "INSERT INTO rooms (branch_id, category_id, room_number, status, is_active, is_ac, created_at, updated_at) "
                    "VALUES (:bid, :cid, '101A', 'available', true, true, NOW(), NOW())"
                ),
                {"bid": data["b1"].id, "cid": data["c1"].id},
            )
            db.session.commit()
            with self.assertRaises(IntegrityError):
                db.session.execute(
                    text(
                        "INSERT INTO rooms (branch_id, category_id, room_number, status, is_active, is_ac, created_at, updated_at) "
                        "VALUES (:bid, :cid, '101a', 'available', true, true, NOW(), NOW())"
                    ),
                    {"bid": data["b1"].id, "cid": data["c1"].id},
                )
                db.session.commit()
            db.session.rollback()

            db.session.execute(
                text(
                    "INSERT INTO rooms (branch_id, category_id, room_number, status, is_active, is_ac, created_at, updated_at) "
                    "VALUES (:bid, :cid, '101A', 'available', true, true, NOW(), NOW())"
                ),
                {"bid": data["b2"].id, "cid": data["c2"].id},
            )
            db.session.commit()

    def test_03_inventory_ist_weekday_offers_auth_and_branch_isolation(self):
        client = self.app.test_client()
        with self.app.app_context():
            data = self._seed_standard_setup()
            b1_id = data["b1"].id
            b2_id = data["b2"].id
            c1_id = data["c1"].id

        # Monday 1-hour Non-AC Offer (Rs 99) + Thursday 2-hour Non-AC Offer (Rs 299) + extra person Rs 300
        mon_in = _future_ist_weekday_utc(0, 14)
        mon_out = mon_in + timedelta(hours=1)
        thu_in = _future_ist_weekday_utc(3, 14)
        thu_out = thu_in + timedelta(hours=2)

        avail_mon = client.get(
            f"/api/public/availability?branch_id={b1_id}&category_id={c1_id}&is_ac=false&booking_type=hourly"
            f"&check_in_at={mon_in.isoformat().replace('+', '%2B')}"
            f"&check_out_at={mon_out.isoformat().replace('+', '%2B')}&guest_count=3"
        )
        self.assertEqual(avail_mon.status_code, 200, avail_mon.get_data(as_text=True))
        mon_json = avail_mon.get_json()
        self.assertEqual(len(mon_json["available_rooms"]), 1)
        # Base 99 + 1 extra person (300) = 399
        self.assertEqual(mon_json["available_rooms"][0]["estimated_total"], 399.0)

        # Public category-first discovery must never expose physical room_number
        cats_resp = client.get(f"/api/public/categories?branch_id={b1_id}")
        self.assertEqual(cats_resp.status_code, 200)
        self.assertNotIn("room_number", json.dumps(cats_resp.get_json()))

        avail_thu = client.get(
            f"/api/public/availability?branch_id={b1_id}&category_id={c1_id}&is_ac=false&booking_type=hourly"
            f"&check_in_at={thu_in.isoformat().replace('+', '%2B')}"
            f"&check_out_at={thu_out.isoformat().replace('+', '%2B')}&guest_count=2"
        )
        self.assertEqual(avail_thu.status_code, 200)
        self.assertEqual(avail_thu.get_json()["available_rooms"][0]["estimated_total"], 299.0)

        # Staff auth, branch isolation, JWT logout revocation
        mgr_token = self._login(client, "mgr1@hotelhgrand.in", "StrongMgrPass!2026", "branch_manager")
        mgr_headers = {"Authorization": f"Bearer {mgr_token}"}

        own_summary = client.get(f"/api/rooms/inventory-summary?branch_id={b1_id}", headers=mgr_headers)
        self.assertEqual(own_summary.status_code, 200)
        other_branch = client.get(f"/api/rooms/inventory-summary?branch_id={b2_id}", headers=mgr_headers)
        self.assertEqual(other_branch.status_code, 403)

        logout_resp = client.post("/api/auth/logout", headers=mgr_headers)
        self.assertEqual(logout_resp.status_code, 200)
        revoked_resp = client.get("/api/auth/me", headers=mgr_headers)
        self.assertEqual(revoked_resp.status_code, 401)

    def test_04_booking_idempotency_checkin_checkout_and_feedback(self):
        client = self.app.test_client()
        with self.app.app_context():
            data = self._seed_standard_setup()
            b1_id = data["b1"].id
            c1_id = data["c1"].id

        ci = _future_ist_weekday_utc(1, 15)  # Tuesday 2h standard Non-AC = 599
        co = ci + timedelta(hours=2)
        idem_key = str(uuid.uuid4())
        payload = {
            "branch_id": b1_id,
            "category_id": c1_id,
            "is_ac": False,
            "booking_type": "hourly",
            "check_in_at": ci.isoformat(),
            "check_out_at": co.isoformat(),
            "guest_count": 2,
            "full_name": "PG Guest One",
            "email": "pg-guest-1@example.com",
            "phone": "+919876543210",
            "special_requests": "Quiet room",
        }
        create_resp = client.post(
            "/api/public/bookings",
            json=payload,
            headers={"Idempotency-Key": idem_key},
        )
        self.assertEqual(create_resp.status_code, 201, create_resp.get_data(as_text=True))
        created = create_resp.get_json()
        booking_ref = created["booking"]["booking_reference"]
        booking_id = created["booking"]["id"]
        guest_token = created["guest_token"]
        self.assertNotIn("room_number", created["booking"])
        self.assertTrue(created["booking"]["check_in_at"].endswith("+00:00"))
        self.assertEqual(created["booking"]["total_amount"], 599.0)

        # Replay with identical payload -> 200 idempotent_replay
        replay_resp = client.post(
            "/api/public/bookings",
            json=payload,
            headers={"Idempotency-Key": idem_key},
        )
        self.assertEqual(replay_resp.status_code, 200)
        self.assertTrue(replay_resp.get_json()["idempotent_replay"])

        # Same Idempotency-Key with modified payload -> 409
        bad_replay = client.post(
            "/api/public/bookings",
            json={**payload, "guest_count": 3},
            headers={"Idempotency-Key": idem_key},
        )
        self.assertEqual(bad_replay.status_code, 409)

        # Feedback rejected before checkout
        pre_fb = client.post(
            f"/api/public/bookings/{booking_ref}/feedback",
            json={"rating": 5, "comment": "Too early"},
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(pre_fb.status_code, 409)

        # Staff check-in & check-out
        owner_token = self._login(client, "owner@hotelhgrand.in", "StrongOwnerPass!2026", "owner")
        owner_headers = {"Authorization": f"Bearer {owner_token}"}
        ci_resp = client.patch(f"/api/bookings/{booking_id}/check-in", json={}, headers=owner_headers)
        self.assertEqual(ci_resp.status_code, 200, ci_resp.get_data(as_text=True))
        co_resp = client.patch(f"/api/bookings/{booking_id}/check-out", json={}, headers=owner_headers)
        self.assertEqual(co_resp.status_code, 200, co_resp.get_data(as_text=True))

        # Invalid rating rejected
        bad_rating = client.post(
            f"/api/public/bookings/{booking_ref}/feedback",
            json={"rating": 6, "comment": "Out of range"},
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(bad_rating.status_code, 400)

        # Valid feedback succeeds, duplicate rejected, owner summary hides email/phone
        ok_fb = client.post(
            f"/api/public/bookings/{booking_ref}/feedback",
            json={"rating": 5, "comment": "Excellent PG stay"},
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(ok_fb.status_code, 201, ok_fb.get_data(as_text=True))

        dup_fb = client.post(
            f"/api/public/bookings/{booking_ref}/feedback",
            json={"rating": 4, "comment": "Duplicate"},
            headers={"X-Guest-Token": guest_token},
        )
        self.assertEqual(dup_fb.status_code, 409)

        owner_fb = client.get("/api/feedback", headers=owner_headers)
        self.assertEqual(owner_fb.status_code, 200)
        fb_item = owner_fb.get_json()["feedback"][0]
        self.assertEqual(fb_item["rating"], 5)
        self.assertNotIn("email", fb_item)
        self.assertNotIn("phone", fb_item)
        self.assertNotIn("guest_email", fb_item)
        self.assertNotIn("guest_phone", fb_item)

    def test_05_concurrent_booking_double_allocation_protection(self):
        with self.app.app_context():
            data = self._seed_standard_setup()
            b1_id = data["b1"].id
            c1_id = data["c1"].id
            # Single Non-AC room (101) exists in b1/c1; 6 threads will race for it
            ci = _future_ist_weekday_utc(2, 16)
            co = ci + timedelta(hours=2)

        worker_count = 6
        barrier = threading.Barrier(worker_count)

        def _book_worker(idx: int) -> tuple[int, dict]:
            barrier.wait(timeout=15)
            local_client = self.app.test_client()
            resp = local_client.post(
                "/api/public/bookings",
                json={
                    "branch_id": b1_id,
                    "category_id": c1_id,
                    "is_ac": False,
                    "booking_type": "hourly",
                    "check_in_at": ci.isoformat(),
                    "check_out_at": co.isoformat(),
                    "guest_count": 2,
                    "full_name": f"Race Guest {idx}",
                    "email": f"race-guest-{idx}@example.com",
                    "phone": f"+9198765432{10 + idx}",
                },
                headers={"Idempotency-Key": str(uuid.uuid4())},
            )
            return resp.status_code, resp.get_json()

        with ThreadPoolExecutor(max_workers=worker_count) as pool:
            results = list(pool.map(_book_worker, range(worker_count)))

        statuses = [code for code, _ in results]
        self.assertEqual(statuses.count(201), 1, f"Expected exactly 1 winner, got {results}")
        self.assertEqual(statuses.count(409), worker_count - 1, f"Expected 409 conflicts, got {results}")

        with self.app.app_context():
            total_bookings = db.session.execute(db.select(db.func.count(Booking.id))).scalar_one()
            self.assertEqual(total_bookings, 1)

    def test_06_razorpay_test_mode_webhook_idempotency_and_late_payment(self):
        client = self.app.test_client()
        with self.app.app_context():
            data = self._seed_standard_setup()
            b1_id = data["b1"].id
            c1_id = data["c1"].id

        ci = _future_ist_weekday_utc(4, 14)  # Friday 2h Non-AC = 599
        co = ci + timedelta(hours=2)
        b_resp = client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1_id,
                "category_id": c1_id,
                "is_ac": False,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 2,
                "full_name": "Pay Guest",
                "email": "pay-guest@example.com",
                "phone": "+919876543299",
            },
            headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        self.assertEqual(b_resp.status_code, 201)
        booking_ref = b_resp.get_json()["booking"]["booking_reference"]
        guest_token = b_resp.get_json()["guest_token"]

        fake_order_id = "order_PGTest000001"
        fake_payment_id = "pay_PGTest000001"

        def _mock_urlopen_success(req, timeout=10):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.endswith("/orders"):
                sent = json.loads(req.data.decode("utf-8"))
                return _FakeHTTPResponse(
                    {
                        "id": fake_order_id,
                        "entity": "order",
                        "amount": sent["amount"],
                        "currency": sent["currency"],
                        "receipt": sent["receipt"],
                        "status": "created",
                    }
                )
            if url.endswith(f"/payments/{fake_payment_id}"):
                return _FakeHTTPResponse(
                    {
                        "id": fake_payment_id,
                        "entity": "payment",
                        "order_id": fake_order_id,
                        "amount": 59900,
                        "currency": "INR",
                        "status": "captured",
                        "captured": True,
                        "method": "upi",
                    }
                )
            raise AssertionError(f"Unexpected HTTP call in mock: {url}")

        with patch("urllib.request.urlopen", side_effect=_mock_urlopen_success):
            ord_resp = client.post(
                f"/api/public/bookings/{booking_ref}/payments/order",
                json={},
                headers={
                    "X-Guest-Token": guest_token,
                    "Idempotency-Key": str(uuid.uuid4()),
                },
            )
            self.assertEqual(ord_resp.status_code, 201, ord_resp.get_data(as_text=True))

            sig = _razorpay_checkout_sig("rzp_test_pg_secret_123456", fake_order_id, fake_payment_id)
            ver_resp = client.post(
                f"/api/public/bookings/{booking_ref}/payments/verify",
                json={
                    "razorpay_order_id": fake_order_id,
                    "razorpay_payment_id": fake_payment_id,
                    "razorpay_signature": sig,
                },
                headers={"X-Guest-Token": guest_token},
            )
            self.assertEqual(ver_resp.status_code, 200, ver_resp.get_data(as_text=True))
            self.assertEqual(ver_resp.get_json()["payment_status"], "paid")

        # Duplicate webhook event idempotency on PG
        wh_payload = json.dumps(
            {
                "event": "payment.captured",
                "payload": {
                    "payment": {
                        "entity": {
                            "id": fake_payment_id,
                            "order_id": fake_order_id,
                            "amount": 59900,
                            "currency": "INR",
                            "status": "captured",
                            "captured": True,
                            "method": "upi",
                        }
                    }
                },
            }
        ).encode("utf-8")
        wh_sig = _razorpay_webhook_sig("rzp_pg_webhook_secret_7890", wh_payload)
        wh_headers = {
            "X-Razorpay-Signature": wh_sig,
            "X-Razorpay-Event-Id": "evt_pg_test_001",
            "Content-Type": "application/json",
        }
        wh1 = client.post("/api/webhooks/payments/razorpay", data=wh_payload, headers=wh_headers)
        self.assertEqual(wh1.status_code, 200, wh1.get_data(as_text=True))
        wh2 = client.post("/api/webhooks/payments/razorpay", data=wh_payload, headers=wh_headers)
        self.assertEqual(wh2.status_code, 200)
        self.assertEqual(wh2.get_json()["status"], "duplicate_ignored")

        # Late payment after unpaid auto-cancellation must flag investigation and not reactivate booking
        with self.app.app_context():
            b2 = db.session.execute(db.select(Branch).where(Branch.code == "HGR-HYD-02")).scalar_one()
            r2 = db.session.execute(db.select(Room).where(Room.branch_id == b2.id)).scalar_one()
            late_user = User(
                full_name="Late Guest",
                email="late-guest@example.com",
                phone="+919876543288",
                phone_e164="+919876543288",
                role="customer",
            )
            db.session.add(late_user)
            db.session.flush()

            past_ci = datetime.now(timezone.utc) - timedelta(minutes=45)
            late_booking = Booking(
                booking_reference="HGR-LATE-PG-01",
                branch_id=b2.id,
                room_id=r2.id,
                user_id=late_user.id,
                booking_type="hourly",
                booking_source="online",
                status="confirmed",
                check_in_at=past_ci,
                check_out_at=past_ci + timedelta(hours=2),
                guest_count=2,
                duration_units=2,
                unit_rate=Decimal("599.00"),
                total_amount=Decimal("599.00"),
                guest_name="Late Guest",
                guest_email="late-guest@example.com",
                guest_phone="+919876543288",
            )
            db.session.add(late_booking)
            db.session.flush()
            late_attempt = PaymentAttempt(
                booking_id=late_booking.id,
                attempt_reference="ATT-PG-LATE-01",
                provider="razorpay",
                gateway_order_id="order_PGLate01",
                idempotency_key="idem-pg-late-01",
                amount_paise=59900,
                currency="INR",
                attempt_status="pending",
                active_slot_booking_id=late_booking.id,
            )
            db.session.add(late_attempt)
            db.session.commit()

            cancel_summary = cancel_expired_unpaid_bookings(grace_minutes=30)
            self.assertEqual(cancel_summary["cancelled_count"], 1)

        late_wh_body = json.dumps(
            {
                "event": "payment.captured",
                "payload": {
                    "payment": {
                        "entity": {
                            "id": "pay_PGLate01",
                            "order_id": "order_PGLate01",
                            "amount": 59900,
                            "currency": "INR",
                            "status": "captured",
                            "captured": True,
                            "method": "card",
                        }
                    }
                },
            }
        ).encode("utf-8")
        late_wh_resp = client.post(
            "/api/webhooks/payments/razorpay",
            data=late_wh_body,
            headers={
                "X-Razorpay-Signature": _razorpay_webhook_sig("rzp_pg_webhook_secret_7890", late_wh_body),
                "X-Razorpay-Event-Id": "evt_pg_late_001",
                "Content-Type": "application/json",
            },
        )
        self.assertEqual(late_wh_resp.status_code, 200, late_wh_resp.get_data(as_text=True))

        with self.app.app_context():
            refreshed = db.session.execute(
                db.select(Booking).where(Booking.booking_reference == "HGR-LATE-PG-01")
            ).scalar_one()
            self.assertEqual(refreshed.status, "cancelled")
            late_pmt = db.session.execute(
                db.select(Payment).where(Payment.booking_id == refreshed.id)
            ).scalar_one()
            self.assertTrue(late_pmt.post_cancellation)
            self.assertTrue(late_pmt.requires_investigation)
            self.assertEqual(late_pmt.investigation_status, "late_payment_review")

    def test_07_expenses_reports_rollback_and_sequence_synchronization(self):
        client = self.app.test_client()
        with self.app.app_context():
            data = self._seed_standard_setup()
            b1_id = data["b1"].id

        owner_token = self._login(client, "owner@hotelhgrand.in", "StrongOwnerPass!2026", "owner")
        owner_headers = {"Authorization": f"Bearer {owner_token}"}

        today_ist = datetime.now(PROPERTY_TIMEZONE).date().isoformat()
        exp1 = client.post(
            "/api/expenses",
            json={
                "expense_name": "Laundry Service",
                "category": "Housekeeping",
                "expense_type": "branch",
                "branch_id": b1_id,
                "amount": 1200,
                "expense_date": today_ist,
            },
            headers=owner_headers,
        )
        self.assertEqual(exp1.status_code, 201, exp1.get_data(as_text=True))

        exp2 = client.post(
            "/api/expenses",
            json={
                "expense_name": "Cloud Hosting",
                "category": "Other",
                "expense_type": "company_wide",
                "amount": 800,
                "expense_date": today_ist,
            },
            headers=owner_headers,
        )
        self.assertEqual(exp2.status_code, 201, exp2.get_data(as_text=True))

        pl_resp = client.get("/api/reports/profit-loss", headers=owner_headers)
        self.assertEqual(pl_resp.status_code, 200, pl_resp.get_data(as_text=True))
        self.assertEqual(pl_resp.get_json()["summary"]["total_expenses"], 2000.0)

        # Rollback verification & explicit-ID sequence synchronization (e.g. baseline migration with gaps)
        with self.app.app_context():
            with self.assertRaises(IntegrityError):
                db.session.execute(
                    text(
                        "INSERT INTO expenses (expense_name, category, expense_type, branch_id, amount, expense_date, created_by, created_at, updated_at) "
                        "VALUES ('Bad', 'Other', 'company_wide', :bid, 100, CURRENT_DATE, 1, NOW(), NOW())"
                    ),
                    {"bid": b1_id},
                )
                db.session.commit()
            db.session.rollback()
            # Ensure session remains usable after PG rollback
            self.assertEqual(db.session.execute(text("SELECT COUNT(*) FROM expenses")).scalar_one(), 2)

            # Simulate explicit primary-key import with gap (like MySQL rooms up to ID=320)
            b1 = db.session.get(Branch, b1_id)
            c1 = db.session.execute(db.select(RoomCategory).where(RoomCategory.branch_id == b1_id)).scalar_one()
            db.session.execute(
                text(
                    "INSERT INTO rooms (id, branch_id, category_id, room_number, status, is_active, is_ac, created_at, updated_at) "
                    "VALUES (320, :bid, :cid, '320', 'available', true, true, NOW(), NOW())"
                ),
                {"bid": b1.id, "cid": c1.id},
            )
            db.session.commit()

            # Sync sequence to MAX(id), mimicking Phase 5 data migration step
            db.session.execute(
                text("SELECT setval(pg_get_serial_sequence('rooms', 'id'), COALESCE((SELECT MAX(id) FROM rooms), 1), true)")
            )
            db.session.commit()

            next_room = Room(branch_id=b1.id, category_id=c1.id, room_number="321", is_ac=True)
            db.session.add(next_room)
            db.session.commit()
            self.assertEqual(next_room.id, 321)


if __name__ == "__main__":
    unittest.main()
