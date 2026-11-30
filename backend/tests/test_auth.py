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
from app.extensions import db
from app.models import Branch, TokenBlocklist, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestAuthAndProvisioning(unittest.TestCase):
    """Isolated tests for customer registration, login, JWT rotation, logout, and provisioning."""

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
        self.cli_runner = self.app.test_cli_runner()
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
        )
        self.branch_blr = Branch(
            name="HotelHGrand Bengaluru",
            code="HGR-BLR-01",
            address="Indiranagar",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            phone="+91-80-40002002",
        )
        db.session.add_all([self.branch_hyd, self.branch_blr])
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _create_user(self, *, email: str, role: str, password: str, branch_id=None, phone=None, is_active=True):
        user = User(
            full_name=f"{role.title()} User",
            email=email,
            phone=phone,
            role=role,
            branch_id=branch_id,
            is_active=is_active,
        )
        user.set_password(password)
        db.session.add(user)
        db.session.commit()
        return user

    def _login(self, email: str, password: str):
        return self.client.post(
            "/api/auth/login",
            json={"email": email, "password": password},
        )

    def test_public_registration_creates_customer_with_hashed_password(self):
        resp = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "  Kiran Kumar  ",
                "email": "  Kiran.Kumar@Example.COM ",
                "phone": "+91-9876543210",
                "password": "StrongPassword!123",
            },
        )
        self.assertEqual(resp.status_code, 201)
        data = resp.get_json()
        self.assertEqual(data["user"]["role"], "customer")
        self.assertIsNone(data["user"]["branch_id"])
        self.assertEqual(data["user"]["email"], "kiran.kumar@example.com")
        self.assertEqual(data["user"]["full_name"], "Kiran Kumar")
        self.assertNotIn("password_hash", data["user"])
        self.assertNotIn("password", data["user"])

        stored = db.session.execute(
            db.select(User).where(User.email == "kiran.kumar@example.com")
        ).scalar_one()
        self.assertNotEqual(stored.password_hash, "StrongPassword!123")
        self.assertTrue(stored.check_password("StrongPassword!123"))

    def test_public_registration_requires_phone_and_valid_password_bounds(self):
        missing_phone = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "No Phone",
                "email": "nophone@example.com",
                "password": "ValidPassword123",
            },
        )
        self.assertEqual(missing_phone.status_code, 400)

        short_pw = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "Short PW",
                "email": "shortpw@example.com",
                "phone": "+91-9876500001",
                "password": "short",
            },
        )
        self.assertEqual(short_pw.status_code, 400)
        self.assertNotIn("short", short_pw.get_json()["message"].lower().split()[-1])

        long_pw = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "Long PW",
                "email": "longpw@example.com",
                "phone": "+91-9876500002",
                "password": "A" * 129,
            },
        )
        self.assertEqual(long_pw.status_code, 400)

    def test_public_registration_blocks_role_and_branch_escalation(self):
        for role in ("owner", "branch_manager"):
            resp = self.client.post(
                "/api/auth/register",
                json={
                    "full_name": "Escalation Attempt",
                    "email": f"esc_{role}@example.com",
                    "phone": "+91-9876500010",
                    "password": "ValidPassword123",
                    "role": role,
                },
            )
            self.assertEqual(resp.status_code, 403)
            self.assertIsNone(
                db.session.execute(
                    db.select(User).where(User.email == f"esc_{role}@example.com")
                ).scalar_one_or_none()
            )

        branch_attempt = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "Branch Escalation",
                "email": "esc_branch@example.com",
                "phone": "+91-9876500011",
                "password": "ValidPassword123",
                "branch_id": self.branch_hyd.id,
            },
        )
        self.assertEqual(branch_attempt.status_code, 403)

    def test_duplicate_email_and_phone_registration_return_409(self):
        self.client.post(
            "/api/auth/register",
            json={
                "full_name": "First User",
                "email": "dup@example.com",
                "phone": "+91-9000011111",
                "password": "ValidPassword123",
            },
        )

        dup_email = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "Second User",
                "email": "DUP@example.com",
                "phone": "+91-9000022222",
                "password": "ValidPassword123",
            },
        )
        self.assertEqual(dup_email.status_code, 409)

        dup_phone = self.client.post(
            "/api/auth/register",
            json={
                "full_name": "Third User",
                "email": "other@example.com",
                "phone": "+91-9000011111",
                "password": "ValidPassword123",
            },
        )
        self.assertEqual(dup_phone.status_code, 409)

    def test_login_claims_and_invalid_password_handling(self):
        manager = self._create_user(
            email="hyd.mgr@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword1",
            branch_id=self.branch_hyd.id,
        )

        bad_pw = self._login("hyd.mgr@hotelhgrand.in", "WrongPassword1")
        self.assertEqual(bad_pw.status_code, 401)
        self.assertEqual(bad_pw.get_json()["message"], "Invalid email or password.")

        unknown = self._login("nobody@hotelhgrand.in", "ManagerPassword1")
        self.assertEqual(unknown.status_code, 401)
        self.assertEqual(unknown.get_json()["message"], "Invalid email or password.")

        ok_resp = self._login("HYD.MGR@hotelhgrand.in", "ManagerPassword1")
        self.assertEqual(ok_resp.status_code, 200)
        body = ok_resp.get_json()
        self.assertIn("access_token", body)
        self.assertIn("refresh_token", body)
        self.assertNotIn("password_hash", body["user"])

        decoded = decode_token(body["access_token"])
        self.assertEqual(decoded["sub"], str(manager.id))
        self.assertEqual(decoded["role"], "branch_manager")
        self.assertEqual(decoded["branch_id"], self.branch_hyd.id)

        inactive = self._create_user(
            email="inactive@example.com",
            role="customer",
            password="CustomerPassword1",
            is_active=False,
        )
        self.assertIsNotNone(inactive.id)
        inactive_resp = self._login("inactive@example.com", "CustomerPassword1")
        self.assertEqual(inactive_resp.status_code, 403)

    def test_refresh_token_rotation_and_reuse_prevention(self):
        self._create_user(
            email="cust@example.com",
            role="customer",
            password="CustomerPassword1",
            phone="+91-9111122222",
        )
        login_data = self._login("cust@example.com", "CustomerPassword1").get_json()
        first_refresh = login_data["refresh_token"]

        refresh_resp_1 = self.client.post(
            "/api/auth/refresh",
            headers={"Authorization": f"Bearer {first_refresh}"},
        )
        self.assertEqual(refresh_resp_1.status_code, 200)
        rotated = refresh_resp_1.get_json()
        second_refresh = rotated["refresh_token"]
        self.assertNotEqual(first_refresh, second_refresh)

        # Reusing the first refresh token must be blocked
        reuse_resp = self.client.post(
            "/api/auth/refresh",
            headers={"Authorization": f"Bearer {first_refresh}"},
        )
        self.assertEqual(reuse_resp.status_code, 401)
        self.assertEqual(reuse_resp.get_json()["error"], "token_revoked")

        # Second refresh token still works once
        refresh_resp_2 = self.client.post(
            "/api/auth/refresh",
            headers={"Authorization": f"Bearer {second_refresh}"},
        )
        self.assertEqual(refresh_resp_2.status_code, 200)
        self.assertEqual(
            db.session.execute(db.select(db.func.count()).select_from(TokenBlocklist)).scalar_one(),
            2,
        )

    def test_logout_revokes_access_and_refresh_tokens_and_me_requires_jwt(self):
        unauth_me = self.client.get("/api/auth/me")
        self.assertEqual(unauth_me.status_code, 401)

        self._create_user(
            email="me@example.com",
            role="customer",
            password="CustomerPassword1",
            phone="+91-9333344444",
        )
        tokens = self._login("me@example.com", "CustomerPassword1").get_json()
        access_token = tokens["access_token"]
        refresh_token = tokens["refresh_token"]

        me_ok = self.client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        self.assertEqual(me_ok.status_code, 200)
        self.assertEqual(me_ok.get_json()["user"]["email"], "me@example.com")

        logout_resp = self.client.post(
            "/api/auth/logout",
            headers={"Authorization": f"Bearer {access_token}"},
            json={"refresh_token": refresh_token},
        )
        self.assertEqual(logout_resp.status_code, 200)

        me_after_logout = self.client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        self.assertEqual(me_after_logout.status_code, 401)
        self.assertEqual(me_after_logout.get_json()["error"], "token_revoked")

        refresh_after_logout = self.client.post(
            "/api/auth/refresh",
            headers={"Authorization": f"Bearer {refresh_token}"},
        )
        self.assertEqual(refresh_after_logout.status_code, 401)
        self.assertEqual(refresh_after_logout.get_json()["error"], "token_revoked")

    def test_cli_provisioning_commands_and_owner_only_manager_api(self):
        owner_cli = self.cli_runner.invoke(
            args=[
                "create-owner",
                "--full-name",
                "Founder Owner",
                "--email",
                "owner@hotelhgrand.in",
                "--password",
                "OwnerSecret!123",
            ]
        )
        self.assertEqual(owner_cli.exit_code, 0)

        mgr_cli = self.cli_runner.invoke(
            args=[
                "create-branch-manager",
                "--full-name",
                "BLR Manager",
                "--email",
                "blr.mgr@hotelhgrand.in",
                "--branch-code",
                "hgr-blr-01",
                "--password",
                "ManagerSecret!123",
            ]
        )
        self.assertEqual(mgr_cli.exit_code, 0)

        customer = self._create_user(
            email="cust2@example.com",
            role="customer",
            password="CustomerPassword1",
            phone="+91-9444455555",
        )
        self.assertIsNotNone(customer.id)

        # Unauthenticated provisioning rejected
        self.assertEqual(
            self.client.post("/api/auth/branch-managers", json={}).status_code,
            401,
        )

        # Customer and branch_manager rejected
        cust_token = self._login("cust2@example.com", "CustomerPassword1").get_json()["access_token"]
        self.assertEqual(
            self.client.post(
                "/api/auth/branch-managers",
                headers={"Authorization": f"Bearer {cust_token}"},
                json={
                    "full_name": "Unauthorized",
                    "email": "x@example.com",
                    "password": "ValidPassword123",
                    "branch_id": self.branch_hyd.id,
                },
            ).status_code,
            403,
        )

        mgr_token = self._login("blr.mgr@hotelhgrand.in", "ManagerSecret!123").get_json()["access_token"]
        self.assertEqual(
            self.client.post(
                "/api/auth/branch-managers",
                headers={"Authorization": f"Bearer {mgr_token}"},
                json={
                    "full_name": "Unauthorized",
                    "email": "y@example.com",
                    "password": "ValidPassword123",
                    "branch_id": self.branch_hyd.id,
                },
            ).status_code,
            403,
        )

        # Owner cannot create another owner through provisioning API
        owner_token = self._login("owner@hotelhgrand.in", "OwnerSecret!123").get_json()["access_token"]
        owner_attempt = self.client.post(
            "/api/auth/branch-managers",
            headers={"Authorization": f"Bearer {owner_token}"},
            json={
                "full_name": "Second Owner",
                "email": "owner2@hotelhgrand.in",
                "password": "ValidPassword123",
                "branch_id": self.branch_hyd.id,
                "role": "owner",
            },
        )
        self.assertEqual(owner_attempt.status_code, 403)

        # Owner can provision a branch_manager for an active branch
        created = self.client.post(
            "/api/auth/branch-managers",
            headers={"Authorization": f"Bearer {owner_token}"},
            json={
                "full_name": "HYD Manager",
                "email": "hyd.mgr@hotelhgrand.in",
                "phone": "+91-9555566666",
                "password": "HydManager!123",
                "branch_id": self.branch_hyd.id,
            },
        )
        self.assertEqual(created.status_code, 201)
        created_user = created.get_json()["user"]
        self.assertEqual(created_user["role"], "branch_manager")
        self.assertEqual(created_user["branch_id"], self.branch_hyd.id)
        self.assertNotIn("password_hash", created_user)


if __name__ == "__main__":
    unittest.main(verbosity=2)
