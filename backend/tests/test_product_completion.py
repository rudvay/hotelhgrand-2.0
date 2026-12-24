import csv
import io
import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.auth.guest_tokens import create_guest_booking_token
from app.extensions import db
from app.models import (
    Booking,
    Branch,
    CustomerFeedback,
    DashboardNotification,
    Expense,
    Payment,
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


class TestProductCompletionBatch(unittest.TestCase):
    """Focused tests for P&L Reports, Customer Feedback, Owner Branch Management, and Notifications."""

    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-product-completion-secret-key-at-least-32-chars",
                "JWT_SECRET_KEY": "test-product-completion-jwt-secret-key-at-least-32-chars",
                "AUTH_RATE_LIMIT_ENABLED": False,
                "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                "PUBLIC_GUEST_READ_RATE_LIMIT_ENABLED": False,
                "PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_ENABLED": False,
                "OPERATIONS_RATE_LIMIT_ENABLED": False,
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        # Core branches preserving exact IDs 1..4
        self.b1 = Branch(
            id=1,
            name="Hastinapuram",
            code="HGR-HST-01",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="8328441629",
            whatsapp="8328441629",
            is_active=True,
        )
        self.b2 = Branch(
            id=2,
            name="Panjagutta",
            code="HGR-PJG-02",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="8712831554",
            whatsapp="8712831554",
            is_active=True,
        )
        db.session.add_all([self.b1, self.b2])
        db.session.flush()

        self.cat1 = RoomCategory(
            branch_id=self.b1.id,
            name="Standard",
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        self.cat2 = RoomCategory(
            branch_id=self.b2.id,
            name="Standard",
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        db.session.add_all([self.cat1, self.cat2])
        db.session.flush()

        self.room1 = Room(
            branch_id=self.b1.id,
            category_id=self.cat1.id,
            room_number="101",
            floor="1",
            is_ac=False,
            status="available",
            is_active=True,
        )
        self.room2 = Room(
            branch_id=self.b2.id,
            category_id=self.cat2.id,
            room_number="201",
            floor="2",
            is_ac=True,
            status="available",
            is_active=True,
        )
        db.session.add_all([self.room1, self.room2])
        db.session.flush()

        self.owner = self._create_user(
            full_name="Srikanth",
            email="owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        self.manager_1 = self._create_user(
            full_name="Manager One",
            email="mgr1@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.b1.id,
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

    def _create_user(self, *, full_name, email, role, password, branch_id=None, phone=None):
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

    def _auth_headers(self, email: str, password: str) -> dict[str, str]:
        resp = self.client.post("/api/auth/login", json={"email": email, "password": password})
        self.assertEqual(resp.status_code, 200)
        return {"Authorization": f"Bearer {resp.get_json()['access_token']}"}

    def _create_booking(self, *, branch_id: int, room_id: int, status: str, ref: str) -> Booking:
        ci = datetime(2026, 12, 10, 10, 0, tzinfo=timezone.utc)
        co = ci + timedelta(hours=2)
        bk = Booking(
            booking_reference=ref,
            branch_id=branch_id,
            room_id=room_id,
            user_id=self.customer.id,
            booking_type="hourly",
            booking_source="online",
            status=status,
            check_in_at=ci,
            check_out_at=co,
            guest_count=2,
            duration_units=2,
            unit_rate=Decimal("599.00"),
            total_amount=Decimal("599.00"),
            guest_name="Aarav Kumar",
            guest_email="aarav@example.com",
            guest_phone="+919876543210",
        )
        db.session.add(bk)
        db.session.flush()
        return bk

    # ------------------------------------------------------------------
    # 1. Company & Branch Profit & Loss Reports (Owner-only)
    # ------------------------------------------------------------------
    def test_profit_loss_calculations_filters_zero_revenue_and_csv_export(self):
        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")
        mgr_headers = self._auth_headers("mgr1@hotelhgrand.in", "ManagerPassword!123")

        # Manager and Customer denied
        self.assertEqual(self.client.get("/api/reports/profit-loss", headers=mgr_headers).status_code, 403)
        self.assertEqual(
            self.client.get("/api/reports/profit-loss/export", headers=mgr_headers).status_code, 403
        )

        # Zero-revenue baseline returns safe null margin
        empty_res = self.client.get("/api/reports/profit-loss", headers=owner_headers)
        self.assertEqual(empty_res.status_code, 200)
        empty_summary = empty_res.get_json()["summary"]
        self.assertEqual(empty_summary["net_revenue"], 0.0)
        self.assertIsNone(empty_summary["profit_margin_percent"])

        # Seed bookings, payments (completed, partially refunded, pending, post_cancellation), and expenses
        bk1 = self._create_booking(branch_id=self.b1.id, room_id=self.room1.id, status="checked_out", ref="HGR-PL-1")
        bk2 = self._create_booking(branch_id=self.b2.id, room_id=self.room2.id, status="checked_out", ref="HGR-PL-2")
        bk_unpaid = self._create_booking(branch_id=self.b1.id, room_id=self.room1.id, status="confirmed", ref="HGR-PL-3")

        # Dec 2026 payments (IST 2026-12-10)
        ts_dec = datetime(2026, 12, 10, 6, 0, tzinfo=timezone.utc)
        p1 = Payment(
            booking_id=bk1.id,
            branch_id=self.b1.id,
            user_id=self.customer.id,
            amount=Decimal("2000.00"),
            refunded_amount=Decimal("500.00"),
            payment_method="upi",
            status="partially_refunded",
            post_cancellation=False,
            created_at=ts_dec,
            updated_at=ts_dec,
        )
        p2 = Payment(
            booking_id=bk2.id,
            branch_id=self.b2.id,
            user_id=self.customer.id,
            amount=Decimal("1000.00"),
            refunded_amount=Decimal("0.00"),
            payment_method="cash",
            status="completed",
            post_cancellation=False,
            created_at=ts_dec,
            updated_at=ts_dec,
        )
        # Pending & post_cancellation payments must be excluded from revenue
        p_pending = Payment(
            booking_id=bk_unpaid.id,
            branch_id=self.b1.id,
            user_id=self.customer.id,
            amount=Decimal("999.00"),
            payment_method="card",
            status="pending",
            post_cancellation=False,
            created_at=ts_dec,
            updated_at=ts_dec,
        )
        p_post_cancel = Payment(
            booking_id=bk_unpaid.id,
            branch_id=self.b1.id,
            user_id=self.customer.id,
            amount=Decimal("777.00"),
            payment_method="upi",
            status="completed",
            post_cancellation=True,
            created_at=ts_dec,
            updated_at=ts_dec,
        )
        db.session.add_all([p1, p2, p_pending, p_post_cancel])

        # Expenses: 400 branch 1, 200 company-wide (Dec), plus Jan expense outside Dec range
        e1 = Expense(
            expense_name="Laundry",
            category="Housekeeping",
            expense_type="branch",
            branch_id=self.b1.id,
            amount=Decimal("400.00"),
            expense_date=datetime(2026, 12, 10, tzinfo=timezone.utc).date(),
            created_by=self.owner.id,
        )
        e_company = Expense(
            expense_name="Central Accounting",
            category="Marketing",
            expense_type="company_wide",
            branch_id=None,
            amount=Decimal("200.00"),
            expense_date=datetime(2026, 12, 11, tzinfo=timezone.utc).date(),
            created_by=self.owner.id,
        )
        e_jan = Expense(
            expense_name="Jan Paint",
            category="Room Maintenance",
            expense_type="branch",
            branch_id=self.b2.id,
            amount=Decimal("500.00"),
            expense_date=datetime(2027, 1, 5, tzinfo=timezone.utc).date(),
            created_by=self.owner.id,
        )
        db.session.add_all([e1, e_company, e_jan])
        db.session.commit()

        # Full report (all dates)
        full_res = self.client.get("/api/reports/profit-loss", headers=owner_headers)
        self.assertEqual(full_res.status_code, 200)
        full_data = full_res.get_json()
        # Net revenue = (2000 - 500) + 1000 = 2500; expenses = 400 + 200 + 500 = 1100; profit = 1400
        self.assertEqual(full_data["summary"]["gross_revenue"], 3000.0)
        self.assertEqual(full_data["summary"]["total_refunded"], 500.0)
        self.assertEqual(full_data["summary"]["net_revenue"], 2500.0)
        self.assertEqual(full_data["summary"]["total_expenses"], 1100.0)
        self.assertEqual(full_data["summary"]["net_profit_loss"], 1400.0)
        self.assertEqual(full_data["summary"]["profit_margin_percent"], 56.0)
        self.assertEqual(len(full_data["monthly_trend"]), 2)

        # Dec date-range filter excludes Jan expense
        dec_res = self.client.get(
            "/api/reports/profit-loss?date_from=2026-12-01&date_to=2026-12-31",
            headers=owner_headers,
        )
        self.assertEqual(dec_res.status_code, 200)
        dec_sum = dec_res.get_json()["summary"]
        self.assertEqual(dec_sum["total_expenses"], 600.0)
        self.assertEqual(dec_sum["net_profit_loss"], 1900.0)

        # Branch filter scopes to Branch 1 and excludes unallocated company-wide expenses
        b1_res = self.client.get(
            f"/api/reports/profit-loss?branch_id={self.b1.id}&date_from=2026-12-01&date_to=2026-12-31",
            headers=owner_headers,
        )
        self.assertEqual(b1_res.status_code, 200)
        b1_sum = b1_res.get_json()["summary"]
        self.assertEqual(b1_sum["net_revenue"], 1500.0)
        self.assertEqual(b1_sum["branch_expenses_total"], 400.0)
        self.assertEqual(b1_sum["company_wide_expenses_total"], 0.0)
        self.assertEqual(b1_sum["net_profit_loss"], 1100.0)
        self.assertTrue(b1_sum["company_wide_expenses_excluded_for_branch_scope"])

        # CSV export
        csv_res = self.client.get("/api/reports/profit-loss/export", headers=owner_headers)
        self.assertEqual(csv_res.status_code, 200)
        self.assertIn("text/csv", csv_res.content_type)
        self.assertIn("attachment", csv_res.headers.get("Content-Disposition", ""))
        csv_text = csv_res.get_data(as_text=True)
        self.assertIn("HotelHGrand Profit & Loss Report", csv_text)
        rows = list(csv.reader(io.StringIO(csv_text)))
        self.assertTrue(any(r[:2] == ["Net Profit / Loss (INR)", "1400.00"] for r in rows))

    # ------------------------------------------------------------------
    # 2. Customer Feedback (Guest Token Submission & Owner Listing)
    # ------------------------------------------------------------------
    def test_guest_token_feedback_submission_duplicate_prevention_and_owner_visibility(self):
        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")
        mgr_headers = self._auth_headers("mgr1@hotelhgrand.in", "ManagerPassword!123")

        bk_confirmed = self._create_booking(
            branch_id=self.b1.id, room_id=self.room1.id, status="confirmed", ref="HGR-FB-CONF"
        )
        bk_done = self._create_booking(
            branch_id=self.b1.id, room_id=self.room1.id, status="checked_out", ref="HGR-FB-DONE"
        )
        db.session.commit()

        tok_conf, _ = create_guest_booking_token(bk_confirmed)
        tok_done, _ = create_guest_booking_token(bk_done)

        # Unauthenticated / tampered token rejected
        self.assertEqual(
            self.client.post(
                f"/api/public/bookings/{bk_done.booking_reference}/feedback",
                json={"rating": 5, "comment": "Great"},
            ).status_code,
            401,
        )

        # Confirmed (not yet checked_out) booking cannot submit feedback
        not_ready = self.client.post(
            f"/api/public/bookings/{bk_confirmed.booking_reference}/feedback",
            headers={"X-Guest-Token": tok_conf},
            json={"rating": 5},
        )
        self.assertEqual(not_ready.status_code, 409)
        self.assertEqual(not_ready.get_json()["error"], "feedback_not_allowed")

        # Invalid rating rejected (0, 6, bool)
        for bad_rating in (0, 6, True):
            bad_res = self.client.post(
                f"/api/public/bookings/{bk_done.booking_reference}/feedback",
                headers={"X-Guest-Token": tok_done},
                json={"rating": bad_rating},
            )
            self.assertEqual(bad_res.status_code, 400)

        # Valid submission succeeds and exposes zero guest contact PII publicly
        created = self.client.post(
            f"/api/public/bookings/{bk_done.booking_reference}/feedback",
            headers={"X-Guest-Token": tok_done},
            json={"rating": 4, "comment": "  Comfortable room and helpful desk.  "},
        )
        self.assertEqual(created.status_code, 201)
        fb_json = created.get_json()["feedback"]
        self.assertEqual(fb_json["rating"], 4)
        self.assertEqual(fb_json["comment"], "Comfortable room and helpful desk.")
        self.assertNotIn("email", str(fb_json).lower())
        self.assertNotIn("phone", str(fb_json).lower())

        # Duplicate submission rejected with 409
        dup = self.client.post(
            f"/api/public/bookings/{bk_done.booking_reference}/feedback",
            headers={"X-Guest-Token": tok_done},
            json={"rating": 5, "comment": "Second try"},
        )
        self.assertEqual(dup.status_code, 409)
        self.assertEqual(dup.get_json()["error"], "duplicate_feedback")

        # GET feedback status returns submitted feedback
        get_fb = self.client.get(
            f"/api/public/bookings/{bk_done.booking_reference}/feedback",
            headers={"X-Guest-Token": tok_done},
        )
        self.assertEqual(get_fb.status_code, 200)
        self.assertTrue(get_fb.get_json()["eligible"])
        self.assertEqual(get_fb.get_json()["feedback"]["rating"], 4)

        # Owner can list & summarize feedback; Manager cannot access Owner feedback APIs
        self.assertEqual(self.client.get("/api/feedback", headers=mgr_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/feedback/summary", headers=mgr_headers).status_code, 403)

        owner_list = self.client.get(
            f"/api/feedback?branch_id={self.b1.id}&rating=4",
            headers=owner_headers,
        )
        self.assertEqual(owner_list.status_code, 200)
        list_body = owner_list.get_json()
        self.assertEqual(list_body["summary"]["total_count"], 1)
        self.assertEqual(list_body["summary"]["average_rating"], 4.0)
        self.assertEqual(list_body["feedback"][0]["booking_reference"], "HGR-FB-DONE")
        self.assertNotIn("aarav@example.com", str(list_body))
        self.assertNotIn("9876543210", str(list_body))

        owner_sum = self.client.get("/api/feedback/summary", headers=owner_headers)
        self.assertEqual(owner_sum.status_code, 200)
        self.assertEqual(owner_sum.get_json()["total_count"], 1)

    # ------------------------------------------------------------------
    # 3. Owner Branch Management & Safe Deactivation
    # ------------------------------------------------------------------
    def test_owner_branch_management_identity_preservation_and_safe_deactivation(self):
        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")
        mgr_headers = self._auth_headers("mgr1@hotelhgrand.in", "ManagerPassword!123")

        # Manager forbidden
        self.assertEqual(self.client.get("/api/branches", headers=mgr_headers).status_code, 403)
        self.assertEqual(
            self.client.post(
                "/api/branches",
                headers=mgr_headers,
                json={
                    "name": "Unauthorized Branch",
                    "code": "HGR-UNAUTH",
                    "city": "Hyderabad",
                    "country": "India",
                    "phone": "9999999999",
                },
            ).status_code,
            403,
        )

        # Create expansion branch
        created = self.client.post(
            "/api/branches",
            headers=owner_headers,
            json={
                "name": "Kukatpally",
                "code": "hgr-kphb-05",
                "city": "Hyderabad",
                "state": "Telangana",
                "country": "India",
                "phone": "9123456789",
                "whatsapp": "9123456789",
                "google_maps_url": "https://www.google.com/maps/place/example",
            },
        )
        self.assertEqual(created.status_code, 201)
        new_branch = created.get_json()["branch"]
        self.assertEqual(new_branch["code"], "HGR-KPHB-05")
        new_id = new_branch["id"]

        # Duplicate branch blocked (409)
        dup_res = self.client.post(
            "/api/branches",
            headers=owner_headers,
            json={
                "name": "Kukatpally Duplicate",
                "code": "HGR-KPHB-05",
                "city": "Hyderabad",
                "country": "India",
                "phone": "9123456780",
            },
        )
        self.assertEqual(dup_res.status_code, 409)

        # Core branch #1 (Hastinapuram): operational contact/maps edits succeed, identity rename/relabel blocked
        rename_blocked = self.client.patch(
            "/api/branches/1",
            headers=owner_headers,
            json={"name": "Renamed Core Branch"},
        )
        self.assertEqual(rename_blocked.status_code, 409)
        self.assertEqual(rename_blocked.get_json()["error"], "branch_identity_locked")

        op_update = self.client.patch(
            "/api/branches/1",
            headers=owner_headers,
            json={
                "address": "209, Road No. 2, Phase 4, Balaji Colony Phase 1, Hastinapuram",
                "postal_code": "500070",
                "phone": "8328441629",
                "whatsapp": "8328441629",
                "google_maps_url": "https://www.google.com/maps?cid=13199079978181570136",
                "latitude": 17.3257908,
                "longitude": 78.5574845,
            },
        )
        self.assertEqual(op_update.status_code, 200)
        self.assertEqual(op_update.get_json()["branch"]["id"], 1)
        self.assertEqual(op_update.get_json()["branch"]["name"], "Hastinapuram")
        self.assertAlmostEqual(op_update.get_json()["branch"]["latitude"], 17.3257908, places=6)
        self.assertAlmostEqual(op_update.get_json()["branch"]["longitude"], 78.5574845, places=6)
        self.assertEqual(
            op_update.get_json()["branch"]["google_maps_url"],
            "https://www.google.com/maps?cid=13199079978181570136",
        )

        # Safe deactivation blocked on Branch 1 because manager_1 is active (and active bookings if present)
        self._create_booking(branch_id=1, room_id=self.room1.id, status="confirmed", ref="HGR-BR-ACT")
        db.session.commit()
        deact_blocked = self.client.patch(
            "/api/branches/1/status",
            headers=owner_headers,
            json={"is_active": False},
        )
        self.assertEqual(deact_blocked.status_code, 409)
        self.assertEqual(deact_blocked.get_json()["error"], "branch_deactivation_blocked")
        self.assertEqual(deact_blocked.get_json()["blockers"]["active_bookings_count"], 1)
        self.assertEqual(deact_blocked.get_json()["blockers"]["active_managers_count"], 1)

        # Clean expansion branch with 0 active bookings & 0 managers deactivates and reactivates cleanly
        deact_ok = self.client.patch(
            f"/api/branches/{new_id}/status",
            headers=owner_headers,
            json={"is_active": False},
        )
        self.assertEqual(deact_ok.status_code, 200)
        self.assertFalse(deact_ok.get_json()["branch"]["is_active"])

        # Owner listing still shows inactive branch when unfiltered
        all_branches = self.client.get("/api/branches", headers=owner_headers).get_json()["branches"]
        self.assertTrue(any(b["id"] == new_id and not b["is_active"] for b in all_branches))

        react_ok = self.client.patch(
            f"/api/branches/{new_id}/status",
            headers=owner_headers,
            json={"is_active": True},
        )
        self.assertEqual(react_ok.status_code, 200)
        self.assertTrue(react_ok.get_json()["branch"]["is_active"])

    # ------------------------------------------------------------------
    # 4. Notifications unread/read and branch isolation sanity check
    # ------------------------------------------------------------------
    def test_notifications_unread_count_read_and_branch_isolation(self):
        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")
        mgr_headers = self._auth_headers("mgr1@hotelhgrand.in", "ManagerPassword!123")

        bk1 = self._create_booking(branch_id=1, room_id=self.room1.id, status="confirmed", ref="HGR-N-1")
        bk2 = self._create_booking(branch_id=2, room_id=self.room2.id, status="confirmed", ref="HGR-N-2")
        n1 = DashboardNotification(
            branch_id=1,
            booking_id=bk1.id,
            notification_type="guest_booking_confirmed",
            title="New Booking HGR-N-1",
            message="Branch 1 alert",
            is_read=False,
        )
        n2 = DashboardNotification(
            branch_id=2,
            booking_id=bk2.id,
            notification_type="guest_booking_confirmed",
            title="New Booking HGR-N-2",
            message="Branch 2 alert",
            is_read=False,
        )
        db.session.add_all([n1, n2])
        db.session.commit()

        # Manager sees only branch 1 notifications & cannot mark branch 2 notification read
        mgr_cnt = self.client.get("/api/notifications/unread-count", headers=mgr_headers)
        self.assertEqual(mgr_cnt.status_code, 200)
        self.assertEqual(mgr_cnt.get_json()["unread_count"], 1)

        cross_read = self.client.patch(f"/api/notifications/{n2.id}/read", headers=mgr_headers)
        self.assertEqual(cross_read.status_code, 403)

        # Owner sees all (2), marks n1 read -> unread drops to 1
        owner_cnt = self.client.get("/api/notifications/unread-count", headers=owner_headers)
        self.assertEqual(owner_cnt.get_json()["unread_count"], 2)

        mark_ok = self.client.patch(f"/api/notifications/{n1.id}/read", headers=owner_headers)
        self.assertEqual(mark_ok.status_code, 200)
        self.assertTrue(mark_ok.get_json()["notification"]["is_read"])

        owner_cnt_after = self.client.get("/api/notifications/unread-count", headers=owner_headers)
        self.assertEqual(owner_cnt_after.get_json()["unread_count"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
