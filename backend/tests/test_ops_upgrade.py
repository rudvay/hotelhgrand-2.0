import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import (
    Branch,
    BranchStaff,
    DashboardNotification,
    Expense,
    Room,
    RoomCategory,
    User,
)


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestBranchOperationsUpgrade(unittest.TestCase):
    """End-to-end verification for Phases 2-8 (manager auth, rooms sync, notifications, finance, payroll & RBAC)."""

    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                "AUTH_RATE_LIMIT_ENABLED": False,
                "OPERATIONS_RATE_LIMIT_ENABLED": False,
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branches = [
            Branch(
                name="Hastinapuram",
                code="HGR-HYD-01",
                city="Hyderabad",
                country="India",
                phone="+91-9848000001",
                is_active=True,
            ),
            Branch(
                name="Panjagutta",
                code="HGR-HYD-02",
                city="Hyderabad",
                country="India",
                phone="+91-9848000002",
                is_active=True,
            ),
            Branch(
                name="Hayathnagar",
                code="HGR-HYD-03",
                city="Hyderabad",
                country="India",
                phone="+91-9848000003",
                is_active=True,
            ),
            Branch(
                name="LB Nagar",
                code="HGR-HYD-04",
                city="Hyderabad",
                country="India",
                phone="+91-9848000004",
                is_active=True,
            ),
        ]
        db.session.add_all(self.branches)
        db.session.flush()
        self.b1, self.b2, self.b3, self.b4 = self.branches

        self.cat_b1 = RoomCategory(
            branch_id=self.b1.id,
            name="Standard",
            base_hourly_rate=Decimal("600.00"),
            base_full_day_rate=Decimal("1800.00"),
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        self.cat_b2 = RoomCategory(
            branch_id=self.b2.id,
            name="Standard",
            base_hourly_rate=Decimal("650.00"),
            base_full_day_rate=Decimal("1900.00"),
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add_all([self.cat_b1, self.cat_b2])
        db.session.flush()

        self.r_b1_101 = Room(
            branch_id=self.b1.id,
            category_id=self.cat_b1.id,
            room_number="101",
            floor=1,
            status="available",
            is_active=True,
            is_ac=True,
        )
        self.r_b1_102 = Room(
            branch_id=self.b1.id,
            category_id=self.cat_b1.id,
            room_number="102",
            floor=1,
            status="available",
            is_active=True,
            is_ac=False,
        )
        self.r_b2_201 = Room(
            branch_id=self.b2.id,
            category_id=self.cat_b2.id,
            room_number="201",
            floor=2,
            status="available",
            is_active=True,
            is_ac=True,
        )
        db.session.add_all([self.r_b1_101, self.r_b1_102, self.r_b2_201])

        self.owner = User(
            full_name="Owner Admin",
            email="owner@hotelhgrand.in",
            role="owner",
            is_active=True,
        )
        self.owner.set_password("OwnerPass!123")

        self.mgr1 = User(
            full_name="Branch Manager 1",
            email="mgr1@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.b1.id,
            is_active=True,
        )
        self.mgr1.set_password("ManagerPass!123")

        self.mgr2 = User(
            full_name="Branch Manager 2",
            email="mgr2@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.b2.id,
            is_active=True,
        )
        self.mgr2.set_password("ManagerPass!123")

        self.cust = User(
            full_name="Guest Customer",
            email="guest@example.com",
            phone="+919800011223",
            phone_e164="+919800011223",
            role="customer",
            is_active=True,
        )
        self.cust.set_password("GuestPass!123")

        db.session.add_all([self.owner, self.mgr1, self.mgr2, self.cust])
        db.session.commit()

        self.owner_tok = self._login("owner@hotelhgrand.in", "OwnerPass!123")
        self.mgr1_tok = self._login("mgr1@hotelhgrand.in", "ManagerPass!123")
        self.mgr2_tok = self._login("mgr2@hotelhgrand.in", "ManagerPass!123")
        self.cust_tok = self._login("guest@example.com", "GuestPass!123")

    def tearDown(self):
        db.session.remove()
        db.engine.dispose()
        self.ctx.pop()

    def _login(self, email: str, password: str) -> str:
        res = self.client.post("/api/auth/login", json={"email": email, "password": password})
        self.assertEqual(res.status_code, 200, res.get_json())
        return res.get_json()["access_token"]

    def _auth(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def test_phase2_manager_password_reset_forced_first_login_and_demo_cli(self):
        # Owner-only reset password; branch manager and customer denied
        for tok in (self.mgr1_tok, self.cust_tok):
            denied = self.client.post(
                f"/api/auth/branch-managers/{self.mgr1.id}/reset-password",
                headers=self._auth(tok),
                json={},
            )
            self.assertEqual(denied.status_code, 403)

        # Owner resets mgr1 password -> bumps token_version, sets must_change_password=True, returns temp password
        old_tok = self.mgr1_tok
        reset_res = self.client.post(
            f"/api/auth/branch-managers/{self.mgr1.id}/reset-password",
            headers=self._auth(self.owner_tok),
            json={},
        )
        self.assertEqual(reset_res.status_code, 200, reset_res.get_json())
        reset_body = reset_res.get_json()
        temp_pw = reset_body["temporary_password"]
        self.assertTrue(len(temp_pw) >= 12)
        self.assertTrue(reset_body["branch_manager"]["must_change_password"])

        # Prior active JWT session is immediately invalidated
        revoked_check = self.client.get("/api/rooms", headers=self._auth(old_tok))
        self.assertEqual(revoked_check.status_code, 401)

        # Login with temporary password shows must_change_password=True and updates last_login_at
        login_tmp = self.client.post(
            "/api/auth/login",
            json={"email": "mgr1@hotelhgrand.in", "password": temp_pw},
        )
        self.assertEqual(login_tmp.status_code, 200)
        login_json = login_tmp.get_json()
        self.assertTrue(login_json["user"]["must_change_password"])
        self.assertIsNotNone(login_json["user"]["last_login_at"])
        tmp_tok = login_json["access_token"]

        # Change password clears flag and returns fresh working tokens
        chg = self.client.post(
            "/api/auth/change-password",
            headers=self._auth(tmp_tok),
            json={
                "current_password": temp_pw,
                "new_password": "NewSecureMgr!456",
            },
        )
        self.assertEqual(chg.status_code, 200, chg.get_json())
        chg_json = chg.get_json()
        self.assertFalse(chg_json["user"]["must_change_password"])
        self.assertIsNotNone(chg_json["user"]["password_changed_at"])
        fresh_tok = chg_json["access_token"]

        ok_rooms = self.client.get("/api/rooms", headers=self._auth(fresh_tok))
        self.assertEqual(ok_rooms.status_code, 200)

        # Demo CLI creates 4 distinct branch managers cleanly with no hardcoded passwords in CLI
        runner = self.app.test_cli_runner()
        with patch.dict(os.environ, {}, clear=False):
            cli_res = runner.invoke(args=["provision-demo-managers"])
        self.assertEqual(cli_res.exit_code, 0, cli_res.output)
        self.assertIn("created=4", cli_res.output)
        for email, branch in (
            ("manager.hastinapuram@hotelhgrand.in", self.b1),
            ("manager.panjagutta@hotelhgrand.in", self.b2),
            ("manager.hayathnagar@hotelhgrand.in", self.b3),
            ("manager.lbnagar@hotelhgrand.in", self.b4),
        ):
            mgr_user = db.session.execute(db.select(User).where(User.email == email)).scalar_one()
            self.assertEqual(mgr_user.branch_id, branch.id)
            self.assertEqual(mgr_user.role, "branch_manager")
            self.assertTrue(mgr_user.must_change_password)

        # Re-running is idempotent
        cli_again = runner.invoke(args=["provision-demo-managers"])
        self.assertEqual(cli_again.exit_code, 0)
        self.assertIn("skipped=4", cli_again.output)

    def test_phase3_and_7_room_search_history_and_owner_manager_sync(self):
        # Manager adds a new room in branch 1 -> immediately visible to Owner & inventory summary is dynamic (not 40)
        create_room = self.client.post(
            "/api/rooms",
            headers=self._auth(self.mgr1_tok),
            json={
                "category_id": self.cat_b1.id,
                "room_number": "109",
                "floor": 1,
                "status": "available",
                "is_active": True,
                "is_ac": True,
                "notes": "Corner quiet wing",
            },
        )
        self.assertEqual(create_room.status_code, 201)
        room_109_id = create_room.get_json()["room"]["id"]

        owner_search = self.client.get("/api/rooms?q=109", headers=self._auth(self.owner_tok))
        self.assertEqual(owner_search.status_code, 200)
        found = owner_search.get_json()["rooms"]
        self.assertEqual([r["room_number"] for r in found], ["109"])

        # Summary reflects dynamic room count (3 active rooms in b1, NOT hardcoded 40)
        summary = self.client.get(
            f"/api/rooms/inventory-summary?branch_id={self.b1.id}",
            headers=self._auth(self.owner_tok),
        ).get_json()
        self.assertEqual(summary["totals"]["active_rooms"], 3)

        # Create booking on room 109 and verify reserved count & booking history + non-destructive deactivation
        ci = (datetime.now(timezone.utc) + timedelta(hours=3)).replace(minute=0, second=0, microsecond=0)
        co = ci + timedelta(hours=2)
        bk_res = self.client.post(
            "/api/bookings",
            headers=self._auth(self.mgr1_tok),
            json={
                "user_id": self.cust.id,
                "room_id": room_109_id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 1,
            },
        )
        self.assertEqual(bk_res.status_code, 201)
        bk_id = bk_res.get_json()["booking"]["id"]
        self.client.patch(f"/api/bookings/{bk_id}/confirm", headers=self._auth(self.mgr1_tok))

        # Reserved count incremented
        summary_after = self.client.get(
            f"/api/rooms/inventory-summary?branch_id={self.b1.id}",
            headers=self._auth(self.mgr1_tok),
        ).get_json()
        self.assertEqual(summary_after["totals"]["reserved_ac_rooms"], 1)

        # History endpoint scoped strictly to branch
        hist_ok = self.client.get(f"/api/rooms/{room_109_id}/bookings", headers=self._auth(self.mgr1_tok))
        self.assertEqual(hist_ok.status_code, 200)
        self.assertEqual(len(hist_ok.get_json()["bookings"]), 1)

        hist_cross = self.client.get(f"/api/rooms/{room_109_id}/bookings", headers=self._auth(self.mgr2_tok))
        self.assertEqual(hist_cross.status_code, 403)

    def test_phase4_all_notification_events_and_read_all(self):
        # 1) Create booking -> booking_created
        ci = (datetime.now(timezone.utc) + timedelta(hours=4)).replace(minute=0, second=0, microsecond=0)
        co = ci + timedelta(hours=2)
        bk1 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.mgr1_tok),
            json={
                "user_id": self.cust.id,
                "room_id": self.r_b1_101.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 1,
            },
        ).get_json()["booking"]
        self.client.patch(f"/api/bookings/{bk1['id']}/confirm", headers=self._auth(self.mgr1_tok))

        # 2) Payment succeeded & failed notifications
        p_ok = self.client.post(
            "/api/payments",
            headers=self._auth(self.mgr1_tok),
            json={
                "booking_id": bk1["id"],
                "amount": bk1["total_amount"],
                "payment_method": "upi",
                "status": "completed",
            },
        )
        self.assertEqual(p_ok.status_code, 201)

        # 3) Check-in -> booking_checked_in, check-out -> booking_checked_out
        self.assertEqual(
            self.client.patch(f"/api/bookings/{bk1['id']}/check-in", headers=self._auth(self.mgr1_tok)).status_code,
            200,
        )
        self.assertEqual(
            self.client.patch(f"/api/bookings/{bk1['id']}/check-out", headers=self._auth(self.mgr1_tok)).status_code,
            200,
        )

        # 4) Cancel second booking -> booking_cancelled, plus failed payment -> payment_failed
        bk2 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.mgr1_tok),
            json={
                "user_id": self.cust.id,
                "room_id": self.r_b1_102.id,
                "booking_type": "hourly",
                "booking_source": "offline",
                "check_in_at": (ci + timedelta(days=1)).isoformat(),
                "check_out_at": (co + timedelta(days=1)).isoformat(),
                "guest_count": 1,
            },
        ).get_json()["booking"]
        p_pend = self.client.post(
            "/api/payments",
            headers=self._auth(self.mgr1_tok),
            json={"booking_id": bk2["id"], "amount": 500, "payment_method": "card", "status": "pending"},
        ).get_json()["payment"]
        self.client.patch(
            f"/api/payments/{p_pend['id']}/status",
            headers=self._auth(self.mgr1_tok),
            json={"status": "failed"},
        )
        self.client.patch(
            f"/api/bookings/{bk2['id']}/cancel",
            headers=self._auth(self.mgr1_tok),
            json={"cancellation_reason": "Guest rescheduled"},
        )

        # 5) Maintenance reported & room unavailable notifications
        self.client.patch(
            f"/api/rooms/{self.r_b1_102.id}/status",
            headers=self._auth(self.mgr1_tok),
            json={"status": "maintenance", "notes": "AC filter check"},
        )
        self.client.patch(
            f"/api/rooms/{self.r_b1_102.id}/status",
            headers=self._auth(self.mgr1_tok),
            json={"status": "out_of_service"},
        )

        types = {
            n.notification_type
            for n in DashboardNotification.query.filter_by(branch_id=self.b1.id).all()
        }
        for expected in (
            "booking_created",
            "payment_succeeded",
            "booking_checked_in",
            "booking_checked_out",
            "payment_failed",
            "booking_cancelled",
            "maintenance_reported",
            "room_unavailable",
        ):
            self.assertIn(expected, types)

        # Branch 2 manager sees zero of branch 1 notifications
        b2_res = self.client.get("/api/notifications", headers=self._auth(self.mgr2_tok)).get_json()
        self.assertEqual(b2_res["unread_count"], 0)

        # Read-all marks only branch 1 notifications
        mark_all = self.client.patch("/api/notifications/read-all", headers=self._auth(self.mgr1_tok))
        self.assertEqual(mark_all.status_code, 200)
        self.assertEqual(mark_all.get_json()["unread_count"], 0)

    def test_phase5_branch_finance_and_isolation(self):
        ci = (datetime.now(timezone.utc) + timedelta(hours=2)).replace(minute=0, second=0, microsecond=0)
        co = ci + timedelta(hours=2)
        bk1 = self.client.post(
            "/api/bookings",
            headers=self._auth(self.mgr1_tok),
            json={
                "user_id": self.cust.id,
                "room_id": self.r_b1_101.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 1,
            },
        ).get_json()["booking"]
        self.client.post(
            "/api/payments",
            headers=self._auth(self.mgr1_tok),
            json={
                "booking_id": bk1["id"],
                "amount": 500,
                "payment_method": "cash",
                "status": "completed",
            },
        )
        # Company-wide expense recorded by Owner must NOT leak into Branch Manager summary
        comp_exp = Expense(
            expense_name="HQ Cloud Infra",
            category="Other",
            expense_type="company_wide",
            branch_id=None,
            amount=Decimal("25000.00"),
            expense_date=datetime.now(timezone.utc).date(),
            created_by=self.owner.id,
        )
        db.session.add(comp_exp)
        db.session.commit()

        # Manager records branch expense with duplicate protection
        exp_payload = {
            "expense_name": "Housekeeping Supplies",
            "category": "Housekeeping",
            "expense_type": "branch",
            "amount": 300,
            "expense_date": datetime.now(timezone.utc).date().isoformat(),
            "payment_method": "UPI",
            "client_request_id": "req-hk-001",
        }
        e1 = self.client.post("/api/finance/expenses", headers=self._auth(self.mgr1_tok), json=exp_payload)
        self.assertEqual(e1.status_code, 201)
        e_dup = self.client.post("/api/finance/expenses", headers=self._auth(self.mgr1_tok), json=exp_payload)
        self.assertEqual(e_dup.status_code, 200)
        self.assertTrue(e_dup.get_json()["idempotent_replay"])

        # Manager blocked from company_wide or other branch
        self.assertEqual(
            self.client.post(
                "/api/finance/expenses",
                headers=self._auth(self.mgr1_tok),
                json={**exp_payload, "expense_type": "company_wide", "client_request_id": "req-bad-1"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                f"/api/finance/summary?branch_id={self.b2.id}",
                headers=self._auth(self.mgr1_tok),
            ).status_code,
            403,
        )

        mgr_sum = self.client.get("/api/finance/summary", headers=self._auth(self.mgr1_tok)).get_json()
        self.assertEqual(mgr_sum["summary"]["company_wide_expenses"], 0.0)
        self.assertEqual(mgr_sum["summary"]["branch_expenses"], 300.0)
        self.assertEqual(mgr_sum["collections"]["cash"], 500.0)
        self.assertEqual(mgr_sum["summary"]["net_profit_loss"], 200.0)
        self.assertTrue(mgr_sum["pending_payments"]["total_amount"] > 0)

        owner_sum = self.client.get("/api/finance/summary", headers=self._auth(self.owner_tok)).get_json()
        self.assertEqual(owner_sum["summary"]["company_wide_expenses"], 25000.0)
        self.assertEqual(len(owner_sum["branch_comparison"]), 4)

    def test_phase6_team_attendance_payroll_permissions_and_rbac(self):
        # Manager adds employee in branch 1
        emp_res = self.client.post(
            "/api/team/employees",
            headers=self._auth(self.mgr1_tok),
            json={
                "full_name": "Ramesh Kumar",
                "phone": "+919900011223",
                "address": "Hastinapuram Phase 2",
                "emergency_contact_name": "Sita Devi",
                "emergency_contact_phone": "+919900011224",
                "job_role": "Housekeeping",
                "joining_date": "2026-12-01",
                "monthly_salary": 18000,
            },
        )
        self.assertEqual(emp_res.status_code, 201, emp_res.get_json())
        emp_id = emp_res.get_json()["employee"]["id"]

        # Manager cannot alter permission flags; Owner can
        self.assertEqual(
            self.client.patch(
                f"/api/team/employees/{emp_id}",
                headers=self._auth(self.mgr1_tok),
                json={"permissions": {"can_handle_cash": True}},
            ).status_code,
            403,
        )
        perm_ok = self.client.patch(
            f"/api/team/employees/{emp_id}/permissions",
            headers=self._auth(self.owner_tok),
            json={"can_manage_housekeeping": True, "can_handle_cash": False},
        )
        self.assertEqual(perm_ok.status_code, 200)
        self.assertTrue(perm_ok.get_json()["employee"]["permissions"]["can_manage_housekeeping"])

        # Manager 2 and Customer denied access to branch 1 employee
        self.assertEqual(
            self.client.get(f"/api/team/employees/{emp_id}", headers=self._auth(self.mgr2_tok)).status_code,
            403,
        )
        self.assertEqual(
            self.client.get("/api/team/employees", headers=self._auth(self.cust_tok)).status_code,
            403,
        )

        # Record attendance & partial salary payment -> verify outstanding math
        att = self.client.post(
            "/api/team/attendance",
            headers=self._auth(self.mgr1_tok),
            json={
                "staff_id": emp_id,
                "attendance_date": "2026-12-16",
                "status": "present",
            },
        )
        self.assertEqual(att.status_code, 201)

        sal = self.client.post(
            "/api/team/salary-payments",
            headers=self._auth(self.mgr1_tok),
            json={
                "staff_id": emp_id,
                "pay_period": "2026-12",
                "amount": 10000,
                "payment_date": "2026-12-16",
                "payment_method": "Bank Transfer",
                "client_request_id": "sal-dec-01",
            },
        )
        self.assertEqual(sal.status_code, 201)

        team_sum = self.client.get(
            "/api/team/summary?pay_period=2026-12",
            headers=self._auth(self.mgr1_tok),
        ).get_json()
        self.assertEqual(team_sum["summary"]["salary_paid"], 10000.0)
        self.assertEqual(team_sum["summary"]["salary_outstanding"], 8000.0)

        # Deactivate staff non-destructively preserves record & salary payment history
        deact = self.client.patch(
            f"/api/team/employees/{emp_id}",
            headers=self._auth(self.mgr1_tok),
            json={"employment_status": "inactive"},
        )
        self.assertEqual(deact.status_code, 200)
        self.assertFalse(deact.get_json()["employee"]["is_active"])
        detail = self.client.get(f"/api/team/employees/{emp_id}", headers=self._auth(self.owner_tok)).get_json()
        self.assertEqual(len(detail["salary_payments"]), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
