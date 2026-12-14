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
from app.models import Branch, Room, RoomCategory, TokenBlocklist, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestBranchManagerManagement(unittest.TestCase):
    """Tests for Owner-only Staff & Branch Manager management APIs and security boundaries."""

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

        self.branch_1 = Branch(
            name="HotelHGrand Vanasthalipuram",
            code="HGR-HYD-01",
            address="Plot 42, Vanasthalipuram",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001001",
            is_active=True,
        )
        self.branch_2 = Branch(
            name="HotelHGrand LB Nagar",
            code="HGR-HYD-02",
            address="12 Ring Road, LB Nagar",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001002",
            is_active=True,
        )
        self.branch_3 = Branch(
            name="HotelHGrand Dilsukhnagar",
            code="HGR-HYD-03",
            address="88 Main Road, Dilsukhnagar",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001003",
            is_active=True,
        )
        self.branch_4 = Branch(
            name="HotelHGrand Kothapet",
            code="HGR-HYD-04",
            address="19 Victoria Road, Kothapet",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001004",
            is_active=True,
        )
        self.inactive_branch = Branch(
            name="HotelHGrand Legacy Closed",
            code="HGR-OLD-99",
            address="Old Road",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40009999",
            is_active=False,
        )
        db.session.add_all(
            [self.branch_1, self.branch_2, self.branch_3, self.branch_4, self.inactive_branch]
        )
        db.session.flush()

        # Seed room categories & rooms in branch 1 and branch 2 to test branch-scoped RBAC
        cat_1 = RoomCategory(
            branch_id=self.branch_1.id,
            name="Standard",
            max_occupancy=2,
            min_booking_hours=2,
            base_hourly_rate=500,
            base_full_day_rate=2500,
        )
        cat_2 = RoomCategory(
            branch_id=self.branch_2.id,
            name="Standard",
            max_occupancy=2,
            min_booking_hours=2,
            base_hourly_rate=600,
            base_full_day_rate=3000,
        )
        db.session.add_all([cat_1, cat_2])
        db.session.flush()

        db.session.add_all(
            [
                Room(
                    branch_id=self.branch_1.id,
                    category_id=cat_1.id,
                    room_number="101",
                    floor=1,
                    status="available",
                    is_active=True,
                ),
                Room(
                    branch_id=self.branch_2.id,
                    category_id=cat_2.id,
                    room_number="201",
                    floor=2,
                    status="available",
                    is_active=True,
                ),
            ]
        )

        self.owner = self._create_user(
            full_name="Srikanth Owner",
            email="owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        self.other_owner = self._create_user(
            full_name="Co Owner",
            email="coowner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        self.mgr_1 = self._create_user(
            full_name="Ananya Rao",
            email="ananya.mgr@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch_1.id,
            phone="+91-9000000001",
        )
        self.mgr_2 = self._create_user(
            full_name="Vikram Reddy",
            email="vikram.mgr@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch_2.id,
            phone="+91-9000000002",
        )
        self.customer = self._create_user(
            full_name="Guest Customer",
            email="guest@example.com",
            role="customer",
            password="CustomerPassword!123",
            phone="+91-9000000099",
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
        user.set_password(password)
        db.session.add(user)
        db.session.flush()
        return user

    def _login(self, email: str, password: str) -> dict:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": password},
        )
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()

    def _auth_header(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def test_owner_can_list_and_view_branch_managers(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123")
        headers = self._auth_header(owner_tokens["access_token"])

        list_resp = self.client.get("/api/auth/branch-managers", headers=headers)
        self.assertEqual(list_resp.status_code, 200)
        managers = list_resp.get_json()["branch_managers"]
        self.assertEqual(len(managers), 2)
        self.assertEqual([m["email"] for m in managers], [
            "ananya.mgr@hotelhgrand.in",
            "vikram.mgr@hotelhgrand.in",
        ])
        for mgr in managers:
            self.assertEqual(mgr["role"], "branch_manager")
            self.assertNotIn("password_hash", mgr)
            self.assertNotIn("password", mgr)
            self.assertIsNotNone(mgr["branch"])
            self.assertIn("code", mgr["branch"])

        # Filter by branch_id and q
        filtered_resp = self.client.get(
            f"/api/auth/branch-managers?branch_id={self.branch_2.id}&q=Vikram",
            headers=headers,
        )
        self.assertEqual(filtered_resp.status_code, 200)
        filtered = filtered_resp.get_json()["branch_managers"]
        self.assertEqual(len(filtered), 1)
        self.assertEqual(filtered[0]["id"], self.mgr_2.id)

        # View individual manager details
        detail_resp = self.client.get(
            f"/api/auth/branch-managers/{self.mgr_1.id}",
            headers=headers,
        )
        self.assertEqual(detail_resp.status_code, 200)
        detail = detail_resp.get_json()["branch_manager"]
        self.assertEqual(detail["id"], self.mgr_1.id)
        self.assertEqual(detail["full_name"], "Ananya Rao")
        self.assertEqual(detail["branch"]["id"], self.branch_1.id)
        self.assertNotIn("password_hash", detail)

        # Non-existent or customer ID returns 404
        self.assertEqual(
            self.client.get("/api/auth/branch-managers/999999", headers=headers).status_code,
            404,
        )
        self.assertEqual(
            self.client.get(
                f"/api/auth/branch-managers/{self.customer.id}",
                headers=headers,
            ).status_code,
            404,
        )

    def test_owner_can_create_branch_manager_with_branch_summary(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123")
        headers = self._auth_header(owner_tokens["access_token"])

        resp = self.client.post(
            "/api/auth/branch-managers",
            headers=headers,
            json={
                "full_name": "  Karthik Varma  ",
                "email": "  KARTHIK.MGR@HotelHGrand.in ",
                "phone": "+91-9000000003",
                "password": "ManagerSecret!123",
                "branch_id": self.branch_3.id,
            },
        )
        self.assertEqual(resp.status_code, 201)
        user_data = resp.get_json()["user"]
        self.assertEqual(user_data["full_name"], "Karthik Varma")
        self.assertEqual(user_data["email"], "karthik.mgr@hotelhgrand.in")
        self.assertEqual(user_data["role"], "branch_manager")
        self.assertEqual(user_data["branch_id"], self.branch_3.id)
        self.assertEqual(user_data["branch"]["code"], "HGR-HYD-03")
        self.assertTrue(user_data["is_active"])
        self.assertNotIn("password_hash", user_data)

        # Created manager can log in through branch_manager portal
        login_resp = self.client.post(
            "/api/auth/login",
            json={
                "email": "karthik.mgr@hotelhgrand.in",
                "password": "ManagerSecret!123",
                "expected_role": "branch_manager",
            },
        )
        self.assertEqual(login_resp.status_code, 200)

        # Duplicate email returns 409
        dup_resp = self.client.post(
            "/api/auth/branch-managers",
            headers=headers,
            json={
                "full_name": "Duplicate",
                "email": "karthik.mgr@hotelhgrand.in",
                "password": "ManagerSecret!123",
                "branch_id": self.branch_4.id,
            },
        )
        self.assertEqual(dup_resp.status_code, 409)

    def test_owner_can_update_manager_details_and_reassign_branch(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123")
        headers = self._auth_header(owner_tokens["access_token"])

        # Manager 1 logs in while assigned to branch 1
        mgr_tokens = self._login("ananya.mgr@hotelhgrand.in", "ManagerPassword!123")
        mgr_headers = self._auth_header(mgr_tokens["access_token"])
        self.assertEqual(
            self.client.get(f"/api/rooms?branch_id={self.branch_1.id}", headers=mgr_headers).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(f"/api/rooms?branch_id={self.branch_2.id}", headers=mgr_headers).status_code,
            403,
        )

        # Owner updates name, email, and reassigns branch 1 -> branch 2
        update_resp = self.client.patch(
            f"/api/auth/branch-managers/{self.mgr_1.id}",
            headers=headers,
            json={
                "full_name": "Ananya Sharma",
                "email": "ANANYA.SHARMA@hotelhgrand.in",
                "branch_id": self.branch_2.id,
            },
        )
        self.assertEqual(update_resp.status_code, 200)
        updated = update_resp.get_json()["branch_manager"]
        self.assertEqual(updated["full_name"], "Ananya Sharma")
        self.assertEqual(updated["email"], "ananya.sharma@hotelhgrand.in")
        self.assertEqual(updated["branch_id"], self.branch_2.id)
        self.assertEqual(updated["branch"]["code"], "HGR-HYD-02")
        self.assertNotIn("password_hash", updated)

        # Token version invalidates pre-reassignment access & refresh tokens immediately
        stale_branch1 = self.client.get(
            f"/api/rooms?branch_id={self.branch_1.id}", headers=mgr_headers
        )
        self.assertEqual(stale_branch1.status_code, 401)
        self.assertEqual(stale_branch1.get_json()["error"], "token_revoked")

        stale_branch2 = self.client.get(
            f"/api/rooms?branch_id={self.branch_2.id}", headers=mgr_headers
        )
        self.assertEqual(stale_branch2.status_code, 401)
        self.assertEqual(stale_branch2.get_json()["error"], "token_revoked")

        stale_refresh = self.client.post(
            "/api/auth/refresh",
            headers=self._auth_header(mgr_tokens["refresh_token"]),
        )
        self.assertEqual(stale_refresh.status_code, 401)
        self.assertEqual(stale_refresh.get_json()["error"], "token_revoked")

        # Re-login mints tokens scoped to reassigned branch_2
        relogin_tokens = self._login("ananya.sharma@hotelhgrand.in", "ManagerPassword!123")
        relogin_headers = self._auth_header(relogin_tokens["access_token"])
        self.assertEqual(decode_token(relogin_tokens["access_token"])["branch_id"], self.branch_2.id)
        self.assertEqual(
            self.client.get(f"/api/rooms?branch_id={self.branch_1.id}", headers=relogin_headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/rooms?branch_id={self.branch_2.id}", headers=relogin_headers).status_code,
            200,
        )

        # Updating email to another existing user's email returns 409
        collision_resp = self.client.patch(
            f"/api/auth/branch-managers/{self.mgr_1.id}",
            headers=headers,
            json={"email": "vikram.mgr@hotelhgrand.in"},
        )
        self.assertEqual(collision_resp.status_code, 409)

        # Role change attempt is rejected with 403
        role_resp = self.client.patch(
            f"/api/auth/branch-managers/{self.mgr_1.id}",
            headers=headers,
            json={"role": "owner", "full_name": "Escalated"},
        )
        self.assertEqual(role_resp.status_code, 403)

    def test_owner_can_activate_deactivate_manager_and_deactivated_access_is_rejected(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123")
        owner_headers = self._auth_header(owner_tokens["access_token"])

        mgr_tokens = self._login("ananya.mgr@hotelhgrand.in", "ManagerPassword!123")
        mgr_access = mgr_tokens["access_token"]
        mgr_refresh = mgr_tokens["refresh_token"]

        # Active manager can access protected endpoints
        self.assertEqual(
            self.client.get("/api/auth/me", headers=self._auth_header(mgr_access)).status_code,
            200,
        )

        # Owner deactivates manager
        deact_resp = self.client.patch(
            f"/api/auth/branch-managers/{self.mgr_1.id}/status",
            headers=owner_headers,
            json={"is_active": False},
        )
        self.assertEqual(deact_resp.status_code, 200)
        deact_data = deact_resp.get_json()["branch_manager"]
        self.assertFalse(deact_data["is_active"])

        # Deactivated manager cannot access protected APIs with existing access token
        me_after = self.client.get("/api/auth/me", headers=self._auth_header(mgr_access))
        self.assertEqual(me_after.status_code, 403)
        self.assertEqual(me_after.get_json()["error"], "account_inactive")

        rooms_after = self.client.get(
            f"/api/rooms?branch_id={self.branch_1.id}",
            headers=self._auth_header(mgr_access),
        )
        self.assertEqual(rooms_after.status_code, 403)
        self.assertEqual(rooms_after.get_json()["error"], "account_inactive")

        # Deactivated manager refresh token CANNOT restore access
        refresh_after = self.client.post(
            "/api/auth/refresh",
            headers=self._auth_header(mgr_refresh),
        )
        self.assertEqual(refresh_after.status_code, 403)
        self.assertEqual(refresh_after.get_json()["error"], "account_inactive")
        self.assertNotIn("access_token", refresh_after.get_json())
        self.assertNotIn("refresh_token", refresh_after.get_json())

        # Deactivated manager cannot log in again
        login_after = self.client.post(
            "/api/auth/login",
            json={"email": "ananya.mgr@hotelhgrand.in", "password": "ManagerPassword!123"},
        )
        self.assertEqual(login_after.status_code, 403)
        self.assertEqual(login_after.get_json()["error"], "account_inactive")

        # Owner re-activates manager
        act_resp = self.client.patch(
            f"/api/auth/branch-managers/{self.mgr_1.id}/status",
            headers=owner_headers,
            json={"is_active": True},
        )
        self.assertEqual(act_resp.status_code, 200)
        self.assertTrue(act_resp.get_json()["branch_manager"]["is_active"])

        # Re-activated manager can log in and use token blocklist/logout normally
        relogin = self._login("ananya.mgr@hotelhgrand.in", "ManagerPassword!123")
        logout_resp = self.client.post(
            "/api/auth/logout",
            headers=self._auth_header(relogin["access_token"]),
            json={"refresh_token": relogin["refresh_token"]},
        )
        self.assertEqual(logout_resp.status_code, 200)
        self.assertEqual(
            db.session.execute(db.select(db.func.count()).select_from(TokenBlocklist)).scalar_one(),
            2,
        )
        self.assertEqual(
            self.client.get(
                "/api/auth/me",
                headers=self._auth_header(relogin["access_token"]),
            ).status_code,
            401,
        )

    def test_owner_cannot_remove_own_or_other_owner_access(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123")
        headers = self._auth_header(owner_tokens["access_token"])

        for target_id in (self.owner.id, self.other_owner.id):
            self.assertEqual(
                self.client.get(f"/api/auth/branch-managers/{target_id}", headers=headers).status_code,
                403,
            )
            self.assertEqual(
                self.client.patch(
                    f"/api/auth/branch-managers/{target_id}",
                    headers=headers,
                    json={"full_name": "Tamper"},
                ).status_code,
                403,
            )
            self.assertEqual(
                self.client.patch(
                    f"/api/auth/branch-managers/{target_id}/status",
                    headers=headers,
                    json={"is_active": False},
                ).status_code,
                403,
            )

        db.session.refresh(self.owner)
        db.session.refresh(self.other_owner)
        self.assertTrue(self.owner.is_active)
        self.assertEqual(self.owner.role, "owner")
        self.assertTrue(self.other_owner.is_active)
        self.assertEqual(self.other_owner.role, "owner")

    def test_branch_manager_and_customer_cannot_access_management_apis(self):
        mgr_tokens = self._login("ananya.mgr@hotelhgrand.in", "ManagerPassword!123")
        cust_tokens = self._login("guest@example.com", "CustomerPassword!123")

        for token in (mgr_tokens["access_token"], cust_tokens["access_token"]):
            headers = self._auth_header(token)
            self.assertEqual(
                self.client.get("/api/auth/branch-managers", headers=headers).status_code,
                403,
            )
            self.assertEqual(
                self.client.get(
                    f"/api/auth/branch-managers/{self.mgr_2.id}",
                    headers=headers,
                ).status_code,
                403,
            )
            self.assertEqual(
                self.client.post(
                    "/api/auth/branch-managers",
                    headers=headers,
                    json={
                        "full_name": "Unauthorized",
                        "email": "unauth@hotelhgrand.in",
                        "password": "ManagerPassword!123",
                        "branch_id": self.branch_1.id,
                    },
                ).status_code,
                403,
            )
            self.assertEqual(
                self.client.patch(
                    f"/api/auth/branch-managers/{self.mgr_2.id}",
                    headers=headers,
                    json={"full_name": "Hijack"},
                ).status_code,
                403,
            )
            self.assertEqual(
                self.client.patch(
                    f"/api/auth/branch-managers/{self.mgr_2.id}/status",
                    headers=headers,
                    json={"is_active": False},
                ).status_code,
                403,
            )

        # Unauthenticated calls return 401
        self.assertEqual(self.client.get("/api/auth/branch-managers").status_code, 401)
        self.assertEqual(
            self.client.patch(
                f"/api/auth/branch-managers/{self.mgr_1.id}/status",
                json={"is_active": False},
            ).status_code,
            401,
        )

    def test_invalid_branch_assignments_are_rejected(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123")
        headers = self._auth_header(owner_tokens["access_token"])

        invalid_branch_cases = [
            (None, 400),
            ("", 400),
            (True, 400),
            (0, 400),
            (-1, 400),
            ("abc", 400),
            (999999, 404),
            (self.inactive_branch.id, 400),
        ]

        for bad_branch_id, expected_status in invalid_branch_cases:
            create_resp = self.client.post(
                "/api/auth/branch-managers",
                headers=headers,
                json={
                    "full_name": "Invalid Branch Mgr",
                    "email": "badbranch@hotelhgrand.in",
                    "password": "ManagerPassword!123",
                    "branch_id": bad_branch_id,
                },
            )
            self.assertEqual(
                create_resp.status_code,
                expected_status,
                f"Expected {expected_status} on create for branch_id={bad_branch_id!r}, got {create_resp.status_code}",
            )

            update_resp = self.client.patch(
                f"/api/auth/branch-managers/{self.mgr_1.id}",
                headers=headers,
                json={"branch_id": bad_branch_id},
            )
            self.assertEqual(
                update_resp.status_code,
                expected_status,
                f"Expected {expected_status} on update for branch_id={bad_branch_id!r}, got {update_resp.status_code}",
            )

        db.session.refresh(self.mgr_1)
        self.assertEqual(self.mgr_1.branch_id, self.branch_1.id)

    def test_list_branch_managers_search_matches_canonical_and_formatted_phones(self):
        owner_tokens = self._login("owner@hotelhgrand.in", "OwnerPassword!123")
        headers = self._auth_header(owner_tokens["access_token"])

        # Create canonical phone_e164 manager with explicit country
        create_resp = self.client.post(
            "/api/auth/branch-managers",
            headers=headers,
            json={
                "full_name": "Karthik Nair",
                "email": "karthik.mgr@hotelhgrand.in",
                "phone": "9876543210",
                "phone_country": "IN",
                "password": "ManagerPassword!123",
                "branch_id": self.branch_3.id,
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        canon_mgr_id = create_resp.get_json()["user"]["id"]

        # Canonical manager found via E.164, unprefixed 10-digit IN, and formatted '+91 ...' search terms
        for query in ("+919876543210", "9876543210", "+91 98765 43210"):
            resp = self.client.get(
                "/api/auth/branch-managers",
                query_string={"q": query},
                headers=headers,
            )
            self.assertEqual(resp.status_code, 200)
            ids = [m["id"] for m in resp.get_json()["branch_managers"]]
            self.assertEqual(ids, [canon_mgr_id], f"Expected canonical match for q={query!r}")

        # Legacy unbackfilled formatted '+91-9000000001' manager found via canonical/local/formatted search
        for query in ("+919000000001", "9000000001", "+91 90000 00001"):
            resp = self.client.get(
                "/api/auth/branch-managers",
                query_string={"q": query},
                headers=headers,
            )
            self.assertEqual(resp.status_code, 200)
            ids = [m["id"] for m in resp.get_json()["branch_managers"]]
            self.assertEqual(ids, [self.mgr_1.id], f"Expected legacy match for q={query!r}")

        # Branch filter + phone search & name search continue working together cleanly
        branch_mismatch = self.client.get(
            "/api/auth/branch-managers",
            query_string={"branch_id": self.branch_1.id, "q": "9876543210"},
            headers=headers,
        )
        self.assertEqual(branch_mismatch.status_code, 200)
        self.assertEqual(branch_mismatch.get_json()["branch_managers"], [])

        name_match = self.client.get(
            "/api/auth/branch-managers",
            query_string={"branch_id": self.branch_3.id, "q": "Karthik"},
            headers=headers,
        )
        self.assertEqual(name_match.status_code, 200)
        self.assertEqual([m["id"] for m in name_match.get_json()["branch_managers"]], [canon_mgr_id])

        # RBAC remains strictly Owner-only
        mgr_tokens = self._login("ananya.mgr@hotelhgrand.in", "ManagerPassword!123")
        denied = self.client.get(
            "/api/auth/branch-managers",
            query_string={"q": "9876543210"},
            headers=self._auth_header(mgr_tokens["access_token"]),
        )
        self.assertEqual(denied.status_code, 403)


if __name__ == "__main__":
    unittest.main(verbosity=2)
