import io
import sys
import tempfile
import unittest
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import EXPENSE_CATEGORIES, Branch, Expense, User


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestOwnerExpenseManagement(unittest.TestCase):
    """Tests for Owner-only Expense Management APIs, RBAC, Decimal calculations, and receipts."""

    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.upload_dir = Path(self._tmpdir.name) / "receipts"
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                "EXPENSE_RECEIPT_UPLOAD_DIR": str(self.upload_dir),
                "EXPENSE_RECEIPT_MAX_BYTES": 1024 * 1024,  # 1 MiB for fast tests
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
        self.inactive_branch = Branch(
            name="HotelHGrand Closed",
            code="HGR-OLD-01",
            address="Old Road",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40009999",
            is_active=False,
        )
        db.session.add_all([self.branch_1, self.branch_2, self.inactive_branch])
        db.session.flush()

        self.owner = self._create_user(
            full_name="Srikanth Owner",
            email="owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        self.manager = self._create_user(
            full_name="Ananya Rao",
            email="ananya.mgr@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch_1.id,
        )
        self.customer = self._create_user(
            full_name="Guest Customer",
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
        self._tmpdir.cleanup()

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

    def _auth_headers(self, email: str, password: str) -> dict[str, str]:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": password},
        )
        self.assertEqual(resp.status_code, 200)
        return {"Authorization": f"Bearer {resp.get_json()['access_token']}"}

    def test_owner_creates_branch_and_company_wide_expenses(self):
        headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")

        # Categories endpoint returns all 8 expected categories
        cat_resp = self.client.get("/api/expenses/categories", headers=headers)
        self.assertEqual(cat_resp.status_code, 200)
        self.assertEqual(tuple(cat_resp.get_json()["categories"]), EXPENSE_CATEGORIES)

        # Create branch expense (ignoring forged created_by)
        branch_resp = self.client.post(
            "/api/expenses",
            headers=headers,
            json={
                "expense_name": "AC Compressor Repair",
                "category": "Room Maintenance",
                "expense_type": "branch",
                "branch_id": self.branch_1.id,
                "amount": "3450.75",
                "expense_date": "2026-12-05",
                "description": "Replaced Room 104 split AC compressor",
                "vendor_name": "CoolAir Services",
                "payment_method": "UPI",
                "notes": "Warranty 1 year",
                "created_by": self.manager.id,
            },
        )
        self.assertEqual(branch_resp.status_code, 201)
        branch_exp = branch_resp.get_json()["expense"]
        self.assertEqual(branch_exp["expense_name"], "AC Compressor Repair")
        self.assertEqual(branch_exp["expense_type"], "branch")
        self.assertEqual(branch_exp["branch_id"], self.branch_1.id)
        self.assertEqual(branch_exp["branch"]["code"], "HGR-HYD-01")
        self.assertEqual(branch_exp["amount"], 3450.75)
        self.assertEqual(branch_exp["currency"], "INR")
        self.assertEqual(branch_exp["created_by"], self.owner.id)
        self.assertNotIn("receipt_storage_key", branch_exp)
        self.assertNotIn("password_hash", str(branch_exp))

        # Create company-wide expense without branch_id
        comp_resp = self.client.post(
            "/api/expenses",
            headers=headers,
            json={
                "expense_name": "Google Ads Campaign",
                "category": "Marketing",
                "expense_type": "company_wide",
                "amount": 12000.00,
                "expense_date": "2026-12-06",
                "vendor_name": "Digital Reach Agency",
                "payment_method": "Bank Transfer",
            },
        )
        self.assertEqual(comp_resp.status_code, 201)
        comp_exp = comp_resp.get_json()["expense"]
        self.assertEqual(comp_exp["expense_type"], "company_wide")
        self.assertIsNone(comp_exp["branch_id"])
        self.assertIsNone(comp_exp["branch"])
        self.assertEqual(comp_exp["amount"], 12000.0)

    def test_owner_lists_filters_sorts_and_summarizes_expenses_accurately(self):
        headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")

        # Empty DB summary returns clean zeros and empty lists (never fake data)
        empty_summary = self.client.get("/api/expenses/summary", headers=headers)
        self.assertEqual(empty_summary.status_code, 200)
        empty_data = empty_summary.get_json()
        self.assertEqual(empty_data["total_expenses"], 0.0)
        self.assertEqual(empty_data["branch_expenses_total"], 0.0)
        self.assertEqual(empty_data["company_wide_expenses_total"], 0.0)
        self.assertEqual(empty_data["record_count"], 0)
        self.assertEqual(empty_data["by_category"], [])
        self.assertEqual(empty_data["by_branch"], [])
        self.assertEqual(empty_data["monthly_trend"], [])

        seed_payloads = [
            {
                "expense_name": "LB Nagar Power Bill",
                "category": "Electricity & Utilities",
                "expense_type": "branch",
                "branch_id": self.branch_2.id,
                "amount": "4500.25",
                "expense_date": "2026-11-18",
                "vendor_name": "TSSPDCL",
            },
            {
                "expense_name": "Vanasthalipuram Linen Restock",
                "category": "Housekeeping",
                "expense_type": "branch",
                "branch_id": self.branch_1.id,
                "amount": "2200.50",
                "expense_date": "2026-12-01",
                "vendor_name": "Grand Textiles",
            },
            {
                "expense_name": "Central PMS Subscription",
                "category": "Other",
                "expense_type": "company_wide",
                "amount": "8500.25",
                "expense_date": "2026-12-04",
                "vendor_name": "CloudStay Systems",
            },
        ]
        for body in seed_payloads:
            res = self.client.post("/api/expenses", headers=headers, json=body)
            self.assertEqual(res.status_code, 201)

        # List sorted by amount ascending
        sorted_resp = self.client.get(
            "/api/expenses?sort_by=amount&sort_dir=asc",
            headers=headers,
        )
        self.assertEqual(sorted_resp.status_code, 200)
        sorted_items = sorted_resp.get_json()["expenses"]
        self.assertEqual([e["amount"] for e in sorted_items], [2200.5, 4500.25, 8500.25])

        # Search by vendor name
        vendor_resp = self.client.get("/api/expenses?q=CloudStay", headers=headers)
        self.assertEqual(vendor_resp.status_code, 200)
        self.assertEqual(len(vendor_resp.get_json()["expenses"]), 1)
        self.assertEqual(
            vendor_resp.get_json()["expenses"][0]["expense_name"],
            "Central PMS Subscription",
        )

        # Filter by category, branch, expense_type, and date range
        filtered_resp = self.client.get(
            f"/api/expenses?expense_type=branch&branch_id={self.branch_1.id}"
            "&category=Housekeeping&date_from=2026-12-01&date_to=2026-12-10",
            headers=headers,
        )
        self.assertEqual(filtered_resp.status_code, 200)
        self.assertEqual(len(filtered_resp.get_json()["expenses"]), 1)
        self.assertEqual(
            filtered_resp.get_json()["expenses"][0]["expense_name"],
            "Vanasthalipuram Linen Restock",
        )

        # Verify summary totals & company-wide separation (never distributed to branches)
        summary_resp = self.client.get("/api/expenses/summary", headers=headers)
        self.assertEqual(summary_resp.status_code, 200)
        summary = summary_resp.get_json()
        self.assertEqual(summary["record_count"], 3)
        self.assertEqual(summary["branch_record_count"], 2)
        self.assertEqual(summary["company_wide_record_count"], 1)
        self.assertEqual(summary["branch_expenses_total"], 6700.75)
        self.assertEqual(summary["company_wide_expenses_total"], 8500.25)
        self.assertEqual(summary["total_expenses"], 15201.0)
        self.assertEqual(len(summary["by_branch"]), 2)
        self.assertAlmostEqual(
            sum(item["total_amount"] for item in summary["by_branch"]),
            6700.75,
            places=2,
        )
        self.assertEqual(len(summary["monthly_trend"]), 2)
        self.assertEqual([m["month"] for m in summary["monthly_trend"]], ["2026-11", "2026-12"])

    def test_owner_edits_and_deletes_expense(self):
        headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")

        created = self.client.post(
            "/api/expenses",
            headers=headers,
            json={
                "expense_name": "Kitchen Mixer Purchase",
                "category": "Food & Kitchen",
                "expense_type": "branch",
                "branch_id": self.branch_1.id,
                "amount": "5500.00",
                "expense_date": "2026-12-08",
            },
        )
        self.assertEqual(created.status_code, 201)
        exp_id = created.get_json()["expense"]["id"]

        # View details
        detail = self.client.get(f"/api/expenses/{exp_id}", headers=headers)
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.get_json()["expense"]["id"], exp_id)

        # Edit and convert to company-wide (clears branch_id)
        updated = self.client.patch(
            f"/api/expenses/{exp_id}",
            headers=headers,
            json={
                "expense_name": "Shared Kitchen Equipment",
                "category": "Furniture & Equipment",
                "expense_type": "company_wide",
                "amount": "6100.50",
                "notes": "Shared across properties",
            },
        )
        self.assertEqual(updated.status_code, 200)
        exp_after = updated.get_json()["expense"]
        self.assertEqual(exp_after["expense_name"], "Shared Kitchen Equipment")
        self.assertEqual(exp_after["category"], "Furniture & Equipment")
        self.assertEqual(exp_after["expense_type"], "company_wide")
        self.assertIsNone(exp_after["branch_id"])
        self.assertEqual(exp_after["amount"], 6100.5)

        # Delete expense
        deleted = self.client.delete(f"/api/expenses/{exp_id}", headers=headers)
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(
            self.client.get(f"/api/expenses/{exp_id}", headers=headers).status_code,
            404,
        )
        self.assertIsNone(db.session.get(Expense, exp_id))

    def test_validation_rejects_invalid_amounts_categories_and_branch_assignments(self):
        headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")

        # Invalid amounts
        for bad_amount in (0, "0.00", -100, "abc", "12.345", True, None):
            resp = self.client.post(
                "/api/expenses",
                headers=headers,
                json={
                    "expense_name": "Bad Amount",
                    "category": "Other",
                    "expense_type": "company_wide",
                    "amount": bad_amount,
                    "expense_date": "2026-12-10",
                },
            )
            self.assertEqual(resp.status_code, 400, f"Expected 400 for amount={bad_amount!r}")

        # Missing branch for branch expense
        missing_branch = self.client.post(
            "/api/expenses",
            headers=headers,
            json={
                "expense_name": "Missing Branch",
                "category": "Housekeeping",
                "expense_type": "branch",
                "amount": "500.00",
                "expense_date": "2026-12-10",
            },
        )
        self.assertEqual(missing_branch.status_code, 400)

        # Branch supplied for company-wide expense
        extra_branch = self.client.post(
            "/api/expenses",
            headers=headers,
            json={
                "expense_name": "Extra Branch",
                "category": "Marketing",
                "expense_type": "company_wide",
                "branch_id": self.branch_1.id,
                "amount": "500.00",
                "expense_date": "2026-12-10",
            },
        )
        self.assertEqual(extra_branch.status_code, 400)

        # Invalid branch IDs
        for bad_bid, expected_status in (
            (999999, 404),
            (self.inactive_branch.id, 400),
            (0, 400),
            (-5, 400),
            (True, 400),
            ("abc", 400),
        ):
            resp = self.client.post(
                "/api/expenses",
                headers=headers,
                json={
                    "expense_name": "Invalid Branch",
                    "category": "Room Maintenance",
                    "expense_type": "branch",
                    "branch_id": bad_bid,
                    "amount": "500.00",
                    "expense_date": "2026-12-10",
                },
            )
            self.assertEqual(
                resp.status_code,
                expected_status,
                f"Expected {expected_status} for branch_id={bad_bid!r}, got {resp.status_code}",
            )

        # Invalid category
        bad_cat = self.client.post(
            "/api/expenses",
            headers=headers,
            json={
                "expense_name": "Invalid Category",
                "category": "Cryptocurrency",
                "expense_type": "company_wide",
                "amount": "500.00",
                "expense_date": "2026-12-10",
            },
        )
        self.assertEqual(bad_cat.status_code, 400)

    def test_receipt_upload_validation_safe_storage_and_owner_only_download(self):
        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")
        mgr_headers = self._auth_headers("ananya.mgr@hotelhgrand.in", "ManagerPassword!123")
        cust_headers = self._auth_headers("guest@example.com", "CustomerPassword!123")

        # Reject invalid extension / spoofed magic bytes / empty / oversized
        bad_ext = self.client.post(
            "/api/expenses",
            headers=owner_headers,
            content_type="multipart/form-data",
            data={
                "expense_name": "Bad Ext",
                "category": "Other",
                "expense_type": "company_wide",
                "amount": "100.00",
                "expense_date": "2026-12-10",
                "receipt": (io.BytesIO(b"#!/bin/sh\necho pwned"), "../../evil.sh"),
            },
        )
        self.assertEqual(bad_ext.status_code, 400)

        spoofed_png = self.client.post(
            "/api/expenses",
            headers=owner_headers,
            content_type="multipart/form-data",
            data={
                "expense_name": "Spoofed PNG",
                "category": "Other",
                "expense_type": "company_wide",
                "amount": "100.00",
                "expense_date": "2026-12-10",
                "receipt": (io.BytesIO(b"not a real png file"), "fake.png"),
            },
        )
        self.assertEqual(spoofed_png.status_code, 400)

        empty_pdf = self.client.post(
            "/api/expenses",
            headers=owner_headers,
            content_type="multipart/form-data",
            data={
                "expense_name": "Empty PDF",
                "category": "Other",
                "expense_type": "company_wide",
                "amount": "100.00",
                "expense_date": "2026-12-10",
                "receipt": (io.BytesIO(b""), "empty.pdf"),
            },
        )
        self.assertEqual(empty_pdf.status_code, 400)

        oversized_pdf = self.client.post(
            "/api/expenses",
            headers=owner_headers,
            content_type="multipart/form-data",
            data={
                "expense_name": "Huge PDF",
                "category": "Other",
                "expense_type": "company_wide",
                "amount": "100.00",
                "expense_date": "2026-12-10",
                "receipt": (io.BytesIO(b"%PDF-1.4\n" + (b"0" * (1024 * 1024 + 32))), "huge.pdf"),
            },
        )
        self.assertEqual(oversized_pdf.status_code, 413)

        # Valid PDF upload with path-traversal filename is safely stored under UUID key
        valid_pdf_bytes = b"%PDF-1.4\n%HotelHGrand Receipt\n%%EOF"
        created = self.client.post(
            "/api/expenses",
            headers=owner_headers,
            content_type="multipart/form-data",
            data={
                "expense_name": "Monthly Catering Supplies",
                "category": "Food & Kitchen",
                "expense_type": "branch",
                "branch_id": str(self.branch_1.id),
                "amount": "9250.00",
                "expense_date": "2026-12-10",
                "receipt": (io.BytesIO(valid_pdf_bytes), "../../bills/december bill.pdf"),
            },
        )
        self.assertEqual(created.status_code, 201)
        exp_json = created.get_json()["expense"]
        exp_id = exp_json["id"]
        self.assertIsNotNone(exp_json["receipt"])
        self.assertEqual(exp_json["receipt"]["filename"], "bills_december_bill.pdf")
        self.assertEqual(exp_json["receipt"]["mime_type"], "application/pdf")
        self.assertEqual(exp_json["receipt"]["download_url"], f"/api/expenses/{exp_id}/receipt")
        self.assertNotIn("receipt_storage_key", exp_json)
        self.assertNotIn(str(self.upload_dir), str(exp_json))

        stored_files = list(self.upload_dir.glob("*.pdf"))
        self.assertEqual(len(stored_files), 1)
        self.assertEqual(stored_files[0].read_bytes(), valid_pdf_bytes)

        # Receipt download requires Owner authorization
        self.assertEqual(
            self.client.get(f"/api/expenses/{exp_id}/receipt").status_code,
            401,
        )
        self.assertEqual(
            self.client.get(f"/api/expenses/{exp_id}/receipt", headers=mgr_headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/expenses/{exp_id}/receipt", headers=cust_headers).status_code,
            403,
        )

        owner_dl = self.client.get(
            f"/api/expenses/{exp_id}/receipt?download=1",
            headers=owner_headers,
        )
        self.assertEqual(owner_dl.status_code, 200)
        self.assertEqual(owner_dl.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(owner_dl.data, valid_pdf_bytes)
        owner_dl.close()

        # Deleting the expense removes the stored receipt file from disk
        del_resp = self.client.delete(f"/api/expenses/{exp_id}", headers=owner_headers)
        self.assertEqual(del_resp.status_code, 200)
        self.assertEqual(list(self.upload_dir.glob("*")), [])

    def test_unauthorized_roles_cannot_access_any_expense_endpoints(self):
        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")
        mgr_headers = self._auth_headers("ananya.mgr@hotelhgrand.in", "ManagerPassword!123")
        cust_headers = self._auth_headers("guest@example.com", "CustomerPassword!123")

        created = self.client.post(
            "/api/expenses",
            headers=owner_headers,
            json={
                "expense_name": "Lobby Furniture",
                "category": "Furniture & Equipment",
                "expense_type": "branch",
                "branch_id": self.branch_1.id,
                "amount": "15000.00",
                "expense_date": "2026-12-09",
            },
        )
        exp_id = created.get_json()["expense"]["id"]

        endpoints = [
            ("GET", "/api/expenses/categories"),
            ("GET", "/api/expenses"),
            ("GET", "/api/expenses/summary"),
            ("GET", f"/api/expenses/{exp_id}"),
            ("POST", "/api/expenses"),
            ("PATCH", f"/api/expenses/{exp_id}"),
            ("DELETE", f"/api/expenses/{exp_id}"),
            ("GET", f"/api/expenses/{exp_id}/receipt"),
            ("DELETE", f"/api/expenses/{exp_id}/receipt"),
        ]

        for method, path in endpoints:
            # Unauthenticated -> 401
            unauth = self.client.open(path, method=method)
            self.assertEqual(unauth.status_code, 401, f"Expected 401 for {method} {path}")

            # Branch Manager -> 403
            mgr_res = self.client.open(
                path,
                method=method,
                headers=mgr_headers,
                json={"expense_name": "Blocked"} if method in ("POST", "PATCH") else None,
            )
            self.assertEqual(mgr_res.status_code, 403, f"Expected 403 for manager {method} {path}")

            # Customer -> 403
            cust_res = self.client.open(
                path,
                method=method,
                headers=cust_headers,
                json={"expense_name": "Blocked"} if method in ("POST", "PATCH") else None,
            )
            self.assertEqual(cust_res.status_code, 403, f"Expected 403 for customer {method} {path}")

        # Structured financial reports and exports are also strictly Owner-only
        for report_path in (
            "/api/reports/expenses",
            "/api/reports/expenses/export?format=xlsx",
            "/api/reports/expenses/export?format=pdf",
            "/api/reports/profit-loss",
        ):
            self.assertEqual(self.client.get(report_path).status_code, 401)
            self.assertEqual(self.client.get(report_path, headers=mgr_headers).status_code, 403)
            self.assertEqual(self.client.get(report_path, headers=cust_headers).status_code, 403)

    def test_payment_method_analytics_structured_reports_and_xlsx_pdf_exports(self):
        from openpyxl import load_workbook

        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")
        seed_rows = [
            {
                "expense_name": "Monthly Branch Payroll",
                "category": "Staff Salaries",
                "expense_type": "branch",
                "branch_id": self.branch_1.id,
                "amount": "20000.00",
                "expense_date": "2026-12-05",
                "payment_method": "Bank Transfer",
            },
            {
                "expense_name": "Kitchen Supply Refill",
                "category": "Food & Kitchen",
                "expense_type": "branch",
                "branch_id": self.branch_2.id,
                "amount": "12000.00",
                "expense_date": "2026-12-10",
                "payment_method": "UPI",
            },
            {
                "expense_name": "Corporate Cloud Ads",
                "category": "Marketing",
                "expense_type": "company_wide",
                "amount": "8000.00",
                "expense_date": "2026-11-15",
                "payment_method": "Card",
            },
        ]
        for payload in seed_rows:
            res = self.client.post("/api/expenses", headers=owner_headers, json=payload)
            self.assertEqual(res.status_code, 201)

        # Payment method filtering & enhanced summary analytics
        upi_list = self.client.get("/api/expenses?payment_method=UPI", headers=owner_headers)
        self.assertEqual(upi_list.status_code, 200)
        self.assertEqual(len(upi_list.get_json()["expenses"]), 1)

        sum_res = self.client.get("/api/expenses/summary", headers=owner_headers)
        self.assertEqual(sum_res.status_code, 200)
        sum_data = sum_res.get_json()
        self.assertEqual(sum_data["total_expenses"], 40000.0)
        self.assertEqual(sum_data["highlights"]["average_monthly_expense"], 20000.0)
        self.assertEqual(sum_data["highlights"]["highest_spending_category"]["category"], "Staff Salaries")
        self.assertEqual(sum_data["highlights"]["highest_spending_branch"]["branch_id"], self.branch_1.id)
        self.assertEqual(len(sum_data["by_payment_method"]), 3)
        self.assertEqual(len(sum_data["monthly_category_matrix"]), 2)

        # P&L explicitly surfaces has_reliable_revenue=False when no revenue exists
        pl_res = self.client.get("/api/reports/profit-loss", headers=owner_headers)
        self.assertEqual(pl_res.status_code, 200)
        pl_summary = pl_res.get_json()["summary"]
        self.assertEqual(pl_summary["net_revenue"], 0.0)
        self.assertFalse(pl_summary["has_reliable_revenue"])

        # Structured reports across periods & scopes
        monthly_res = self.client.get(
            "/api/reports/expenses?report_type=monthly&scope=overall&period_ref=2026-12-10",
            headers=owner_headers,
        )
        self.assertEqual(monthly_res.status_code, 200)
        monthly_data = monthly_res.get_json()
        self.assertEqual(monthly_data["summary"]["total_expenses"], 32000.0)
        self.assertEqual(monthly_data["period_label"], "December 2026")

        cw_res = self.client.get(
            "/api/reports/expenses?report_type=company_wide&scope=company_wide",
            headers=owner_headers,
        )
        self.assertEqual(cw_res.status_code, 200)
        self.assertEqual(cw_res.get_json()["summary"]["total_expenses"], 8000.0)

        # Excel (.xlsx) export
        xlsx_res = self.client.get(
            "/api/reports/expenses/export?format=xlsx&report_type=annual&period_ref=2026-12-10",
            headers=owner_headers,
        )
        self.assertEqual(xlsx_res.status_code, 200)
        wb = load_workbook(io.BytesIO(xlsx_res.data))
        self.assertIn("Summary", wb.sheetnames)
        self.assertIn("Transactions", wb.sheetnames)
        self.assertEqual(wb["Transactions"].max_row, 4)  # header + 3 expenses

        # PDF (.pdf) export
        pdf_res = self.client.get(
            "/api/reports/expenses/export?format=pdf&report_type=branch_wise&scope=branch",
            headers=owner_headers,
        )
        self.assertEqual(pdf_res.status_code, 200)
        self.assertEqual(pdf_res.mimetype, "application/pdf")
        self.assertTrue(pdf_res.data.startswith(b"%PDF-1.4"))
        self.assertTrue(pdf_res.data.rstrip().endswith(b"%%EOF"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
