import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Branch, TokenBlocklist, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestOwnerAccountSettings(unittest.TestCase):
    """Tests for Owner Account Settings APIs, email verification, password change, and RBAC."""

    def setUp(self):
        self.sent_emails: list[dict] = []
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                "SMTP_HOST": "",
                "SMTP_FROM_EMAIL": "",
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branch = Branch(
            name="HotelHGrand Vanasthalipuram",
            code="HGR-HYD-01",
            address="Plot 42",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001001",
            is_active=True,
        )
        db.session.add(self.branch)
        db.session.flush()

        self.owner = self._create_user(
            full_name="Srikanth",
            email="owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        self.manager = self._create_user(
            full_name="Ananya Rao",
            email="ananya.mgr@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch.id,
        )
        self.customer = self._create_user(
            full_name="Guest User",
            email="guest@example.com",
            role="customer",
            password="CustomerPassword!123",
            phone="+91-9888877777",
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
            role=role,
            branch_id=branch_id,
            is_active=True,
        )
        user.set_password(password)
        db.session.add(user)
        db.session.flush()
        return user

    def _login(self, email: str, password: str, expected_role: str | None = None):
        body = {"email": email, "password": password}
        if expected_role is not None:
            body["expected_role"] = expected_role
        return self.client.post("/api/auth/login", json=body)

    def _auth_header(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def _enable_mock_email_provider(self):
        def _capture_email(**kwargs):
            self.sent_emails.append(kwargs)

        self.app.config["EMAIL_DELIVERY_HANDLER"] = _capture_email

    def test_owner_can_view_and_update_full_name_without_role_changes(self):
        tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner").get_json()
        headers = self._auth_header(tokens["access_token"])

        get_resp = self.client.get("/api/auth/owner/settings", headers=headers)
        self.assertEqual(get_resp.status_code, 200)
        settings = get_resp.get_json()["settings"]
        self.assertEqual(settings["user"]["full_name"], "Srikanth")
        self.assertEqual(settings["user"]["email"], "owner@hotelhgrand.in")
        self.assertEqual(settings["user"]["role"], "owner")
        self.assertFalse(settings["email_delivery_configured"])
        self.assertNotIn("password_hash", settings["user"])
        self.assertNotIn("pending_email_token_hash", str(settings))

        # Update full name
        patch_resp = self.client.patch(
            "/api/auth/owner/settings/profile",
            headers=headers,
            json={"full_name": "  Srikanth Reddy  "},
        )
        self.assertEqual(patch_resp.status_code, 200)
        updated_user = patch_resp.get_json()["settings"]["user"]
        self.assertEqual(updated_user["full_name"], "Srikanth Reddy")
        self.assertEqual(updated_user["role"], "owner")
        self.assertIsNone(updated_user["branch_id"])

        # /api/auth/me reflects updated name immediately
        me_resp = self.client.get("/api/auth/me", headers=headers)
        self.assertEqual(me_resp.status_code, 200)
        self.assertEqual(me_resp.get_json()["user"]["full_name"], "Srikanth Reddy")

        # Empty name rejected, privilege tampering rejected with 403
        self.assertEqual(
            self.client.patch(
                "/api/auth/owner/settings/profile",
                headers=headers,
                json={"full_name": "   "},
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.patch(
                "/api/auth/owner/settings/profile",
                headers=headers,
                json={"full_name": "Srikanth", "role": "branch_manager"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                "/api/auth/owner/settings/profile",
                headers=headers,
                json={"full_name": "Srikanth", "branch_id": self.branch.id},
            ).status_code,
            403,
        )

    def test_email_change_reports_missing_provider_and_never_fakes_or_bypasses_verification(self):
        tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner").get_json()
        headers = self._auth_header(tokens["access_token"])

        # Wrong current password rejected even before provider check
        wrong_pw = self.client.post(
            "/api/auth/owner/settings/email",
            headers=headers,
            json={
                "new_email": "new.owner@hotelhgrand.in",
                "current_password": "WrongPassword!999",
            },
        )
        self.assertEqual(wrong_pw.status_code, 401)

        # Duplicate email rejected
        dup_email = self.client.post(
            "/api/auth/owner/settings/email",
            headers=headers,
            json={
                "new_email": "ananya.mgr@hotelhgrand.in",
                "current_password": "OwnerPassword!123",
            },
        )
        self.assertEqual(dup_email.status_code, 409)

        # Unconfigured email provider returns honest 503 and leaves email untouched
        no_provider = self.client.post(
            "/api/auth/owner/settings/email",
            headers=headers,
            json={
                "new_email": "new.owner@hotelhgrand.in",
                "current_password": "OwnerPassword!123",
            },
        )
        self.assertEqual(no_provider.status_code, 503)
        self.assertEqual(no_provider.get_json()["error"], "email_provider_not_configured")

        db.session.refresh(self.owner)
        self.assertEqual(self.owner.email, "owner@hotelhgrand.in")
        self.assertIsNone(self.owner.pending_email)

    def test_email_change_requires_verification_before_activating_login_email(self):
        self._enable_mock_email_provider()
        tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner").get_json()
        headers = self._auth_header(tokens["access_token"])

        req_resp = self.client.post(
            "/api/auth/owner/settings/email",
            headers=headers,
            json={
                "new_email": "  SRI.OWNER@HotelHGrand.in ",
                "current_password": "OwnerPassword!123",
            },
        )
        self.assertEqual(req_resp.status_code, 202)
        req_body = req_resp.get_json()
        self.assertEqual(req_body["settings"]["user"]["email"], "owner@hotelhgrand.in")
        self.assertEqual(req_body["settings"]["pending_email"], "sri.owner@hotelhgrand.in")
        self.assertTrue(req_body["settings"]["email_delivery_configured"])

        # Token must NEVER be exposed in API response or plaintext DB
        self.assertEqual(len(self.sent_emails), 1)
        verification_token = self.sent_emails[0]["token"]
        self.assertNotIn(verification_token, str(req_body))
        db.session.refresh(self.owner)
        self.assertNotEqual(self.owner.pending_email_token_hash, verification_token)

        # Unverified pending email MUST NOT work for login yet; old email still works
        self.assertEqual(
            self._login("sri.owner@hotelhgrand.in", "OwnerPassword!123", "owner").status_code,
            401,
        )
        self.assertEqual(
            self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner").status_code,
            200,
        )

        # Invalid verification token rejected
        bad_verify = self.client.post(
            "/api/auth/owner/settings/email/verify",
            headers=headers,
            json={"token": "tampered-token"},
        )
        self.assertEqual(bad_verify.status_code, 400)
        db.session.refresh(self.owner)
        self.assertEqual(self.owner.email, "owner@hotelhgrand.in")

        # Expired verification token rejected
        self.owner.pending_email_expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
        db.session.commit()
        expired_verify = self.client.post(
            "/api/auth/owner/settings/email/verify",
            headers=headers,
            json={"token": verification_token},
        )
        self.assertEqual(expired_verify.status_code, 400)
        self.assertEqual(expired_verify.get_json()["error"], "verification_expired")

        # Restore valid expiry and verify successfully
        self.owner.pending_email_expires_at = datetime.now(timezone.utc) + timedelta(minutes=25)
        db.session.commit()
        ok_verify = self.client.post(
            "/api/auth/owner/settings/email/verify",
            headers=headers,
            json={"token": verification_token},
        )
        self.assertEqual(ok_verify.status_code, 200)
        verified_settings = ok_verify.get_json()["settings"]
        self.assertEqual(verified_settings["user"]["email"], "sri.owner@hotelhgrand.in")
        self.assertIsNone(verified_settings["pending_email"])

        # New email now logs in; old email no longer works
        self.assertEqual(
            self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner").status_code,
            401,
        )
        self.assertEqual(
            self._login("sri.owner@hotelhgrand.in", "OwnerPassword!123", "owner").status_code,
            200,
        )

    def test_password_change_validation_and_full_session_invalidation(self):
        session_a = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner").get_json()
        session_b = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner").get_json()
        headers_a = self._auth_header(session_a["access_token"])
        headers_b = self._auth_header(session_b["access_token"])

        # Incorrect current password rejected
        wrong_curr = self.client.post(
            "/api/auth/owner/settings/password",
            headers=headers_a,
            json={
                "current_password": "WrongPassword!1",
                "new_password": "NewStrongPassword!123",
                "confirm_password": "NewStrongPassword!123",
            },
        )
        self.assertEqual(wrong_curr.status_code, 401)

        # Mismatched confirmation & weak password rejected
        mismatch = self.client.post(
            "/api/auth/owner/settings/password",
            headers=headers_a,
            json={
                "current_password": "OwnerPassword!123",
                "new_password": "NewStrongPassword!123",
                "confirm_password": "DifferentPassword!123",
            },
        )
        self.assertEqual(mismatch.status_code, 400)

        short_pw = self.client.post(
            "/api/auth/owner/settings/password",
            headers=headers_a,
            json={
                "current_password": "OwnerPassword!123",
                "new_password": "short",
                "confirm_password": "short",
            },
        )
        self.assertEqual(short_pw.status_code, 400)

        # Successful password change
        ok_resp = self.client.post(
            "/api/auth/owner/settings/password",
            headers=headers_a,
            json={
                "current_password": "OwnerPassword!123",
                "new_password": "NewOwnerPassword!999",
                "confirm_password": "NewOwnerPassword!999",
                "refresh_token": session_a["refresh_token"],
            },
        )
        self.assertEqual(ok_resp.status_code, 200)
        ok_data = ok_resp.get_json()
        self.assertTrue(ok_data["requires_relogin"])
        self.assertNotIn("NewOwnerPassword!999", str(ok_data))
        self.assertNotIn("password_hash", str(ok_data))

        # Both session A and session B access & refresh tokens are invalidated immediately
        self.assertEqual(self.client.get("/api/auth/me", headers=headers_a).status_code, 401)
        self.assertEqual(self.client.get("/api/auth/me", headers=headers_b).status_code, 401)
        self.assertEqual(
            self.client.post(
                "/api/auth/refresh",
                headers=self._auth_header(session_a["refresh_token"]),
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.post(
                "/api/auth/refresh",
                headers=self._auth_header(session_b["refresh_token"]),
            ).status_code,
            401,
        )

        # TokenBlocklist also recorded session A's tokens
        self.assertGreaterEqual(
            db.session.execute(db.select(db.func.count()).select_from(TokenBlocklist)).scalar_one(),
            2,
        )

        # Old password no longer logs in; new password logs in cleanly
        self.assertEqual(
            self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner").status_code,
            401,
        )
        new_login = self._login("owner@hotelhgrand.in", "NewOwnerPassword!999", "owner")
        self.assertEqual(new_login.status_code, 200)
        new_access = new_login.get_json()["access_token"]
        self.assertEqual(
            self.client.get("/api/auth/me", headers=self._auth_header(new_access)).status_code,
            200,
        )

    def test_unauthorized_roles_cannot_access_owner_settings_endpoints(self):
        mgr_tok = self._login("ananya.mgr@hotelhgrand.in", "ManagerPassword!123").get_json()["access_token"]
        cust_tok = self._login("guest@example.com", "CustomerPassword!123").get_json()["access_token"]

        endpoints = [
            ("GET", "/api/auth/owner/settings", None),
            ("PATCH", "/api/auth/owner/settings/profile", {"full_name": "Hack"}),
            ("POST", "/api/auth/owner/settings/email", {"new_email": "x@x.com", "current_password": "x"}),
            ("POST", "/api/auth/owner/settings/email/verify", {"token": "abc"}),
            ("DELETE", "/api/auth/owner/settings/email", None),
            ("POST", "/api/auth/owner/settings/password", {"current_password": "x", "new_password": "y", "confirm_password": "y"}),
        ]

        for method, path, body in endpoints:
            unauth = self.client.open(path, method=method, json=body)
            self.assertEqual(unauth.status_code, 401, f"Expected 401 for {method} {path}")

            mgr_res = self.client.open(
                path,
                method=method,
                headers=self._auth_header(mgr_tok),
                json=body,
            )
            self.assertEqual(mgr_res.status_code, 403, f"Expected 403 for manager {method} {path}")

            cust_res = self.client.open(
                path,
                method=method,
                headers=self._auth_header(cust_tok),
                json=body,
            )
            self.assertEqual(cust_res.status_code, 403, f"Expected 403 for customer {method} {path}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
