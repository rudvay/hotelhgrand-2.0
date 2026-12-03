import sys
import unittest
from pathlib import Path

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


class TestCustomersAPI(unittest.TestCase):
    """Tests for Day 10 Phase 3 customer search and walk-in creation APIs."""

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

        self.owner = self._create_user("Srikanth Owner", "owner@hotelhgrand.in", "owner")
        self.hyd_mgr = self._create_user(
            "Hyd Manager",
            "hyd.mgr@hotelhgrand.in",
            "branch_manager",
            branch_id=self.branch_hyd.id,
            phone="+91-40-90001001",
        )
        self.blr_mgr = self._create_user(
            "Blr Manager",
            "blr.mgr@hotelhgrand.in",
            "branch_manager",
            branch_id=self.branch_blr.id,
            phone="+91-80-90002002",
        )

        self.cust_ananya = self._create_user(
            "Ananya Sharma",
            "ananya@example.com",
            "customer",
            phone="+91-9876500001",
        )
        self.cust_rohan = self._create_user(
            "Rohan Verma",
            "rohan.v@example.com",
            "customer",
            phone="+91-9876500002",
        )
        self.cust_kavya = self._create_user(
            "Kavya Nair",
            "kavya@example.com",
            "customer",
            phone="+91-9123456789",
        )
        self.cust_inactive = self._create_user(
            "Inactive Guest",
            "inactive@example.com",
            "customer",
            phone="+91-9000000999",
            is_active=False,
        )
        db.session.commit()

        self.owner_tok = self._login("owner@hotelhgrand.in")
        self.hyd_tok = self._login("hyd.mgr@hotelhgrand.in")
        self.blr_tok = self._login("blr.mgr@hotelhgrand.in")
        self.cust_tok = self._login("ananya@example.com")

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _create_user(
        self,
        full_name: str,
        email: str,
        role: str,
        *,
        branch_id: int | None = None,
        phone: str | None = None,
        is_active: bool = True,
    ) -> User:
        user = User(
            full_name=full_name,
            email=email,
            phone=phone,
            role=role,
            branch_id=branch_id,
            is_active=is_active,
        )
        user.set_password("StrongPass123!")
        db.session.add(user)
        db.session.flush()
        return user

    def _login(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": "StrongPass123!"},
        )
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()["access_token"]

    def _auth(self, token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    def test_customer_endpoints_require_staff_authorization(self):
        # Unauthenticated
        self.assertEqual(self.client.get("/api/customers").status_code, 401)
        self.assertEqual(self.client.post("/api/customers", json={}).status_code, 401)

        # Customer role forbidden
        self.assertEqual(
            self.client.get("/api/customers", headers=self._auth(self.cust_tok)).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/customers",
                headers=self._auth(self.cust_tok),
                json={
                    "full_name": "Unauthorized Attempt",
                    "email": "unauth@example.com",
                    "phone": "+91-9888877777",
                },
            ).status_code,
            403,
        )

    def test_search_customers_by_name_email_phone_pagination_and_privacy(self):
        # Global customer list excludes owner, managers, and inactive customer accounts
        list_resp = self.client.get("/api/customers", headers=self._auth(self.hyd_tok))
        self.assertEqual(list_resp.status_code, 200)
        body = list_resp.get_json()
        emails = {c["email"] for c in body["customers"]}
        self.assertEqual(
            emails,
            {"ananya@example.com", "rohan.v@example.com", "kavya@example.com"},
        )
        self.assertNotIn("owner@hotelhgrand.in", emails)
        self.assertNotIn("hyd.mgr@hotelhgrand.in", emails)
        self.assertNotIn("inactive@example.com", emails)

        # Verify privacy: no password hashes or internal auth fields
        for cust in body["customers"]:
            self.assertEqual(
                set(cust.keys()),
                {"id", "full_name", "email", "phone", "is_active", "created_at"},
            )
            self.assertNotIn("password_hash", cust)
            self.assertNotIn("password", cust)
            self.assertNotIn("role", cust)
            self.assertNotIn("branch_id", cust)

        # Search by name (case-insensitive)
        by_name = self.client.get(
            "/api/customers?q=sharma",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(by_name.status_code, 200)
        self.assertEqual([c["email"] for c in by_name.get_json()["customers"]], ["ananya@example.com"])

        # Search by email
        by_email = self.client.get(
            "/api/customers?q=rohan.v@",
            headers=self._auth(self.blr_tok),
        )
        self.assertEqual(by_email.status_code, 200)
        self.assertEqual([c["email"] for c in by_email.get_json()["customers"]], ["rohan.v@example.com"])

        # Search by phone
        by_phone = self.client.get(
            "/api/customers?q=912345",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(by_phone.status_code, 200)
        self.assertEqual([c["email"] for c in by_phone.get_json()["customers"]], ["kavya@example.com"])

        # SQL LIKE wildcard characters are treated literally (do not match everyone)
        wildcard = self.client.get(
            "/api/customers?q=%25",
            headers=self._auth(self.hyd_tok),
        )
        self.assertEqual(wildcard.status_code, 200)
        self.assertEqual(wildcard.get_json()["customers"], [])

        # Pagination: page=1, limit=2 and page=2, limit=2
        p1 = self.client.get(
            "/api/customers?page=1&limit=2",
            headers=self._auth(self.owner_tok),
        ).get_json()
        self.assertEqual(len(p1["customers"]), 2)
        self.assertEqual(
            p1["pagination"],
            {
                "page": 1,
                "limit": 2,
                "total": 3,
                "total_pages": 2,
                "has_next": True,
                "has_prev": False,
            },
        )
        p2 = self.client.get(
            "/api/customers?page=2&limit=2",
            headers=self._auth(self.owner_tok),
        ).get_json()
        self.assertEqual(len(p2["customers"]), 1)
        self.assertFalse(p2["pagination"]["has_next"])
        self.assertTrue(p2["pagination"]["has_prev"])

        # Invalid pagination / query params rejected with 400
        for bad_qs in (
            "page=0",
            "page=abc",
            "limit=0",
            "limit=101",
            f"q={'x' * 121}",
        ):
            bad_resp = self.client.get(
                f"/api/customers?{bad_qs}",
                headers=self._auth(self.owner_tok),
            )
            self.assertEqual(bad_resp.status_code, 400, f"Expected 400 for {bad_qs}")

    def test_create_walk_in_customer_validation_duplicates_and_escalation_blocked(self):
        # Valid creation by branch_manager supplying password
        create_resp = self.client.post(
            "/api/customers",
            headers=self._auth(self.hyd_tok),
            json={
                "full_name": "Walkin Vikram",
                "email": "VIKRAM.WALKIN@Example.com",
                "phone": "+91-9811122233",
                "password": "StrongPass123!",
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        body = create_resp.get_json()
        cust_payload = body["customer"]
        self.assertEqual(cust_payload["full_name"], "Walkin Vikram")
        self.assertEqual(cust_payload["email"], "vikram.walkin@example.com")
        self.assertEqual(cust_payload["phone"], "+91-9811122233")
        self.assertTrue(cust_payload["is_active"])
        self.assertNotIn("password", cust_payload)
        self.assertNotIn("password_hash", cust_payload)
        self.assertNotIn("role", cust_payload)
        self.assertNotIn("branch_id", cust_payload)

        # DB row forces role='customer', branch_id=None, and hashes supplied password
        db_user = db.session.get(User, cust_payload["id"])
        self.assertEqual(db_user.role, "customer")
        self.assertIsNone(db_user.branch_id)
        self.assertTrue(db_user.is_active)
        self.assertTrue(db_user.password_hash)
        self.assertTrue(db_user.check_password("StrongPass123!"))
        self.assertFalse(db_user.check_password("WrongPass123!"))

        # New customer can log in through /api/auth/login
        login_resp = self.client.post(
            "/api/auth/login",
            json={"email": "vikram.walkin@example.com", "password": "StrongPass123!"},
        )
        self.assertEqual(login_resp.status_code, 200)
        self.assertIn("access_token", login_resp.get_json())

        # Duplicate email (case-insensitive) and duplicate phone return 409
        dup_email = self.client.post(
            "/api/customers",
            headers=self._auth(self.owner_tok),
            json={
                "full_name": "Duplicate Email",
                "email": "vikram.walkin@example.com",
                "phone": "+91-9811199999",
                "password": "StrongPass123!",
            },
        )
        self.assertEqual(dup_email.status_code, 409)

        dup_phone = self.client.post(
            "/api/customers",
            headers=self._auth(self.owner_tok),
            json={
                "full_name": "Duplicate Phone",
                "email": "unique@example.com",
                "phone": "+91-9811122233",
                "password": "StrongPass123!",
            },
        )
        self.assertEqual(dup_phone.status_code, 409)

        # Role escalation and branch assignment rejected with 403
        for role_attempt in ("owner", "branch_manager", "admin"):
            esc_resp = self.client.post(
                "/api/customers",
                headers=self._auth(self.hyd_tok),
                json={
                    "full_name": "Escalation Attempt",
                    "email": "esc@example.com",
                    "phone": "+91-9822233344",
                    "password": "StrongPass123!",
                    "role": role_attempt,
                },
            )
            self.assertEqual(esc_resp.status_code, 403)

        branch_esc = self.client.post(
            "/api/customers",
            headers=self._auth(self.hyd_tok),
            json={
                "full_name": "Branch Escalation",
                "email": "besc@example.com",
                "phone": "+91-9822233345",
                "password": "StrongPass123!",
                "branch_id": self.branch_hyd.id,
            },
        )
        self.assertEqual(branch_esc.status_code, 403)

        # Missing password rejected with 400 and does not create a customer record
        for idx, missing_pw_payload in enumerate(
            (
                {
                    "full_name": "Missing Password",
                    "email": "missingpw1@example.com",
                    "phone": "+91-9833300001",
                },
                {
                    "full_name": "Null Password",
                    "email": "missingpw2@example.com",
                    "phone": "+91-9833300002",
                    "password": None,
                },
                {
                    "full_name": "Empty Password",
                    "email": "missingpw3@example.com",
                    "phone": "+91-9833300003",
                    "password": "",
                },
            ),
            start=1,
        ):
            miss_resp = self.client.post(
                "/api/customers",
                headers=self._auth(self.hyd_tok),
                json=missing_pw_payload,
            )
            self.assertEqual(miss_resp.status_code, 400)
            self.assertEqual(miss_resp.get_json()["error"], "validation_error")
            self.assertIsNone(
                db.session.execute(
                    db.select(User).where(User.email == f"missingpw{idx}@example.com")
                ).scalar_one_or_none()
            )

        # Invalid fields rejected with 400 and do not create a customer record
        for idx, bad_payload in enumerate(
            (
                {
                    "full_name": "",
                    "email": "invalid1@b.com",
                    "phone": "+91-9876543210",
                    "password": "StrongPass123!",
                },
                {
                    "full_name": "Valid",
                    "email": "not-an-email",
                    "phone": "+91-9876543211",
                    "password": "StrongPass123!",
                },
                {
                    "full_name": "Valid",
                    "email": "invalid3@b.com",
                    "phone": "",
                    "password": "StrongPass123!",
                },
                {
                    "full_name": "Valid",
                    "email": "invalid4@b.com",
                    "phone": "12",
                    "password": "StrongPass123!",
                },
                {
                    "full_name": "Valid",
                    "email": "invalid5@b.com",
                    "phone": "+91-9876543215",
                    "password": "short",
                },
            ),
            start=1,
        ):
            bad_resp = self.client.post(
                "/api/customers",
                headers=self._auth(self.hyd_tok),
                json=bad_payload,
            )
            self.assertEqual(bad_resp.status_code, 400)
            self.assertEqual(bad_resp.get_json()["error"], "validation_error")
            self.assertIsNone(
                db.session.execute(
                    db.select(User).where(User.email == f"invalid{idx}@b.com")
                ).scalar_one_or_none()
            )


if __name__ == "__main__":
    unittest.main()
