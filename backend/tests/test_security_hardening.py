import os
import sys
import unittest
from pathlib import Path
from unittest import mock

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Branch, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class _FakeClock:
    def __init__(self, initial: float = 1000.0) -> None:
        self.now = initial

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class TestAuthAndProductionSecurity(unittest.TestCase):
    """Focused tests for F-03 auth/settings rate limits and F-04 production safety."""

    def _build_app(self, extra_config: dict | None = None):
        cfg = {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
            "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
            "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
            "SMTP_HOST": "",
            "SMTP_FROM_EMAIL": "",
        }
        if extra_config:
            cfg.update(extra_config)
        app = create_app(cfg)
        return app

    def setUp(self):
        self.app = self._build_app(
            {
                "AUTH_LOGIN_WINDOW_SECONDS": 60,
                "AUTH_LOGIN_IP_MAX_REQUESTS": 25,
                "AUTH_LOGIN_ACCOUNT_MAX_ATTEMPTS": 3,
                "AUTH_REGISTER_WINDOW_SECONDS": 60,
                "AUTH_REGISTER_IP_MAX_REQUESTS": 4,
                "AUTH_REGISTER_CONTACT_MAX_REQUESTS": 2,
                "AUTH_REFRESH_WINDOW_SECONDS": 60,
                "AUTH_REFRESH_IP_MAX_REQUESTS": 10,
                "AUTH_REFRESH_USER_MAX_REQUESTS": 3,
                "OWNER_SETTINGS_WINDOW_SECONDS": 60,
                "OWNER_SETTINGS_IP_MAX_REQUESTS": 25,
                "OWNER_SETTINGS_USER_MAX_REQUESTS": 20,
                "OWNER_SETTINGS_CREDENTIAL_MAX_ATTEMPTS": 3,
                "OWNER_SETTINGS_EMAIL_SEND_MAX_REQUESTS": 2,
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branch_a = Branch(
            name="Hastinapuram",
            code="HGR-HST-01",
            address=None,
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="8328441629",
            is_active=True,
        )
        self.branch_b = Branch(
            name="Panjagutta",
            code="HGR-PJG-02",
            address=None,
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="8712831554",
            is_active=True,
        )
        db.session.add_all([self.branch_a, self.branch_b])
        db.session.flush()

        self.owner = self._create_user(
            full_name="Srikanth",
            email="owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        self.manager_a = self._create_user(
            full_name="Manager A",
            email="mgr.a@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch_a.id,
        )
        self.customer = self._create_user(
            full_name="Guest Customer",
            email="guest@example.com",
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

    def _login(self, email: str, password: str, *, ip: str = "10.10.0.1", expected_role: str | None = None):
        body: dict[str, object] = {"email": email, "password": password}
        if expected_role is not None:
            body["expected_role"] = expected_role
        return self.client.post(
            "/api/auth/login",
            json=body,
            environ_base={"REMOTE_ADDR": ip},
        )

    def test_login_account_lockout_hides_account_existence_and_recovers_after_window(self):
        clock = _FakeClock()
        with mock.patch("app.services.rate_limiter.time.monotonic", side_effect=clock):
            # Existing and non-existing accounts behave identically across failures -> 429 lockout
            for ip, target_email in (
                ("10.10.1.1", "owner@hotelhgrand.in"),
                ("10.10.1.2", "nonexistent@hotelhgrand.in"),
            ):
                statuses = []
                bodies = []
                for _ in range(3):
                    resp = self._login(target_email, "WrongPassword!999", ip=ip)
                    statuses.append(resp.status_code)
                    bodies.append(resp.get_json())
                self.assertEqual(statuses, [401, 401, 401])
                self.assertTrue(all(b["error"] == "invalid_credentials" for b in bodies))

                blocked = self._login(target_email, "WrongPassword!999", ip=ip)
                self.assertEqual(blocked.status_code, 429)
                self.assertEqual(blocked.get_json()["error"], "rate_limit_exceeded")
                self.assertGreaterEqual(int(blocked.headers.get("Retry-After", "0")), 1)

            # Even valid password for existing account stays blocked until window expires
            still_locked = self._login("owner@hotelhgrand.in", "OwnerPassword!123", ip="10.10.1.99")
            self.assertEqual(still_locked.status_code, 429)

            # Advance clock past the 60s window -> account recovers cleanly
            clock.advance(61.0)
            recovered = self._login(
                "owner@hotelhgrand.in",
                "OwnerPassword!123",
                ip="10.10.1.99",
                expected_role="owner",
            )
            self.assertEqual(recovered.status_code, 200)
            self.assertIn("access_token", recovered.get_json())
            self.assertIn("refresh_token", recovered.get_json())

    def test_login_ip_rate_limit_and_recovery(self):
        self.app.config["AUTH_LOGIN_IP_MAX_REQUESTS"] = 3
        clock = _FakeClock()
        with mock.patch("app.services.rate_limiter.time.monotonic", side_effect=clock):
            for idx in range(3):
                resp = self._login(f"user{idx}@example.com", "WrongPass!123", ip="10.20.0.5")
                self.assertEqual(resp.status_code, 401)

            blocked = self._login("owner@hotelhgrand.in", "OwnerPassword!123", ip="10.20.0.5")
            self.assertEqual(blocked.status_code, 429)
            self.assertEqual(blocked.get_json()["error"], "rate_limit_exceeded")
            self.assertGreaterEqual(int(blocked.headers.get("Retry-After", "0")), 1)

            # Different IP still succeeds
            other_ip = self._login("owner@hotelhgrand.in", "OwnerPassword!123", ip="10.20.0.6")
            self.assertEqual(other_ip.status_code, 200)

            # Same IP recovers after window expires
            clock.advance(61.0)
            recovered = self._login("owner@hotelhgrand.in", "OwnerPassword!123", ip="10.20.0.5")
            self.assertEqual(recovered.status_code, 200)

    def test_registration_rate_limiting_and_disable_toggle(self):
        clock = _FakeClock()
        with mock.patch("app.services.rate_limiter.time.monotonic", side_effect=clock):
            # Contact limit (2) blocks repeated probing of same email
            for idx in range(2):
                resp = self.client.post(
                    "/api/auth/register",
                    json={
                        "full_name": "Probe Guest",
                        "email": "guest@example.com",
                        "phone": f"+91987650010{idx}",
                        "password": "StrongPassword!123",
                    },
                    environ_base={"REMOTE_ADDR": f"10.30.0.{idx + 1}"},
                )
                self.assertEqual(resp.status_code, 409)

            contact_blocked = self.client.post(
                "/api/auth/register",
                json={
                    "full_name": "Probe Guest",
                    "email": "guest@example.com",
                    "phone": "+919876500199",
                    "password": "StrongPassword!123",
                },
                environ_base={"REMOTE_ADDR": "10.30.0.50"},
            )
            self.assertEqual(contact_blocked.status_code, 429)
            self.assertEqual(contact_blocked.get_json()["error"], "rate_limit_exceeded")
            self.assertGreaterEqual(int(contact_blocked.headers.get("Retry-After", "0")), 1)

            # IP limit (4) throttles registration bursts from a single IP
            for idx in range(4):
                resp = self.client.post(
                    "/api/auth/register",
                    json={
                        "full_name": f"Guest {idx}",
                        "email": f"newguest{idx}@example.com",
                        "phone": f"+91987651111{idx}",
                        "password": "StrongPassword!123",
                    },
                    environ_base={"REMOTE_ADDR": "10.30.1.9"},
                )
                self.assertEqual(resp.status_code, 201)

            ip_blocked = self.client.post(
                "/api/auth/register",
                json={
                    "full_name": "Guest 5",
                    "email": "newguest5@example.com",
                    "phone": "+919876511119",
                    "password": "StrongPassword!123",
                },
                environ_base={"REMOTE_ADDR": "10.30.1.9"},
            )
            self.assertEqual(ip_blocked.status_code, 429)

            clock.advance(61.0)
            after_window = self.client.post(
                "/api/auth/register",
                json={
                    "full_name": "Guest Recovered",
                    "email": "recovered.guest@example.com",
                    "phone": "+919876511199",
                    "password": "StrongPassword!123",
                },
                environ_base={"REMOTE_ADDR": "10.30.1.9"},
            )
            self.assertEqual(after_window.status_code, 201)

        self.app.config["AUTH_PUBLIC_REGISTRATION_ENABLED"] = False
        disabled = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "Blocked Guest",
                "email": "blocked@example.com",
                "phone": "+919876511200",
                "password": "StrongPassword!123",
            },
        )
        self.assertEqual(disabled.status_code, 403)
        self.assertEqual(disabled.get_json()["error"], "registration_disabled")

    def test_refresh_token_rotation_throttling_and_recovery(self):
        clock = _FakeClock()
        with mock.patch("app.services.rate_limiter.time.monotonic", side_effect=clock):
            login_resp = self._login("mgr.a@hotelhgrand.in", "ManagerPassword!123", expected_role="branch_manager")
            self.assertEqual(login_resp.status_code, 200)
            refresh_tok = login_resp.get_json()["refresh_token"]

            # Rotate 3 times successfully (limit = 3)
            for idx in range(3):
                ref_resp = self.client.post(
                    "/api/auth/refresh",
                    headers={"Authorization": f"Bearer {refresh_tok}"},
                    environ_base={"REMOTE_ADDR": f"10.40.0.{idx + 1}"},
                )
                self.assertEqual(ref_resp.status_code, 200)
                refresh_tok = ref_resp.get_json()["refresh_token"]

            # 4th refresh within window is throttled per user
            throttled = self.client.post(
                "/api/auth/refresh",
                headers={"Authorization": f"Bearer {refresh_tok}"},
                environ_base={"REMOTE_ADDR": "10.40.0.99"},
            )
            self.assertEqual(throttled.status_code, 429)
            self.assertEqual(throttled.get_json()["error"], "rate_limit_exceeded")
            self.assertGreaterEqual(int(throttled.headers.get("Retry-After", "0")), 1)

            # Recover after window expires; unused token still rotates cleanly
            clock.advance(61.0)
            recovered = self.client.post(
                "/api/auth/refresh",
                headers={"Authorization": f"Bearer {refresh_tok}"},
                environ_base={"REMOTE_ADDR": "10.40.0.99"},
            )
            self.assertEqual(recovered.status_code, 200)
            self.assertEqual(recovered.get_json()["user"]["branch_id"], self.branch_a.id)

    def test_sensitive_owner_settings_credential_lockout_email_limit_and_rbac(self):
        clock = _FakeClock()
        with mock.patch("app.services.rate_limiter.time.monotonic", side_effect=clock):
            owner_tok = self._login("owner@hotelhgrand.in", "OwnerPassword!123", expected_role="owner").get_json()["access_token"]
            mgr_tok = self._login("mgr.a@hotelhgrand.in", "ManagerPassword!123", expected_role="branch_manager").get_json()["access_token"]
            owner_headers = {"Authorization": f"Bearer {owner_tok}"}
            mgr_headers = {"Authorization": f"Bearer {mgr_tok}"}

            # Manager role still forbidden cleanly
            self.assertEqual(
                self.client.get("/api/auth/owner/settings", headers=mgr_headers).status_code,
                403,
            )

            # 3 wrong current_password attempts trigger credential lockout on sensitive endpoints
            for _ in range(3):
                bad_pw = self.client.post(
                    "/api/auth/owner/settings/password",
                    headers=owner_headers,
                    json={
                        "current_password": "WrongPassword!1",
                        "new_password": "NewStrongPassword!123",
                        "confirm_password": "NewStrongPassword!123",
                    },
                )
                self.assertEqual(bad_pw.status_code, 401)

            locked_pw = self.client.post(
                "/api/auth/owner/settings/password",
                headers=owner_headers,
                json={
                    "current_password": "OwnerPassword!123",
                    "new_password": "NewStrongPassword!123",
                    "confirm_password": "NewStrongPassword!123",
                },
            )
            self.assertEqual(locked_pw.status_code, 429)
            self.assertEqual(locked_pw.get_json()["error"], "rate_limit_exceeded")

            # Also blocks /email credential verification while locked
            locked_email = self.client.post(
                "/api/auth/owner/settings/email",
                headers=owner_headers,
                json={
                    "new_email": "owner.new@hotelhgrand.in",
                    "current_password": "OwnerPassword!123",
                },
            )
            self.assertEqual(locked_email.status_code, 429)

            # Window recovery restores access; email send quota throttles repeated email dispatches
            clock.advance(61.0)
            self.app.config["EMAIL_DELIVERY_HANDLER"] = lambda **_kwargs: None
            for idx in range(2):
                ok_email = self.client.post(
                    "/api/auth/owner/settings/email",
                    headers=owner_headers,
                    json={
                        "new_email": f"owner.next{idx}@hotelhgrand.in",
                        "current_password": "OwnerPassword!123",
                    },
                )
                self.assertEqual(ok_email.status_code, 202)

            send_throttled = self.client.post(
                "/api/auth/owner/settings/email",
                headers=owner_headers,
                json={
                    "new_email": "owner.next3@hotelhgrand.in",
                    "current_password": "OwnerPassword!123",
                },
            )
            self.assertEqual(send_throttled.status_code, 429)

            # Invalid verification token attempts lock out /email/verify
            for _ in range(3):
                bad_verify = self.client.post(
                    "/api/auth/owner/settings/email/verify",
                    headers=owner_headers,
                    json={"token": "tampered-token"},
                )
                self.assertEqual(bad_verify.status_code, 400)

            locked_verify = self.client.post(
                "/api/auth/owner/settings/email/verify",
                headers=owner_headers,
                json={"token": "tampered-token"},
            )
            self.assertEqual(locked_verify.status_code, 429)
            self.assertEqual(locked_verify.get_json()["error"], "rate_limit_exceeded")

        # Branch isolation remains unchanged across manager access
        self.assertEqual(
            self.client.get(
                f"/api/bookings?branch_id={self.branch_b.id}",
                headers={"Authorization": f"Bearer {mgr_tok}"},
            ).status_code,
            403,
        )

    def test_debug_disabled_by_default_and_cannot_be_enabled_in_production(self):
        # Default app has debug disabled safely
        default_app = self._build_app()
        self.assertFalse(default_app.config["DEBUG"])
        self.assertFalse(default_app.debug)

        # Non-production explicitly respects FLASK_DEBUG=true
        with mock.patch.dict(os.environ, {"APP_ENV": "development", "FLASK_DEBUG": "true"}):
            dev_debug_app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                    "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                }
            )
            self.assertTrue(dev_debug_app.config["DEBUG"])
            self.assertTrue(dev_debug_app.debug)

        # Production forces DEBUG off even if FLASK_DEBUG/APP_DEBUG/test_config set true
        with mock.patch.dict(
            os.environ,
            {"APP_ENV": "production", "FLASK_DEBUG": "true", "APP_DEBUG": "1"},
        ):
            prod_app = create_app(
                {
                    "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                    "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                    "DEBUG": True,
                }
            )
            self.assertEqual(prod_app.config["APP_ENV"], "production")
            self.assertFalse(prod_app.config["DEBUG"])
            self.assertFalse(prod_app.debug)

        run_source = (BACKEND_DIR / "run.py").read_text(encoding="utf-8")
        self.assertNotIn("debug=True", run_source)
        import waitress  # noqa: F401
        self.assertTrue(callable(waitress.serve))

    def test_production_error_handlers_return_safe_json_without_internal_leaks(self):
        prod_app = create_app(
            {
                "TESTING": False,
                "APP_ENV": "production",
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "super-secret-do-not-leak-key-1234567890",
            }
        )

        @prod_app.route("/api/_test_boom", methods=["GET"])
        def _test_boom():
            raise RuntimeError(
                r"DB_PASSWORD=secret-leak C:\Users\DELL\private\path.py"
            )

        client = prod_app.test_client()

        not_found = client.get("/api/does-not-exist-anywhere")
        self.assertEqual(not_found.status_code, 404)
        self.assertEqual(not_found.mimetype, "application/json")
        self.assertEqual(not_found.get_json()["error"], "not_found")
        self.assertNotIn("<html", not_found.get_data(as_text=True).lower())

        method_not_allowed = client.delete("/api/health")
        self.assertEqual(method_not_allowed.status_code, 405)
        self.assertEqual(method_not_allowed.mimetype, "application/json")
        self.assertEqual(method_not_allowed.get_json()["error"], "method_not_allowed")

        boom = client.get("/api/_test_boom")
        self.assertEqual(boom.status_code, 500)
        self.assertEqual(boom.mimetype, "application/json")
        boom_json = boom.get_json()
        self.assertEqual(boom_json["error"], "internal_server_error")
        self.assertEqual(boom_json["message"], "An unexpected internal server error occurred.")
        raw_body = boom.get_data(as_text=True)
        self.assertNotIn("Traceback", raw_body)
        self.assertNotIn("secret-leak", raw_body)
        self.assertNotIn("super-secret-do-not-leak", raw_body)
        self.assertNotIn("C:\\Users\\DELL", raw_body)
        self.assertNotIn("RuntimeError", raw_body)


if __name__ == "__main__":
    unittest.main(verbosity=2)
