import sys
import unittest
from pathlib import Path

from flask_jwt_extended import decode_token
from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.auth.validators import MIN_PASSWORD_LENGTH, validate_password
from app.extensions import db
from app.models import Branch, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestSessionAndAuthorizationHardening(unittest.TestCase):
    """Focused tests for F-11 (token_version), F-12 (password strength), and L-01 (customer search)."""

    STRONG_SECRET = "session-hardening-test-secret-key-at-least-32-chars"

    def setUp(self):
        self.sent_emails: list[dict] = []
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": self.STRONG_SECRET,
                "JWT_SECRET_KEY": self.STRONG_SECRET,
                "AUTH_RATE_LIMIT_ENABLED": False,
                "OWNER_SETTINGS_RATE_LIMIT_ENABLED": False,
                "EMAIL_DELIVERY_HANDLER": lambda **kwargs: self.sent_emails.append(kwargs),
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
        self.mgr_a = self._create_user(
            full_name="Manager A",
            email="mgr.a@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch_a.id,
        )
        self.mgr_b = self._create_user(
            full_name="Manager B",
            email="mgr.b@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch_b.id,
        )
        self.customer = self._create_user(
            full_name="Ananya Customer",
            email="ananya.guest@example.com",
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

    def _login(self, email: str, password: str, expected_role: str | None = None) -> dict:
        payload: dict[str, object] = {"email": email, "password": password}
        if expected_role is not None:
            payload["expected_role"] = expected_role
        resp = self.client.post("/api/auth/login", json=payload)
        self.assertEqual(resp.status_code, 200, resp.get_data(as_text=True))
        return resp.get_json()

    def _headers(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def test_manager_deactivation_increments_token_version_and_revokes_pre_deactivation_tokens(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner")
        mgr_a_tokens = self._login("mgr.a@hotelhgrand.in", "ManagerPassword!123", "branch_manager")
        mgr_b_tokens = self._login("mgr.b@hotelhgrand.in", "ManagerPassword!123", "branch_manager")

        self.assertEqual(self.mgr_a.token_version, 1)
        self.assertEqual(self.mgr_b.token_version, 1)

        deact = self.client.patch(
            f"/api/auth/branch-managers/{self.mgr_a.id}/status",
            headers=self._headers(owner_tokens["access_token"]),
            json={"is_active": False},
        )
        self.assertEqual(deact.status_code, 200)
        db.session.refresh(self.mgr_a)
        db.session.refresh(self.mgr_b)
        self.assertEqual(self.mgr_a.token_version, 2)
        self.assertEqual(self.mgr_b.token_version, 1)

        # Deactivated manager cannot use existing access or refresh tokens
        self.assertEqual(
            self.client.get("/api/auth/me", headers=self._headers(mgr_a_tokens["access_token"])).status_code,
            403,
        )
        self.assertEqual(
            self.client.post("/api/auth/refresh", headers=self._headers(mgr_a_tokens["refresh_token"])).status_code,
            403,
        )

        # Even after re-activation, old pre-deactivation tokens remain permanently revoked via token_version
        react = self.client.patch(
            f"/api/auth/branch-managers/{self.mgr_a.id}/status",
            headers=self._headers(owner_tokens["access_token"]),
            json={"is_active": True},
        )
        self.assertEqual(react.status_code, 200)
        old_access_after_react = self.client.get(
            "/api/auth/me",
            headers=self._headers(mgr_a_tokens["access_token"]),
        )
        self.assertEqual(old_access_after_react.status_code, 401)
        self.assertEqual(old_access_after_react.get_json()["error"], "token_revoked")

        old_refresh_after_react = self.client.post(
            "/api/auth/refresh",
            headers=self._headers(mgr_a_tokens["refresh_token"]),
        )
        self.assertEqual(old_refresh_after_react.status_code, 401)
        self.assertEqual(old_refresh_after_react.get_json()["error"], "token_revoked")

        # Unrelated manager B's session remains completely intact
        self.assertEqual(
            self.client.get("/api/auth/me", headers=self._headers(mgr_b_tokens["access_token"])).status_code,
            200,
        )
        self.assertEqual(
            self.client.post("/api/auth/refresh", headers=self._headers(mgr_b_tokens["refresh_token"])).status_code,
            200,
        )

    def test_manager_branch_reassignment_invalidates_existing_tokens_and_preserves_other_users(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner")
        mgr_a_tokens = self._login("mgr.a@hotelhgrand.in", "ManagerPassword!123", "branch_manager")
        mgr_b_tokens = self._login("mgr.b@hotelhgrand.in", "ManagerPassword!123", "branch_manager")

        reassign = self.client.patch(
            f"/api/auth/branch-managers/{self.mgr_a.id}",
            headers=self._headers(owner_tokens["access_token"]),
            json={"branch_id": self.branch_b.id},
        )
        self.assertEqual(reassign.status_code, 200)
        db.session.refresh(self.mgr_a)
        db.session.refresh(self.mgr_b)
        self.assertEqual(self.mgr_a.token_version, 2)
        self.assertEqual(self.mgr_b.token_version, 1)

        # Old access and refresh tokens for mgr_a immediately return 401 token_revoked
        old_access = self.client.get(
            f"/api/rooms?branch_id={self.branch_b.id}",
            headers=self._headers(mgr_a_tokens["access_token"]),
        )
        self.assertEqual(old_access.status_code, 401)
        self.assertEqual(old_access.get_json()["error"], "token_revoked")

        old_refresh = self.client.post(
            "/api/auth/refresh",
            headers=self._headers(mgr_a_tokens["refresh_token"]),
        )
        self.assertEqual(old_refresh.status_code, 401)
        self.assertEqual(old_refresh.get_json()["error"], "token_revoked")

        # Re-login issues fresh tokens scoped to branch_b
        new_mgr_a = self._login("mgr.a@hotelhgrand.in", "ManagerPassword!123", "branch_manager")
        self.assertEqual(decode_token(new_mgr_a["access_token"])["branch_id"], self.branch_b.id)
        self.assertEqual(
            self.client.get(
                f"/api/rooms?branch_id={self.branch_b.id}",
                headers=self._headers(new_mgr_a["access_token"]),
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(
                f"/api/rooms?branch_id={self.branch_a.id}",
                headers=self._headers(new_mgr_a["access_token"]),
            ).status_code,
            403,
        )

        # Manager B's active token remains valid
        self.assertEqual(
            self.client.get("/api/auth/me", headers=self._headers(mgr_b_tokens["access_token"])).status_code,
            200,
        )

    def test_owner_email_verification_invalidates_existing_owner_tokens_without_affecting_managers(self):
        owner_session_1 = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner")
        owner_session_2 = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner")
        mgr_a_tokens = self._login("mgr.a@hotelhgrand.in", "ManagerPassword!123", "branch_manager")

        req_resp = self.client.post(
            "/api/auth/owner/settings/email",
            headers=self._headers(owner_session_1["access_token"]),
            json={
                "new_email": "srikanth.new@hotelhgrand.in",
                "current_password": "OwnerPassword!123",
            },
        )
        self.assertEqual(req_resp.status_code, 202)
        verification_token = self.sent_emails[0]["token"]

        verify_resp = self.client.post(
            "/api/auth/owner/settings/email/verify",
            headers=self._headers(owner_session_1["access_token"]),
            json={"token": verification_token},
        )
        self.assertEqual(verify_resp.status_code, 200)
        db.session.refresh(self.owner)
        self.assertEqual(self.owner.token_version, 2)

        # Pre-verification owner access and refresh tokens across sessions are revoked
        for sess in (owner_session_1, owner_session_2):
            me_res = self.client.get("/api/auth/me", headers=self._headers(sess["access_token"]))
            self.assertEqual(me_res.status_code, 401)
            self.assertEqual(me_res.get_json()["error"], "token_revoked")

            ref_res = self.client.post("/api/auth/refresh", headers=self._headers(sess["refresh_token"]))
            self.assertEqual(ref_res.status_code, 401)
            self.assertEqual(ref_res.get_json()["error"], "token_revoked")

        # Manager tokens remain unaffected; Owner signs in cleanly with new verified email
        self.assertEqual(
            self.client.get("/api/auth/me", headers=self._headers(mgr_a_tokens["access_token"])).status_code,
            200,
        )
        new_owner_tokens = self._login("srikanth.new@hotelhgrand.in", "OwnerPassword!123", "owner")
        self.assertEqual(
            self.client.get("/api/auth/me", headers=self._headers(new_owner_tokens["access_token"])).status_code,
            200,
        )

    def test_password_strength_policy_rejects_weak_common_and_accepts_usable_strong_passwords(self):
        self.assertEqual(MIN_PASSWORD_LENGTH, 10)
        weak_passwords = (
            "short",
            "NineChar!",
            "          ",
            "password123",
            "Password123",
            "qwerty1234",
            "hotelhgrand",
            "changeme123",
            "1234567890",
            "9876543210",
            "aaaaaaaaaa",
            "ababababab",
            "abcdefghij",
        )
        for weak in weak_passwords:
            self.assertIsNotNone(validate_password(weak), f"Expected weak password rejected: {weak!r}")

        # Accepts varied passwords and passphrases without arbitrary symbol torture rules
        for acceptable in ("copper river lamp", "ValidPassword12", "StayManager99"):
            self.assertIsNone(validate_password(acceptable), f"Expected valid password accepted: {acceptable!r}")

        # Verify enforcement across registration and provisioning endpoints
        reg_weak = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "Weak Guest",
                "email": "weak.guest@example.com",
                "phone": "+919876500111",
                "password": "password123",
            },
        )
        self.assertEqual(reg_weak.status_code, 400)
        self.assertEqual(reg_weak.get_json()["error"], "validation_error")

        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner")
        mgr_weak = self.client.post(
            "/api/auth/branch-managers",
            headers=self._headers(owner_tokens["access_token"]),
            json={
                "full_name": "Weak Mgr",
                "email": "weak.mgr@hotelhgrand.in",
                "branch_id": self.branch_a.id,
                "password": "NineChar1",
            },
        )
        self.assertEqual(mgr_weak.status_code, 400)
        self.assertEqual(mgr_weak.get_json()["error"], "validation_error")

        reg_passphrase = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "Passphrase Guest",
                "email": "passphrase.guest@example.com",
                "phone": "+919876500112",
                "password": "amber lobby sunrise",
            },
        )
        self.assertEqual(reg_passphrase.status_code, 201)

    def test_empty_customer_search_hides_directory_while_meaningful_search_and_branch_isolation_work(self):
        mgr_a_tokens = self._login("mgr.a@hotelhgrand.in", "ManagerPassword!123", "branch_manager")
        mgr_headers = self._headers(mgr_a_tokens["access_token"])

        for qs in ("", "?q=", "?q=%20%20%20", "?q=a"):
            resp = self.client.get(f"/api/customers{qs}", headers=mgr_headers)
            self.assertEqual(resp.status_code, 200)
            body = resp.get_json()
            self.assertEqual(body["customers"], [])
            self.assertEqual(body["pagination"]["total"], 0)
            self.assertNotIn("ananya.guest@example.com", str(body))

        found = self.client.get("/api/customers?q=Ananya", headers=mgr_headers)
        self.assertEqual(found.status_code, 200)
        self.assertEqual(
            [c["email"] for c in found.get_json()["customers"]],
            ["ananya.guest@example.com"],
        )

        # Customer role forbidden from customer search; manager still isolated from other branches' bookings
        cust_tokens = self._login("ananya.guest@example.com", "CustomerPassword!123")
        self.assertEqual(
            self.client.get("/api/customers?q=Ananya", headers=self._headers(cust_tokens["access_token"])).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/bookings?branch_id={self.branch_b.id}",
                headers=mgr_headers,
            ).status_code,
            403,
        )

    def test_simultaneous_owner_and_multi_manager_sessions_independent_logout_and_isolation(self):
        owner_tok = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner")
        mgr_a_tok = self._login("mgr.a@hotelhgrand.in", "ManagerPassword!123", "branch_manager")
        mgr_b_tok = self._login("mgr.b@hotelhgrand.in", "ManagerPassword!123", "branch_manager")

        owner_hdrs = self._headers(owner_tok["access_token"])
        mgr_a_hdrs = self._headers(mgr_a_tok["access_token"])
        mgr_b_hdrs = self._headers(mgr_b_tok["access_token"])

        # All 3 concurrent sessions are active with independent identities and RBAC
        self.assertEqual(self.client.get("/api/auth/me", headers=owner_hdrs).get_json()["user"]["role"], "owner")
        self.assertEqual(self.client.get("/api/auth/me", headers=mgr_a_hdrs).get_json()["user"]["branch_id"], self.branch_a.id)
        self.assertEqual(self.client.get("/api/auth/me", headers=mgr_b_hdrs).get_json()["user"]["branch_id"], self.branch_b.id)

        # Cross-branch isolation strictly enforced while owner accesses all branches
        self.assertEqual(self.client.get("/api/auth/branch-managers", headers=owner_hdrs).status_code, 200)
        self.assertEqual(self.client.get("/api/auth/branch-managers", headers=mgr_a_hdrs).status_code, 403)
        self.assertEqual(self.client.get(f"/api/bookings?branch_id={self.branch_b.id}", headers=mgr_a_hdrs).status_code, 403)
        self.assertEqual(self.client.get(f"/api/bookings?branch_id={self.branch_a.id}", headers=mgr_b_hdrs).status_code, 403)

        # Owner logs out -> both managers remain completely active and functional
        self.assertEqual(
            self.client.post(
                "/api/auth/logout",
                headers=owner_hdrs,
                json={"refresh_token": owner_tok["refresh_token"]},
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/auth/me", headers=owner_hdrs).status_code, 401)
        self.assertEqual(self.client.get("/api/auth/me", headers=mgr_a_hdrs).status_code, 200)
        self.assertEqual(self.client.get("/api/auth/me", headers=mgr_b_hdrs).status_code, 200)

        # Owner logs back in and Manager A logs out -> Owner & Manager B remain active
        owner_tok2 = self._login("owner@hotelhgrand.in", "OwnerPassword!123", "owner")
        owner_hdrs2 = self._headers(owner_tok2["access_token"])
        self.assertEqual(
            self.client.post(
                "/api/auth/logout",
                headers=mgr_a_hdrs,
                json={"refresh_token": mgr_a_tok["refresh_token"]},
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/auth/me", headers=mgr_a_hdrs).status_code, 401)
        self.assertEqual(self.client.get("/api/auth/me", headers=owner_hdrs2).status_code, 200)
        self.assertEqual(self.client.get("/api/auth/me", headers=mgr_b_hdrs).status_code, 200)


if __name__ == "__main__":
    unittest.main(verbosity=2)
