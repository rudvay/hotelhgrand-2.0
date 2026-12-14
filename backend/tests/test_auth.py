import sys
import unittest
from pathlib import Path
from unittest import mock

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

    def _login(self, email: str, password: str, expected_role: str | None = None):
        body = {"email": email, "password": password}
        if expected_role is not None:
            body["expected_role"] = expected_role
        return self.client.post("/api/auth/login", json=body)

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

    def test_passwordless_customer_login_fails_safely_without_verifying_null_hash(self):
        walk_in_customer = User(
            full_name="Walk In Guest",
            email="walkin.guest@example.com",
            phone="+91-9777711111",
            role="customer",
            branch_id=None,
            password_hash=None,
            is_active=True,
        )
        db.session.add(walk_in_customer)
        db.session.commit()

        with mock.patch("app.models.user.check_password_hash") as mock_verify:
            resp = self._login("walkin.guest@example.com", "SomeGuess123!")

        mock_verify.assert_not_called()
        self.assertEqual(resp.status_code, 401)
        body = resp.get_json()
        self.assertEqual(body["error"], "invalid_credentials")
        self.assertEqual(body["message"], "Invalid email or password.")
        self.assertNotIn("access_token", body)
        self.assertNotIn("refresh_token", body)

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

    def test_portal_login_enforces_expected_role_and_branch_assignment(self):
        owner = self._create_user(
            email="portal.owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        manager = self._create_user(
            email="portal.mgr@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch_hyd.id,
            phone="+91-40-40009901",
        )
        customer = self._create_user(
            email="portal.cust@example.com",
            role="customer",
            password="CustomerPassword!123",
            phone="+91-9888811122",
        )
        inactive_owner = self._create_user(
            email="inactive.owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
            is_active=False,
        )

        # Invalid expected_role values rejected cleanly with 400
        for bad_role in ("customer", "admin", "", 123):
            resp = self.client.post(
                "/api/auth/login",
                json={
                    "email": owner.email,
                    "password": "OwnerPassword!123",
                    "expected_role": bad_role,
                },
            )
            self.assertEqual(resp.status_code, 400)
            self.assertEqual(resp.get_json()["error"], "validation_error")

        # Unknown account / wrong password returns uniform 401 regardless of expected_role
        # (never exposes whether another role's account exists)
        unknown_owner_probe = self._login("nobody@hotelhgrand.in", "OwnerPassword!123", "owner")
        wrong_pw_mgr_probe = self._login(manager.email, "WrongPassword!999", "owner")
        self.assertEqual(unknown_owner_probe.status_code, 401)
        self.assertEqual(wrong_pw_mgr_probe.status_code, 401)
        self.assertEqual(unknown_owner_probe.get_json(), wrong_pw_mgr_probe.get_json())

        # Inactive owner still receives 403 account_inactive (before tokens)
        inactive_resp = self._login(inactive_owner.email, "OwnerPassword!123", "owner")
        self.assertEqual(inactive_resp.status_code, 403)
        self.assertEqual(inactive_resp.get_json()["error"], "account_inactive")
        self.assertNotIn("access_token", inactive_resp.get_json())

        # Owner logs in through owner portal
        owner_ok = self._login(owner.email, "OwnerPassword!123", "owner")
        self.assertEqual(owner_ok.status_code, 200)
        owner_body = owner_ok.get_json()
        self.assertEqual(owner_body["user"]["role"], "owner")
        self.assertIn("access_token", owner_body)
        self.assertIn("refresh_token", owner_body)

        # Manager logs in through manager portal
        mgr_ok = self._login(manager.email, "ManagerPassword!123", "branch_manager")
        self.assertEqual(mgr_ok.status_code, 200)
        mgr_body = mgr_ok.get_json()
        self.assertEqual(mgr_body["user"]["role"], "branch_manager")
        self.assertEqual(mgr_body["user"]["branch_id"], self.branch_hyd.id)
        self.assertIn("access_token", mgr_body)
        self.assertIn("refresh_token", mgr_body)

        # Wrong-role portal combinations return 403 and NEVER mint tokens
        mismatch_cases = [
            (customer.email, "CustomerPassword!123", "owner"),
            (customer.email, "CustomerPassword!123", "branch_manager"),
            (owner.email, "OwnerPassword!123", "branch_manager"),
            (manager.email, "ManagerPassword!123", "owner"),
        ]
        for email, pw, portal_role in mismatch_cases:
            resp = self._login(email, pw, portal_role)
            self.assertEqual(resp.status_code, 403, f"Expected 403 for {email} -> {portal_role}")
            body = resp.get_json()
            self.assertEqual(body["error"], "forbidden_role")
            self.assertNotIn("access_token", body)
            self.assertNotIn("refresh_token", body)

        # Branch manager without branch assignment is rejected with 403 and no tokens issued
        unassigned_mgr = User(
            full_name="Unassigned Manager",
            email="unassigned.mgr@hotelhgrand.in",
            role="branch_manager",
            branch_id=None,
            is_active=True,
        )
        unassigned_mgr.set_password("ManagerPassword!123")
        original_execute = db.session.execute

        def execute_with_unassigned(stmt, *args, **kwargs):
            compiled = str(stmt)
            if "FROM users" in compiled:
                return mock.Mock(scalar_one_or_none=lambda: unassigned_mgr)
            return original_execute(stmt, *args, **kwargs)

        with mock.patch.object(db.session, "execute", side_effect=execute_with_unassigned):
            for expected_role in ("branch_manager", None):
                unassigned_resp = self._login(
                    "unassigned.mgr@hotelhgrand.in",
                    "ManagerPassword!123",
                    expected_role,
                )
                self.assertEqual(unassigned_resp.status_code, 403)
                unassigned_body = unassigned_resp.get_json()
                self.assertEqual(unassigned_body["error"], "forbidden")
                self.assertNotIn("access_token", unassigned_body)
                self.assertNotIn("refresh_token", unassigned_body)

    def test_optional_nullable_phone_on_staff_provisioning_and_cli_country_option(self):
        owner = self._create_user(
            email="optphone.owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        owner_tok = self._login(owner.email, "OwnerPassword!123", "owner").get_json()["access_token"]

        # Two branch managers created with NULL/omitted phone both succeed cleanly under uq_users_phone_e164
        for idx in (1, 2):
            m_resp = self.client.post(
                "/api/auth/branch-managers",
                headers={"Authorization": f"Bearer {owner_tok}"},
                json={
                    "full_name": f"No Phone Mgr {idx}",
                    "email": f"nophone.mgr{idx}@hotelhgrand.in",
                    "password": "ManagerPassword!123",
                    "branch_id": self.branch_hyd.id,
                },
            )
            self.assertEqual(m_resp.status_code, 201)
            self.assertIsNone(m_resp.get_json()["user"]["phone"])

        # CLI accepts explicit --phone-country for unprefixed phone numbers
        runner = self.app.test_cli_runner()
        cli_res = runner.invoke(
            args=[
                "create-branch-manager",
                "--full-name",
                "CLI Country Mgr",
                "--email",
                "cli.country.mgr@hotelhgrand.in",
                "--branch-code",
                self.branch_hyd.code,
                "--phone",
                "9876543219",
                "--phone-country",
                "IN",
            ],
            input="StrongPassword!123\nStrongPassword!123\n",
        )
        self.assertEqual(cli_res.exit_code, 0, cli_res.output)
        cli_mgr = db.session.execute(
            db.select(User).where(User.email == "cli.country.mgr@hotelhgrand.in")
        ).scalar_one()
        self.assertEqual(cli_mgr.phone, "+919876543219")
        self.assertEqual(cli_mgr.phone_e164, "+919876543219")

    def test_formatted_091_ambiguity_detection_and_valid_international_phones(self):
        from app.auth.validators import (
            AMBIGUOUS_091_PHONE_ERROR,
            parse_legacy_phone_strict,
            validate_phone,
        )

        ambiguous_091_inputs = (
            "0919876543210",
            "091 98765 43210",
            "091-98765-43210",
            "091 (98765) 43210",
        )
        for raw_phone in ambiguous_091_inputs:
            for country in ("IN", None):
                val, err = validate_phone(raw_phone, phone_country=country)
                self.assertIsNone(val)
                self.assertEqual(err, AMBIGUOUS_091_PHONE_ERROR)

            legacy_val, legacy_reason = parse_legacy_phone_strict(raw_phone, default_region=None)
            self.assertIsNone(legacy_val)
            self.assertEqual(legacy_reason, "ambiguous_091")

            reg_resp = self.client.post(
                "/api/auth/register",
                json={
                    "full_name": "Ambiguous Guest",
                    "email": "ambig@example.com",
                    "phone": raw_phone,
                    "phone_country": "IN",
                    "password": "StrongPassword!123",
                },
            )
            self.assertEqual(reg_resp.status_code, 400)
            self.assertEqual(reg_resp.get_json()["error"], "validation_error")
            self.assertEqual(reg_resp.get_json()["message"], AMBIGUOUS_091_PHONE_ERROR)

        # Valid formatted international & explicit +91 numbers remain accepted
        self.assertEqual(validate_phone("+91 (98765) 43210"), ("+919876543210", None))
        self.assertEqual(validate_phone("415-555-0100", phone_country="US"), ("+14155550100", None))
        self.assertEqual(validate_phone("020 7946 0958", phone_country="GB"), ("+442079460958", None))

    def test_cli_provisioning_detects_canonical_and_formatted_legacy_phone_duplicates(self):
        # 1) Legacy formatted '+91 ...' record with phone_e164=None blocks canonical CLI create-owner & create-branch-manager
        legacy_customer = User(
            full_name="Legacy Formatted Customer",
            email="legacy.fmt@example.com",
            phone="+91 98765 43211",
            phone_e164=None,
            role="customer",
            branch_id=None,
            is_active=True,
        )
        db.session.add(legacy_customer)
        # Canonical customer with phone_e164 populated
        canonical_customer = User(
            full_name="Canonical Customer",
            email="canon.cust@example.com",
            phone="+919876543212",
            phone_e164="+919876543212",
            role="customer",
            branch_id=None,
            is_active=True,
        )
        db.session.add(canonical_customer)
        # Unprefixed historical record with phone_e164=None (must NOT trigger implicit IN match)
        unprefixed_legacy = User(
            full_name="Unprefixed Legacy",
            email="unprefixed.legacy@example.com",
            phone="9876543213",
            phone_e164=None,
            role="customer",
            branch_id=None,
            is_active=True,
        )
        db.session.add(unprefixed_legacy)
        db.session.commit()

        runner = self.app.test_cli_runner()

        # create-owner blocked on formatted legacy duplicate (+91 98765 43211) via local+country or +91
        dup_owner = runner.invoke(
            args=[
                "create-owner",
                "--full-name",
                "CLI Owner",
                "--email",
                "cli.dup.owner@hotelhgrand.in",
                "--phone",
                "9876543211",
                "--phone-country",
                "IN",
            ],
            input="StrongPassword!123\nStrongPassword!123\n",
        )
        self.assertNotEqual(dup_owner.exit_code, 0)
        self.assertIn("phone number already exists", dup_owner.output)

        # create-branch-manager blocked on canonical phone_e164 duplicate & formatted legacy duplicate
        dup_mgr_canon = runner.invoke(
            args=[
                "create-branch-manager",
                "--full-name",
                "CLI Dup Mgr 1",
                "--email",
                "cli.dup.mgr1@hotelhgrand.in",
                "--branch-code",
                self.branch_hyd.code,
                "--phone",
                "+91 98765 43212",
            ],
            input="StrongPassword!123\nStrongPassword!123\n",
        )
        self.assertNotEqual(dup_mgr_canon.exit_code, 0)
        self.assertIn("phone number already exists", dup_mgr_canon.output)

        dup_mgr_legacy = runner.invoke(
            args=[
                "create-branch-manager",
                "--full-name",
                "CLI Dup Mgr 2",
                "--email",
                "cli.dup.mgr2@hotelhgrand.in",
                "--branch-code",
                self.branch_hyd.code,
                "--phone",
                "+919876543211",
            ],
            input="StrongPassword!123\nStrongPassword!123\n",
        )
        self.assertNotEqual(dup_mgr_legacy.exit_code, 0)
        self.assertIn("phone number already exists", dup_mgr_legacy.output)

        # Unprefixed historical record is NOT implicitly assumed Indian; creating +919876543213 succeeds without merging
        ok_mgr = runner.invoke(
            args=[
                "create-branch-manager",
                "--full-name",
                "CLI Non-Implicit Mgr",
                "--email",
                "cli.ok.mgr@hotelhgrand.in",
                "--branch-code",
                self.branch_hyd.code,
                "--phone",
                "+919876543213",
            ],
            input="StrongPassword!123\nStrongPassword!123\n",
        )
        self.assertEqual(ok_mgr.exit_code, 0, ok_mgr.output)
        db.session.refresh(unprefixed_legacy)
        self.assertEqual(unprefixed_legacy.phone, "9876543213")
        self.assertIsNone(unprefixed_legacy.phone_e164)

        # Optional omitted phone continues working for CLI create-owner
        opt_owner = runner.invoke(
            args=[
                "create-owner",
                "--full-name",
                "CLI No Phone Owner",
                "--email",
                "cli.nophone.owner@hotelhgrand.in",
            ],
            input="StrongPassword!123\nStrongPassword!123\n",
        )
        self.assertEqual(opt_owner.exit_code, 0, opt_owner.output)
        stored_owner = db.session.execute(
            db.select(User).where(User.email == "cli.nophone.owner@hotelhgrand.in")
        ).scalar_one()
        self.assertIsNone(stored_owner.phone)
        self.assertIsNone(stored_owner.phone_e164)


if __name__ == "__main__":
    unittest.main(verbosity=2)
