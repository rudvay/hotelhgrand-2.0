import sys
import unittest
from pathlib import Path

from flask import jsonify, request
from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.auth.decorators import (
    authenticated_required,
    authorize_customer_access,
    branch_access_required,
    branch_manager_required,
    customer_required,
    get_current_user,
    owner_required,
)
from app.extensions import db
from app.models import Branch, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestRBACAndBranchIsolation(unittest.TestCase):
    """Isolated tests for RBAC decorators, DB user reload, and branch isolation."""

    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
            }
        )

        @self.app.route("/test/auth", methods=["GET"])
        @authenticated_required
        def test_auth_route():
            return jsonify({"user_id": get_current_user().id}), 200

        @self.app.route("/test/owner", methods=["GET"])
        @owner_required
        def test_owner_route():
            return jsonify({"role": get_current_user().role}), 200

        @self.app.route("/test/manager", methods=["GET"])
        @branch_manager_required
        def test_manager_route():
            return jsonify({"branch_id": get_current_user().branch_id}), 200

        @self.app.route("/test/customer", methods=["GET"])
        @customer_required
        def test_customer_route():
            return jsonify({"role": get_current_user().role}), 200

        @self.app.route("/test/branches/<int:branch_id>/ops", methods=["GET", "POST"])
        @branch_access_required("branch_id")
        def test_branch_ops(branch_id: int):
            # Even if client passes a forged branch_id in query/body, authorization uses route + DB user
            _ = request.args.get("branch_id")
            return jsonify({"authorized_branch_id": branch_id, "user_role": get_current_user().role}), 200

        @self.app.route("/test/customers/<int:customer_id>/profile", methods=["GET"])
        @authenticated_required
        def test_customer_profile(customer_id: int):
            if not authorize_customer_access(customer_id, get_current_user()):
                return jsonify({"error": "forbidden"}), 403
            return jsonify({"customer_id": customer_id}), 200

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
        )
        self.branch_chn = Branch(
            name="HotelHGrand Chennai",
            code="HGR-CHN-01",
            address="Cathedral Road",
            city="Chennai",
            state="Tamil Nadu",
            country="India",
            phone="+91-44-40003003",
        )
        db.session.add_all([self.branch_hyd, self.branch_chn])
        db.session.flush()

        self.owner = self._make_user("owner@hotelhgrand.in", "owner")
        self.hyd_mgr = self._make_user("hyd@hotelhgrand.in", "branch_manager", self.branch_hyd.id)
        self.cust_1 = self._make_user("cust1@example.com", "customer")
        self.cust_2 = self._make_user("cust2@example.com", "customer")
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _make_user(self, email: str, role: str, branch_id=None) -> User:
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

    def _token_for(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": "StrongPassword!1"},
        )
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()["access_token"]

    def test_role_decorators_enforce_role_boundaries(self):
        owner_tok = self._token_for("owner@hotelhgrand.in")
        mgr_tok = self._token_for("hyd@hotelhgrand.in")
        cust_tok = self._token_for("cust1@example.com")

        # Unauthenticated
        self.assertEqual(self.client.get("/test/auth").status_code, 401)
        self.assertEqual(self.client.get("/test/owner").status_code, 401)

        # Owner-only
        self.assertEqual(self.client.get("/test/owner", headers={"Authorization": f"Bearer {owner_tok}"}).status_code, 200)
        self.assertEqual(self.client.get("/test/owner", headers={"Authorization": f"Bearer {mgr_tok}"}).status_code, 403)
        self.assertEqual(self.client.get("/test/owner", headers={"Authorization": f"Bearer {cust_tok}"}).status_code, 403)

        # Branch-manager-only
        self.assertEqual(self.client.get("/test/manager", headers={"Authorization": f"Bearer {mgr_tok}"}).status_code, 200)
        self.assertEqual(self.client.get("/test/manager", headers={"Authorization": f"Bearer {owner_tok}"}).status_code, 403)
        self.assertEqual(self.client.get("/test/manager", headers={"Authorization": f"Bearer {cust_tok}"}).status_code, 403)

        # Customer-only
        self.assertEqual(self.client.get("/test/customer", headers={"Authorization": f"Bearer {cust_tok}"}).status_code, 200)
        self.assertEqual(self.client.get("/test/customer", headers={"Authorization": f"Bearer {mgr_tok}"}).status_code, 403)
        self.assertEqual(self.client.get("/test/customer", headers={"Authorization": f"Bearer {owner_tok}"}).status_code, 403)

    def test_branch_isolation_and_client_supplied_branch_id_cannot_bypass(self):
        owner_tok = self._token_for("owner@hotelhgrand.in")
        mgr_tok = self._token_for("hyd@hotelhgrand.in")
        cust_tok = self._token_for("cust1@example.com")

        # Owner can access all branches
        self.assertEqual(
            self.client.get(
                f"/test/branches/{self.branch_hyd.id}/ops",
                headers={"Authorization": f"Bearer {owner_tok}"},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(
                f"/test/branches/{self.branch_chn.id}/ops",
                headers={"Authorization": f"Bearer {owner_tok}"},
            ).status_code,
            200,
        )

        # Branch manager can access assigned branch only
        self.assertEqual(
            self.client.get(
                f"/test/branches/{self.branch_hyd.id}/ops",
                headers={"Authorization": f"Bearer {mgr_tok}"},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                f"/test/branches/{self.branch_chn.id}/ops?branch_id={self.branch_hyd.id}",
                headers={"Authorization": f"Bearer {mgr_tok}"},
                json={"branch_id": self.branch_hyd.id},
            ).status_code,
            403,
        )

        # Customer cannot access branch management routes
        self.assertEqual(
            self.client.get(
                f"/test/branches/{self.branch_hyd.id}/ops",
                headers={"Authorization": f"Bearer {cust_tok}"},
            ).status_code,
            403,
        )

    def test_customer_self_only_access_and_db_reload_for_role_or_status_changes(self):
        cust1_tok = self._token_for("cust1@example.com")
        owner_tok = self._token_for("owner@hotelhgrand.in")

        self.assertEqual(
            self.client.get(
                f"/test/customers/{self.cust_1.id}/profile",
                headers={"Authorization": f"Bearer {cust1_tok}"},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(
                f"/test/customers/{self.cust_2.id}/profile",
                headers={"Authorization": f"Bearer {cust1_tok}"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/test/customers/{self.cust_2.id}/profile",
                headers={"Authorization": f"Bearer {owner_tok}"},
            ).status_code,
            200,
        )

        # If owner is downgraded or deactivated in DB, existing JWT reflects DB state immediately
        self.owner.role = "customer"
        self.owner.branch_id = None
        db.session.commit()
        self.assertEqual(
            self.client.get("/test/owner", headers={"Authorization": f"Bearer {owner_tok}"}).status_code,
            403,
        )

        self.cust_1.is_active = False
        db.session.commit()
        self.assertEqual(
            self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {cust1_tok}"}).status_code,
            403,
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
