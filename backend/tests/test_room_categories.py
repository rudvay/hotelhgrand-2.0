import sys
import unittest
from decimal import Decimal
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Branch, Room, RoomCategory, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestRoomCategoriesAPI(unittest.TestCase):
    """Isolated tests for room category CRUD, RBAC, validation, and delete guards."""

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
        self.branch_inactive = Branch(
            name="HotelHGrand Inactive",
            code="HGR-OFF-01",
            address="Closed Road",
            city="Pune",
            state="Maharashtra",
            country="India",
            phone="+91-20-40009999",
            is_active=False,
        )
        db.session.add_all([self.branch_hyd, self.branch_blr, self.branch_inactive])
        db.session.flush()

        self.owner = self._create_user("owner@hotelhgrand.in", "owner")
        self.hyd_mgr = self._create_user("hyd@hotelhgrand.in", "branch_manager", self.branch_hyd.id)
        self.blr_mgr = self._create_user("blr@hotelhgrand.in", "branch_manager", self.branch_blr.id)
        self.customer = self._create_user("cust@example.com", "customer")
        db.session.commit()

        self.owner_token = self._login("owner@hotelhgrand.in")
        self.hyd_token = self._login("hyd@hotelhgrand.in")
        self.blr_token = self._login("blr@hotelhgrand.in")
        self.cust_token = self._login("cust@example.com")

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _create_user(self, email: str, role: str, branch_id=None) -> User:
        user = User(
            full_name=email.split("@")[0],
            email=email,
            role=role,
            branch_id=branch_id,
            is_active=True,
        )
        user.set_password("StrongPassword!1")
        db.session.add(user)
        db.session.flush()
        return user

    def _login(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": "StrongPassword!1"},
        )
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()["access_token"]

    def _auth(self, token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    def test_unauthenticated_and_customer_are_denied(self):
        self.assertEqual(self.client.get("/api/room-categories").status_code, 401)
        self.assertEqual(
            self.client.get("/api/room-categories", headers=self._auth(self.cust_token)).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/room-categories",
                headers=self._auth(self.cust_token),
                json={
                    "branch_id": self.branch_hyd.id,
                    "name": "Deluxe",
                    "base_hourly_rate": 500,
                    "base_full_day_rate": 3000,
                },
            ).status_code,
            403,
        )

    def test_owner_crud_across_branches(self):
        create_hyd = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "Deluxe",
                "description": "Spacious deluxe room",
                "base_hourly_rate": 650.50,
                "base_full_day_rate": 4200,
                "max_occupancy": 3,
                "min_booking_hours": 2,
            },
        )
        self.assertEqual(create_hyd.status_code, 201)
        hyd_cat = create_hyd.get_json()["room_category"]
        self.assertEqual(hyd_cat["branch_id"], self.branch_hyd.id)
        self.assertEqual(hyd_cat["base_hourly_rate"], 650.5)

        create_blr = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_blr.id,
                "name": "Deluxe",
                "base_hourly_rate": 800,
                "base_full_day_rate": 5000,
            },
        )
        self.assertEqual(create_blr.status_code, 201)

        list_all = self.client.get("/api/room-categories", headers=self._auth(self.owner_token))
        self.assertEqual(list_all.status_code, 200)
        self.assertEqual(len(list_all.get_json()["room_categories"]), 2)

        list_hyd = self.client.get(
            f"/api/room-categories?branch_id={self.branch_hyd.id}",
            headers=self._auth(self.owner_token),
        )
        self.assertEqual(len(list_hyd.get_json()["room_categories"]), 1)

        get_one = self.client.get(
            f"/api/room-categories/{hyd_cat['id']}",
            headers=self._auth(self.owner_token),
        )
        self.assertEqual(get_one.status_code, 200)

        update_resp = self.client.put(
            f"/api/room-categories/{hyd_cat['id']}",
            headers=self._auth(self.owner_token),
            json={"base_hourly_rate": 700, "max_occupancy": 4, "is_active": False},
        )
        self.assertEqual(update_resp.status_code, 200)
        updated = update_resp.get_json()["room_category"]
        self.assertEqual(updated["base_hourly_rate"], 700.0)
        self.assertEqual(updated["max_occupancy"], 4)
        self.assertFalse(updated["is_active"])

        delete_resp = self.client.delete(
            f"/api/room-categories/{hyd_cat['id']}",
            headers=self._auth(self.owner_token),
        )
        self.assertEqual(delete_resp.status_code, 200)

    def test_branch_manager_branch_scoping_and_cross_branch_denial(self):
        # Manager creates in own branch without needing to supply branch_id
        created = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.hyd_token),
            json={
                "name": "Executive Suite",
                "base_hourly_rate": 1200,
                "base_full_day_rate": 7500,
            },
        )
        self.assertEqual(created.status_code, 201)
        hyd_cat_id = created.get_json()["room_category"]["id"]

        # Manager cannot create in another branch
        cross_create = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.hyd_token),
            json={
                "branch_id": self.branch_blr.id,
                "name": "Hacked Category",
                "base_hourly_rate": 500,
                "base_full_day_rate": 3000,
            },
        )
        self.assertEqual(cross_create.status_code, 403)

        # Other branch manager cannot list, view, update, or delete HYD category
        self.assertEqual(
            self.client.get(
                f"/api/room-categories?branch_id={self.branch_hyd.id}",
                headers=self._auth(self.blr_token),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/room-categories/{hyd_cat_id}",
                headers=self._auth(self.blr_token),
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.put(
                f"/api/room-categories/{hyd_cat_id}",
                headers=self._auth(self.blr_token),
                json={"name": "Tampered"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.delete(
                f"/api/room-categories/{hyd_cat_id}",
                headers=self._auth(self.blr_token),
            ).status_code,
            403,
        )

        # BLR manager list returns only BLR categories (0)
        blr_list = self.client.get("/api/room-categories", headers=self._auth(self.blr_token))
        self.assertEqual(blr_list.status_code, 200)
        self.assertEqual(blr_list.get_json()["room_categories"], [])

    def test_validation_duplicates_and_delete_protection(self):
        # Inactive or missing branch rejected
        self.assertEqual(
            self.client.post(
                "/api/room-categories",
                headers=self._auth(self.owner_token),
                json={
                    "branch_id": self.branch_inactive.id,
                    "name": "Standard",
                    "base_hourly_rate": 400,
                    "base_full_day_rate": 2500,
                },
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.post(
                "/api/room-categories",
                headers=self._auth(self.owner_token),
                json={
                    "branch_id": 99999,
                    "name": "Standard",
                    "base_hourly_rate": 400,
                    "base_full_day_rate": 2500,
                },
            ).status_code,
            404,
        )

        # Negative rates and invalid occupancy/min_booking_hours rejected
        self.assertEqual(
            self.client.post(
                "/api/room-categories",
                headers=self._auth(self.owner_token),
                json={
                    "branch_id": self.branch_hyd.id,
                    "name": "BadRate",
                    "base_hourly_rate": -10,
                    "base_full_day_rate": 2500,
                },
            ).status_code,
            400,
        )
        self.assertEqual(
            self.client.post(
                "/api/room-categories",
                headers=self._auth(self.owner_token),
                json={
                    "branch_id": self.branch_hyd.id,
                    "name": "BadOcc",
                    "base_hourly_rate": 400,
                    "base_full_day_rate": 2500,
                    "max_occupancy": 0,
                },
            ).status_code,
            400,
        )

        # Duplicate name within same branch rejected (409)
        ok_resp = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "Standard",
                "base_hourly_rate": 450,
                "base_full_day_rate": 2800,
            },
        )
        self.assertEqual(ok_resp.status_code, 201)
        cat_id = ok_resp.get_json()["room_category"]["id"]

        dup_resp = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "Standard",
                "base_hourly_rate": 500,
                "base_full_day_rate": 3000,
            },
        )
        self.assertEqual(dup_resp.status_code, 409)

        # Delete blocked when a Room references the category
        room = Room(
            branch_id=self.branch_hyd.id,
            category_id=cat_id,
            room_number="101",
            floor=1,
        )
        db.session.add(room)
        db.session.commit()

        blocked_delete = self.client.delete(
            f"/api/room-categories/{cat_id}",
            headers=self._auth(self.owner_token),
        )
        self.assertEqual(blocked_delete.status_code, 409)
        self.assertIsNotNone(db.session.get(RoomCategory, cat_id))

    def test_numeric_boundaries_explicit_null_case_insensitive_dup_and_inactive_branch_get(self):
        # Decimal max boundary accepted, above max rejected, >2 decimal places rejected
        max_ok = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "Presidential",
                "base_hourly_rate": "99999999.99",
                "base_full_day_rate": "650.55",
            },
        )
        self.assertEqual(max_ok.status_code, 201)
        pres_id = max_ok.get_json()["room_category"]["id"]

        over_max = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "OverflowRate",
                "base_hourly_rate": "100000000.00",
                "base_full_day_rate": "500.00",
            },
        )
        self.assertEqual(over_max.status_code, 400)

        too_many_decimals = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "TooPrecise",
                "base_hourly_rate": "650.129",
                "base_full_day_rate": "1000.00",
            },
        )
        self.assertEqual(too_many_decimals.status_code, 400)

        # Integer 32-bit overflow rejected with 400
        int_overflow = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "HugeOcc",
                "base_hourly_rate": "500.00",
                "base_full_day_rate": "3000.00",
                "max_occupancy": 2147483648,
            },
        )
        self.assertEqual(int_overflow.status_code, 400)

        # Explicit is_active: null rejected on both POST and PUT
        null_post = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "NullActive",
                "base_hourly_rate": "500.00",
                "base_full_day_rate": "3000.00",
                "is_active": None,
            },
        )
        self.assertEqual(null_post.status_code, 400)

        null_put = self.client.put(
            f"/api/room-categories/{pres_id}",
            headers=self._auth(self.owner_token),
            json={"is_active": None},
        )
        self.assertEqual(null_put.status_code, 400)

        # Case-insensitive duplicate rejected (409)
        case_dup = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={
                "branch_id": self.branch_hyd.id,
                "name": "presidential",
                "base_hourly_rate": "500.00",
                "base_full_day_rate": "3000.00",
            },
        )
        self.assertEqual(case_dup.status_code, 409)

        # Owner can filter historical categories in an inactive branch via GET
        hist_cat = RoomCategory(
            branch_id=self.branch_inactive.id,
            name="Legacy",
            base_hourly_rate=Decimal("300.00"),
            base_full_day_rate=Decimal("1800.00"),
        )
        db.session.add(hist_cat)
        db.session.commit()

        owner_hist = self.client.get(
            f"/api/room-categories?branch_id={self.branch_inactive.id}",
            headers=self._auth(self.owner_token),
        )
        self.assertEqual(owner_hist.status_code, 200)
        self.assertEqual(len(owner_hist.get_json()["room_categories"]), 1)
        self.assertEqual(owner_hist.get_json()["room_categories"][0]["name"], "Legacy")

        # Branch manager still denied on inactive other branch
        mgr_hist = self.client.get(
            f"/api/room-categories?branch_id={self.branch_inactive.id}",
            headers=self._auth(self.hyd_token),
        )
        self.assertEqual(mgr_hist.status_code, 403)

    def test_nullable_category_rates_create_update_serialize_and_negative_rejection(self):
        # 1. Both rates omitted
        omitted = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.owner_token),
            json={"branch_id": self.branch_hyd.id, "name": "Unpriced Standard"},
        )
        self.assertEqual(omitted.status_code, 201)
        omitted_cat = omitted.get_json()["room_category"]
        self.assertIsNone(omitted_cat["base_hourly_rate"])
        self.assertIsNone(omitted_cat["base_full_day_rate"])

        # 2. Both rates explicitly null
        explicit_null = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.hyd_token),
            json={
                "name": "Explicit Null Standard",
                "base_hourly_rate": None,
                "base_full_day_rate": None,
            },
        )
        self.assertEqual(explicit_null.status_code, 201)
        self.assertIsNone(explicit_null.get_json()["room_category"]["base_hourly_rate"])
        self.assertIsNone(explicit_null.get_json()["room_category"]["base_full_day_rate"])

        # 3. Only one rate configured
        hourly_only = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.hyd_token),
            json={
                "name": "Hourly Only",
                "base_hourly_rate": "450.00",
                "base_full_day_rate": None,
            },
        )
        self.assertEqual(hourly_only.status_code, 201)
        self.assertEqual(hourly_only.get_json()["room_category"]["base_hourly_rate"], 450.0)
        self.assertIsNone(hourly_only.get_json()["room_category"]["base_full_day_rate"])

        full_day_only = self.client.post(
            "/api/room-categories",
            headers=self._auth(self.hyd_token),
            json={
                "name": "Full Day Only",
                "base_full_day_rate": 3200,
            },
        )
        self.assertEqual(full_day_only.status_code, 201)
        fd_cat = full_day_only.get_json()["room_category"]
        self.assertIsNone(fd_cat["base_hourly_rate"])
        self.assertEqual(fd_cat["base_full_day_rate"], 3200.0)

        # 4. Update can set rates and clear them back to null without affecting negative guards
        set_both = self.client.put(
            f"/api/room-categories/{omitted_cat['id']}",
            headers=self._auth(self.hyd_token),
            json={"base_hourly_rate": 600, "base_full_day_rate": 3600},
        )
        self.assertEqual(set_both.status_code, 200)
        self.assertEqual(set_both.get_json()["room_category"]["base_hourly_rate"], 600.0)
        self.assertEqual(set_both.get_json()["room_category"]["base_full_day_rate"], 3600.0)

        clear_both = self.client.put(
            f"/api/room-categories/{omitted_cat['id']}",
            headers=self._auth(self.hyd_token),
            json={"base_hourly_rate": None, "base_full_day_rate": ""},
        )
        self.assertEqual(clear_both.status_code, 200)
        self.assertIsNone(clear_both.get_json()["room_category"]["base_hourly_rate"])
        self.assertIsNone(clear_both.get_json()["room_category"]["base_full_day_rate"])

        # 5. Negative or non-numeric rates are still rejected even when other rate is None
        for bad_payload in (
            {"branch_id": self.branch_hyd.id, "name": "NegHr", "base_hourly_rate": -1},
            {"branch_id": self.branch_hyd.id, "name": "NegFd", "base_full_day_rate": "-0.01"},
        ):
            bad_resp = self.client.post(
                "/api/room-categories",
                headers=self._auth(self.owner_token),
                json=bad_payload,
            )
            self.assertEqual(bad_resp.status_code, 400)

        self.assertEqual(
            self.client.put(
                f"/api/room-categories/{omitted_cat['id']}",
                headers=self._auth(self.hyd_token),
                json={"base_hourly_rate": -5},
            ).status_code,
            400,
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
