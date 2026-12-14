import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest import mock

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Booking, Branch, BranchPricingRule, Room, RoomCategory, User
from app.services.rate_limiter import InMemorySlidingWindowLimiter, RateLimiterError


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class _FakeClock:
    def __init__(self, initial: float = 5000.0) -> None:
        self.now = initial

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class TestRateLimitingAndRequestAbuseHardening(unittest.TestCase):
    """Focused tests for Phase 2D.12 (F-05, F-06, F-07, F-08)."""

    STRONG_SECRET = "test-phase-2d12-secret-key-at-least-32-chars-123456"

    def _build_app(self, extra_config: dict | None = None):
        cfg = {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
            "SECRET_KEY": self.STRONG_SECRET,
            "JWT_SECRET_KEY": self.STRONG_SECRET,
            "SMTP_HOST": "",
            "SMTP_FROM_EMAIL": "",
        }
        if extra_config:
            cfg.update(extra_config)
        return create_app(cfg)

    def setUp(self):
        self.app = self._build_app()
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branch = Branch(
            name="Hastinapuram",
            code="HGR-HST-01",
            address=None,
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="8328441629",
            is_active=True,
        )
        db.session.add(self.branch)
        db.session.flush()

        self.category = RoomCategory(
            branch_id=self.branch.id,
            name="Standard Room",
            description="Standard accommodations",
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add(self.category)
        db.session.flush()

        self.room_non_ac = Room(
            branch_id=self.branch.id,
            category_id=self.category.id,
            room_number="101",
            floor="1",
            is_ac=False,
            status="available",
            is_active=True,
        )
        db.session.add(self.room_non_ac)
        db.session.flush()

        self.rule_2h = BranchPricingRule(
            branch_id=self.branch.id,
            category_id=self.category.id,
            is_ac=False,
            duration_hours=2,
            weekday=None,
            package_price=Decimal("599.00"),
            included_occupancy=2,
            extra_person_fee=Decimal("300.00"),
            max_occupancy=4,
            is_active=True,
        )
        db.session.add(self.rule_2h)

        self.owner = self._create_user(
            full_name="Srikanth",
            email="owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        self.manager = self._create_user(
            full_name="Branch Manager",
            email="mgr.hst@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch.id,
        )
        self.customer = self._create_user(
            full_name="Existing Customer",
            email="cust@example.com",
            role="customer",
            password="CustomerPassword!123",
            phone="+919876543210",
        )
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _create_user(
        self,
        *,
        full_name: str,
        email: str,
        role: str,
        password: str,
        branch_id=None,
        phone=None,
    ) -> User:
        user = User(
            full_name=full_name,
            email=email,
            phone=phone,
            phone_e164=phone,
            role=role,
            branch_id=branch_id,
            is_active=True,
        )
        user.set_password(password)
        db.session.add(user)
        db.session.flush()
        return user

    def _login(self, email: str, password: str, *, ip: str = "10.0.0.10") -> dict:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": password},
            environ_base={"REMOTE_ADDR": ip},
        )
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()

    def _create_public_booking(
        self,
        *,
        day_offset: int,
        ip: str = "10.1.0.1",
        email: str = "guest.booking@example.com",
        phone: str = "+919811111111",
        branch_id: int | None = None,
    ):
        ci = datetime(2027, 6, 15, 10, 0, tzinfo=timezone.utc) + timedelta(days=day_offset)
        co = ci + timedelta(hours=2)
        return self.client.post(
            "/api/public/bookings",
            environ_base={"REMOTE_ADDR": ip},
            json={
                "full_name": "Guest User",
                "email": email,
                "phone": phone,
                "branch_id": branch_id if branch_id is not None else self.branch.id,
                "category_id": self.category.id,
                "is_ac": False,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 2,
            },
        )

    # ------------------------------------------------------------------
    # F-05: Limiter storage bounds, expired cleanup, and fail-closed checks
    # ------------------------------------------------------------------
    def test_f05_limiter_storage_bounds_and_expired_entry_cleanup(self):
        clock = _FakeClock()
        limiter = InMemorySlidingWindowLimiter(
            max_buckets=3,
            sweep_interval_ops=2,
            max_events_per_bucket=4,
        )

        # Reject invalid constructor bounds cleanly
        with self.assertRaises(RateLimiterError):
            InMemorySlidingWindowLimiter(max_buckets=0)
        with self.assertRaises(RateLimiterError):
            InMemorySlidingWindowLimiter(sweep_interval_ops=0)
        with self.assertRaises(RateLimiterError):
            InMemorySlidingWindowLimiter(max_events_per_bucket=0)

        # Fill all 3 active buckets within window
        for idx in range(3):
            allowed, retry = limiter.check_and_record(
                [(f"ip:10.0.0.{idx}", 2, 60)],
                now_monotonic=clock(),
            )
            self.assertTrue(allowed)
            self.assertEqual(retry, 0)
        self.assertEqual(limiter.bucket_count(), 3)

        # While all 3 buckets are still unexpired, a 4th distinct key fails closed without exceeding max_buckets
        sat_allowed, sat_retry = limiter.check_and_record(
            [("ip:10.0.0.99", 2, 60)],
            now_monotonic=clock(),
        )
        self.assertFalse(sat_allowed)
        self.assertGreaterEqual(sat_retry, 1)
        self.assertLessEqual(limiter.bucket_count(), 3)

        # Existing active key remains evaluable and does not lose lockout state
        allowed_existing, _ = limiter.check_and_record(
            [("ip:10.0.0.0", 2, 60)],
            now_monotonic=clock(),
        )
        self.assertTrue(allowed_existing)
        blocked_existing, retry_existing = limiter.check_and_record(
            [("ip:10.0.0.0", 2, 60)],
            now_monotonic=clock(),
        )
        self.assertFalse(blocked_existing)
        self.assertGreaterEqual(retry_existing, 1)

        # Advance past window -> expired entries are swept automatically on new key insertion
        clock.advance(61.0)
        new_allowed, new_retry = limiter.check_and_record(
            [("ip:10.0.0.99", 2, 60)],
            now_monotonic=clock(),
        )
        self.assertTrue(new_allowed)
        self.assertEqual(new_retry, 0)
        self.assertEqual(limiter.bucket_count(), 1)

        # Periodic sweep cleans expired keys after sweep_interval_ops operations
        clock.advance(61.0)
        self.assertEqual(limiter.sweep_expired(now_monotonic=clock()), 1)
        self.assertEqual(limiter.bucket_count(), 0)

        # Per-bucket event deque remains bounded even on direct record() calls
        for _ in range(10):
            limiter.record([("direct:key", 2, 60)], now_monotonic=clock())
        self.assertLessEqual(len(limiter._events["direct:key"].timestamps), 4)
        still_blocked, _ = limiter.is_allowed([("direct:key", 2, 60)], now_monotonic=clock())
        self.assertFalse(still_blocked)

    def test_f05_limiter_fails_closed_on_invalid_config_or_evaluation_exception(self):
        limiter = InMemorySlidingWindowLimiter()
        # Direct limiter never silently skips invalid max_requests or window_seconds
        with self.assertRaises(RateLimiterError):
            limiter.check_and_record([("ip:1.2.3.4", 0, 60)])
        with self.assertRaises(RateLimiterError):
            limiter.check_and_record([("ip:1.2.3.4", 5, 0)])
        with self.assertRaises(RateLimiterError):
            limiter.is_allowed([("", 5, 60)])

        # Route-level misconfiguration (e.g. max requests <= 0) fails closed with 503
        self.app.config["PUBLIC_DISCOVERY_RATE_LIMIT_IP_MAX_REQUESTS"] = 0
        bad_cfg_resp = self.client.get("/api/public/branches", environ_base={"REMOTE_ADDR": "10.2.0.1"})
        self.assertEqual(bad_cfg_resp.status_code, 503)
        self.assertEqual(bad_cfg_resp.get_json()["error"], "rate_limiter_unavailable")
        self.assertGreaterEqual(int(bad_cfg_resp.headers.get("Retry-After", "0")), 1)
        self.app.config["PUBLIC_DISCOVERY_RATE_LIMIT_IP_MAX_REQUESTS"] = 120

        # Internal limiter exception during login / public booking fails closed without executing handler
        before_bookings = db.session.query(Booking).count()
        with mock.patch.object(
            InMemorySlidingWindowLimiter,
            "check_and_record",
            side_effect=RuntimeError("simulated store failure"),
        ):
            login_resp = self.client.post(
                "/api/auth/login",
                json={"email": "owner@hotelhgrand.in", "password": "OwnerPassword!123"},
                environ_base={"REMOTE_ADDR": "10.2.0.2"},
            )
            self.assertEqual(login_resp.status_code, 503)
            self.assertEqual(login_resp.get_json()["error"], "rate_limiter_unavailable")

            booking_resp = self._create_public_booking(day_offset=1, ip="10.2.0.3")
            self.assertEqual(booking_resp.status_code, 503)
            self.assertEqual(booking_resp.get_json()["error"], "rate_limiter_unavailable")

        self.assertEqual(db.session.query(Booking).count(), before_bookings)

    # ------------------------------------------------------------------
    # F-06: Trusted proxy configuration (ProxyFix)
    # ------------------------------------------------------------------
    def test_f06_forwarded_ip_ignored_without_trusted_proxy_and_honored_with_explicit_count(self):
        # Invalid negative proxy config is rejected at app creation
        with self.assertRaises(RuntimeError):
            self._build_app({"TRUSTED_PROXY_COUNT": -1})

        # Default (TRUSTED_PROXY_COUNT=0): spoofed X-Forwarded-For is completely ignored
        self.app.config["PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_SECONDS"] = 60
        self.app.config["PUBLIC_DISCOVERY_RATE_LIMIT_IP_MAX_REQUESTS"] = 2

        for fake_xff in ("198.51.100.1", "198.51.100.2"):
            resp = self.client.get(
                "/api/public/branches",
                environ_base={"REMOTE_ADDR": "10.3.0.1"},
                headers={"X-Forwarded-For": fake_xff},
            )
            self.assertEqual(resp.status_code, 200)

        # 3rd request from same REMOTE_ADDR is blocked despite rotated X-Forwarded-For
        spoof_blocked = self.client.get(
            "/api/public/branches",
            environ_base={"REMOTE_ADDR": "10.3.0.1"},
            headers={"X-Forwarded-For": "198.51.100.3"},
        )
        self.assertEqual(spoof_blocked.status_code, 429)

        # Explicit TRUSTED_PROXY_COUNT=1 honors only the proxy-appended rightmost IP
        proxied_app = self._build_app(
            {
                "APP_ENV": "production",
                "TRUSTED_PROXY_COUNT": 1,
                "PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_SECONDS": 60,
                "PUBLIC_DISCOVERY_RATE_LIMIT_IP_MAX_REQUESTS": 2,
            }
        )
        with proxied_app.app_context():
            db.create_all()
            db.session.add(
                Branch(
                    name="Hastinapuram",
                    code="HGR-HST-01",
                    city="Hyderabad",
                    state="Telangana",
                    country="India",
                    phone="8328441629",
                    is_active=True,
                )
            )
            db.session.commit()

        proxied_client = proxied_app.test_client()

        # Client spoofs leftmost XFF, proxy appends real client IP 203.0.113.10 -> 2 allowed, 3rd blocked
        for spoofed_left in ("198.51.100.11", "198.51.100.22"):
            ok = proxied_client.get(
                "/api/public/branches",
                environ_base={"REMOTE_ADDR": "127.0.0.1"},
                headers={
                    "X-Forwarded-For": f"{spoofed_left}, 203.0.113.10",
                    "X-Forwarded-Proto": "https",
                },
            )
            self.assertEqual(ok.status_code, 200)
            self.assertEqual(
                ok.headers.get("Strict-Transport-Security"),
                "max-age=31536000; includeSubDomains",
            )

        blocked_same_real_ip = proxied_client.get(
            "/api/public/branches",
            environ_base={"REMOTE_ADDR": "127.0.0.1"},
            headers={"X-Forwarded-For": "198.51.100.33, 203.0.113.10"},
        )
        self.assertEqual(blocked_same_real_ip.status_code, 429)

        # Genuine second client behind the same proxy still succeeds
        second_client_ok = proxied_client.get(
            "/api/public/branches",
            environ_base={"REMOTE_ADDR": "127.0.0.1"},
            headers={"X-Forwarded-For": "203.0.113.20"},
        )
        self.assertEqual(second_client_ok.status_code, 200)

        # Malformed X-Forwarded-For value falls back safely to REMOTE_ADDR (never pollutes buckets)
        for _ in range(2):
            malformed = proxied_client.get(
                "/api/public/branches",
                environ_base={"REMOTE_ADDR": "127.0.0.50"},
                headers={"X-Forwarded-For": "not-an-ip-address"},
            )
            self.assertEqual(malformed.status_code, 200)
        malformed_blocked = proxied_client.get(
            "/api/public/branches",
            environ_base={"REMOTE_ADDR": "127.0.0.50"},
            headers={"X-Forwarded-For": "another-invalid-token"},
        )
        self.assertEqual(malformed_blocked.status_code, 429)

        with proxied_app.app_context():
            db.session.remove()
            db.drop_all()

    # ------------------------------------------------------------------
    # F-07: Selected guest read/cancel, discovery, & non-payment ops limits
    # ------------------------------------------------------------------
    def test_f07_guest_read_cancel_discovery_and_non_payment_reconciliation_limits(self):
        clock = _FakeClock()
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_ENABLED"] = False
        self.app.config["PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_SECONDS"] = 60
        self.app.config["PUBLIC_DISCOVERY_RATE_LIMIT_IP_MAX_REQUESTS"] = 5
        self.app.config["PUBLIC_AVAILABILITY_RATE_LIMIT_IP_MAX_REQUESTS"] = 2
        self.app.config["PUBLIC_GUEST_READ_RATE_LIMIT_WINDOW_SECONDS"] = 60
        self.app.config["PUBLIC_GUEST_READ_RATE_LIMIT_IP_MAX_REQUESTS"] = 4
        self.app.config["PUBLIC_GUEST_READ_RATE_LIMIT_BOOKING_MAX_REQUESTS"] = 2
        self.app.config["PUBLIC_GUEST_CANCEL_RATE_LIMIT_WINDOW_SECONDS"] = 60
        self.app.config["PUBLIC_GUEST_CANCEL_RATE_LIMIT_IP_MAX_REQUESTS"] = 3
        self.app.config["PUBLIC_GUEST_CANCEL_RATE_LIMIT_BOOKING_MAX_REQUESTS"] = 2
        self.app.config["OPERATIONS_RATE_LIMIT_WINDOW_SECONDS"] = 60
        self.app.config["OPERATIONS_RATE_LIMIT_IP_MAX_REQUESTS"] = 25
        self.app.config["OPERATIONS_RATE_LIMIT_USER_MAX_REQUESTS"] = 2

        with mock.patch("app.services.rate_limiter.time.monotonic", side_effect=clock):
            # 1. Discovery endpoints + stricter availability threshold
            ci = datetime(2027, 6, 20, 10, 0, tzinfo=timezone.utc)
            co = ci + timedelta(hours=2)
            for _ in range(2):
                avail = self.client.get(
                    "/api/public/availability",
                    query_string={
                        "branch_id": self.branch.id,
                        "booking_type": "hourly",
                        "check_in_at": ci.isoformat(),
                        "check_out_at": co.isoformat(),
                    },
                    environ_base={"REMOTE_ADDR": "10.4.0.1"},
                )
                self.assertEqual(avail.status_code, 200)

            avail_throttled = self.client.get(
                "/api/public/categories",
                query_string={
                    "branch_id": self.branch.id,
                    "booking_type": "hourly",
                    "check_in_at": ci.isoformat(),
                    "check_out_at": co.isoformat(),
                },
                environ_base={"REMOTE_ADDR": "10.4.0.1"},
            )
            self.assertEqual(avail_throttled.status_code, 429)

            # Plain discovery without date params still works up to discovery IP cap (5 total;
            # the blocked availability request above did not increment pub_disc_ip atomically)
            for _ in range(3):
                cat_ok = self.client.get(
                    "/api/public/categories",
                    query_string={"branch_id": self.branch.id},
                    environ_base={"REMOTE_ADDR": "10.4.0.1"},
                )
                self.assertEqual(cat_ok.status_code, 200)
            disc_throttled = self.client.get(
                "/api/public/branches",
                environ_base={"REMOTE_ADDR": "10.4.0.1"},
            )
            self.assertEqual(disc_throttled.status_code, 429)

            # 2. Guest booking read respects X-Guest-Token (unauthorized floods don't lock booking ref)
            created_resp = self._create_public_booking(day_offset=2, ip="10.4.0.2")
            self.assertEqual(created_resp.status_code, 201)
            created_json = created_resp.get_json()
            booking_ref = created_json["booking"]["booking_reference"]
            guest_token = created_json["guest_token"]

            for _ in range(4):
                bad_tok = self.client.get(
                    f"/api/public/bookings/{booking_ref}",
                    headers={"X-Guest-Token": "tampered-invalid-token"},
                    environ_base={"REMOTE_ADDR": "10.4.0.99"},
                )
                self.assertEqual(bad_tok.status_code, 401)

            # Attacker IP is blocked on guest read (4/4), while real guest can still read (2 allowed -> 3rd blocked)
            attacker_blocked = self.client.get(
                f"/api/public/bookings/{booking_ref}",
                headers={"X-Guest-Token": "tampered-invalid-token"},
                environ_base={"REMOTE_ADDR": "10.4.0.99"},
            )
            self.assertEqual(attacker_blocked.status_code, 429)

            for idx in range(2):
                ok_read = self.client.get(
                    f"/api/public/bookings/{booking_ref}",
                    headers={"X-Guest-Token": guest_token},
                    environ_base={"REMOTE_ADDR": f"10.4.1.{idx + 1}"},
                )
                self.assertEqual(ok_read.status_code, 200)

            ref_read_blocked = self.client.get(
                f"/api/public/bookings/{booking_ref}",
                headers={"X-Guest-Token": guest_token},
                environ_base={"REMOTE_ADDR": "10.4.1.99"},
            )
            self.assertEqual(ref_read_blocked.status_code, 429)

            # 3. Guest booking cancel rate limit (IP + token-verified booking ref)
            for _ in range(2):
                cancel_ok_or_conflict = self.client.patch(
                    f"/api/public/bookings/{booking_ref}/cancel",
                    headers={"X-Guest-Token": guest_token},
                    json={"cancellation_reason": "Plans changed"},
                    environ_base={"REMOTE_ADDR": "10.4.2.1"},
                )
                self.assertIn(cancel_ok_or_conflict.status_code, (200, 409))

            cancel_blocked = self.client.patch(
                f"/api/public/bookings/{booking_ref}/cancel",
                headers={"X-Guest-Token": guest_token},
                json={"cancellation_reason": "Retry"},
                environ_base={"REMOTE_ADDR": "10.4.2.99"},
            )
            self.assertEqual(cancel_blocked.status_code, 429)

            # 4. Non-payment operational/reconciliation endpoints throttle per user without leaking branch scope
            mgr_tok = self._login("mgr.hst@hotelhgrand.in", "ManagerPassword!123")["access_token"]
            mgr_headers = {"Authorization": f"Bearer {mgr_tok}"}
            owner_tok = self._login("owner@hotelhgrand.in", "OwnerPassword!123")["access_token"]
            owner_headers = {"Authorization": f"Bearer {owner_tok}"}

            ci_q = ci.strftime("%Y-%m-%dT%H:%M:%SZ")
            co_q = co.strftime("%Y-%m-%dT%H:%M:%SZ")
            for endpoint in (
                f"/api/rooms/availability?check_in_at={ci_q}&check_out_at={co_q}",
                "/api/rooms/inventory-summary",
                "/api/pricing/audit-logs",
                "/api/bookings/history",
                "/api/notifications",
                "/api/notifications/unread-count",
            ):
                for _ in range(2):
                    r_ok = self.client.get(
                        endpoint,
                        headers=mgr_headers,
                        environ_base={"REMOTE_ADDR": "10.4.3.1"},
                    )
                    self.assertEqual(r_ok.status_code, 200)
                r_throttled = self.client.get(
                    endpoint,
                    headers=mgr_headers,
                    environ_base={"REMOTE_ADDR": "10.4.3.2"},
                )
                self.assertEqual(r_throttled.status_code, 429)

                # Unrelated user (Owner) is NOT blocked by manager's per-user quota
                owner_ok = self.client.get(
                    endpoint,
                    headers=owner_headers,
                    environ_base={"REMOTE_ADDR": "10.4.3.50"},
                )
                self.assertEqual(owner_ok.status_code, 200)

    # ------------------------------------------------------------------
    # F-08: Contact endpoint throttling isolated per client
    # ------------------------------------------------------------------
    def test_f08_contact_rate_limit_isolated_per_client_and_blocks_repeat_abuser(self):
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_ENABLED"] = True
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_WINDOW_SECONDS"] = 300
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_IP_MAX_REQUESTS"] = 20
        self.app.config["PUBLIC_BOOKING_RATE_LIMIT_CONTACT_MAX_REQUESTS"] = 2

        # Attacker IP sends invalid-branch requests targeting a victim's email/phone
        for idx in range(2):
            invalid_resp = self._create_public_booking(
                day_offset=3 + idx,
                ip="10.5.0.1",
                email="victim.guest@example.com",
                phone="+919899999999",
                branch_id=999999,
            )
            self.assertEqual(invalid_resp.status_code, 404)

        # Same attacker IP is throttled on that contact
        attacker_throttled = self._create_public_booking(
            day_offset=6,
            ip="10.5.0.1",
            email="victim.guest@example.com",
            phone="+919899999999",
        )
        self.assertEqual(attacker_throttled.status_code, 429)
        self.assertEqual(attacker_throttled.get_json()["error"], "rate_limit_exceeded")

        # Legitimate victim from another client IP succeeds without global lockout
        victim_ok = self._create_public_booking(
            day_offset=7,
            ip="10.5.0.2",
            email="victim.guest@example.com",
            phone="+919899999999",
        )
        self.assertEqual(victim_ok.status_code, 201)

    # ------------------------------------------------------------------
    # Phase 2D.9 preservation check
    # ------------------------------------------------------------------
    def test_auth_and_owner_settings_rate_limits_remain_effective(self):
        self.app.config["AUTH_LOGIN_WINDOW_SECONDS"] = 60
        self.app.config["AUTH_LOGIN_ACCOUNT_MAX_ATTEMPTS"] = 2
        self.app.config["OWNER_SETTINGS_WINDOW_SECONDS"] = 60
        self.app.config["OWNER_SETTINGS_CREDENTIAL_MAX_ATTEMPTS"] = 2

        for _ in range(2):
            bad = self.client.post(
                "/api/auth/login",
                json={"email": "mgr.hst@hotelhgrand.in", "password": "WrongPassword!1"},
                environ_base={"REMOTE_ADDR": "10.6.0.1"},
            )
            self.assertEqual(bad.status_code, 401)
        locked = self.client.post(
            "/api/auth/login",
            json={"email": "mgr.hst@hotelhgrand.in", "password": "ManagerPassword!123"},
            environ_base={"REMOTE_ADDR": "10.6.0.2"},
        )
        self.assertEqual(locked.status_code, 429)

        owner_tok = self._login("owner@hotelhgrand.in", "OwnerPassword!123", ip="10.6.0.3")["access_token"]
        owner_headers = {"Authorization": f"Bearer {owner_tok}"}
        for _ in range(2):
            bad_pw = self.client.post(
                "/api/auth/owner/settings/password",
                headers=owner_headers,
                json={
                    "current_password": "WrongPassword!1",
                    "new_password": "StrongerPassword!2027",
                    "confirm_password": "StrongerPassword!2027",
                },
                environ_base={"REMOTE_ADDR": "10.6.0.3"},
            )
            self.assertEqual(bad_pw.status_code, 401)
        locked_pw = self.client.post(
            "/api/auth/owner/settings/password",
            headers=owner_headers,
            json={
                "current_password": "OwnerPassword!123",
                "new_password": "StrongerPassword!2027",
                "confirm_password": "StrongerPassword!2027",
            },
            environ_base={"REMOTE_ADDR": "10.6.0.3"},
        )
        self.assertEqual(locked_pw.status_code, 429)


if __name__ == "__main__":
    unittest.main(verbosity=2)
