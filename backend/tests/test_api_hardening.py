import io
import os
import secrets
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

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


class TestApiAndApplicationHardening(unittest.TestCase):
    """Focused tests for F-09, F-10, L-02, and L-03 hardening."""

    STRONG_TEST_SECRET = "prod-strong-random-secret-value-at-least-32-chars-987654321"

    def _build_app(self, extra_config: dict | None = None):
        cfg = {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
            "SECRET_KEY": self.STRONG_TEST_SECRET,
            "JWT_SECRET_KEY": self.STRONG_TEST_SECRET,
        }
        if extra_config:
            cfg.update(extra_config)
        return create_app(cfg)

    def setUp(self):
        self.upload_tmpdir = tempfile.TemporaryDirectory()
        self.app = self._build_app(
            {
                "EXPENSE_RECEIPT_UPLOAD_DIR": self.upload_tmpdir.name,
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branch = Branch(
            name="Hastinapuram",
            code="HGR-HST-01",
            address=None,
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="8328441629",
            is_active=True,
        )
        db.session.add(self.branch)
        db.session.flush()

        self.owner = self._create_user(
            full_name="Srikanth",
            email="owner@hotelhgrand.in",
            role="owner",
            password="OwnerPassword!123",
        )
        self.manager = self._create_user(
            full_name="Branch Manager",
            email="mgr@hotelhgrand.in",
            role="branch_manager",
            password="ManagerPassword!123",
            branch_id=self.branch.id,
        )
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()
        self.upload_tmpdir.cleanup()

    def _create_user(
        self,
        *,
        full_name: str,
        email: str,
        role: str,
        password: str,
        branch_id=None,
    ) -> User:
        user = User(
            full_name=full_name,
            email=email,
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

    def test_max_content_length_configured_and_oversized_request_returns_json_413(self):
        self.assertEqual(self.app.config["MAX_CONTENT_LENGTH"], 10 * 1024 * 1024)

        small_limit_app = self._build_app({"MAX_CONTENT_LENGTH": 256})
        small_client = small_limit_app.test_client()

        oversized = small_client.post(
            "/api/auth/login",
            data='{"email":"owner@hotelhgrand.in","password":"' + ("A" * 512) + '"}',
            content_type="application/json",
        )
        self.assertEqual(oversized.status_code, 413)
        self.assertEqual(oversized.mimetype, "application/json")
        body = oversized.get_json()
        self.assertEqual(body["error"], "payload_too_large")
        self.assertNotIn("<html", oversized.get_data(as_text=True).lower())

    def test_cors_explicit_origin_allowlist_and_preflight(self):
        # Development preserves local Vite origins and blocks untrusted origins
        dev_allowed = self.client.get(
            "/api/health",
            headers={"Origin": "http://localhost:5173"},
        )
        self.assertEqual(
            dev_allowed.headers.get("Access-Control-Allow-Origin"),
            "http://localhost:5173",
        )

        dev_preflight = self.client.open(
            "/api/public/bookings",
            method="OPTIONS",
            headers={
                "Origin": "http://127.0.0.1:5173",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Content-Type, Idempotency-Key",
            },
        )
        self.assertIn(dev_preflight.status_code, (200, 204))
        self.assertEqual(
            dev_preflight.headers.get("Access-Control-Allow-Origin"),
            "http://127.0.0.1:5173",
        )
        self.assertIn(
            "Idempotency-Key",
            dev_preflight.headers.get("Access-Control-Allow-Headers", ""),
        )

        dev_disallowed = self.client.get(
            "/api/health",
            headers={"Origin": "https://evil.example"},
        )
        self.assertIsNone(dev_disallowed.headers.get("Access-Control-Allow-Origin"))

        # Production without CORS_ALLOWED_ORIGINS denies all cross-origin requests (never '*')
        prod_empty_cors_app = self._build_app({"APP_ENV": "production"})
        prod_empty_client = prod_empty_cors_app.test_client()
        for origin in ("http://localhost:5173", "https://evil.example"):
            resp = prod_empty_client.get("/api/health", headers={"Origin": origin})
            self.assertIsNone(resp.headers.get("Access-Control-Allow-Origin"))

        # Production with explicit allowlist strips '*' and allows only listed origins
        prod_cors_app = self._build_app(
            {
                "APP_ENV": "production",
                "CORS_ALLOWED_ORIGINS": "*, https://hotelhgrand.in, https://admin.hotelhgrand.in",
            }
        )
        self.assertEqual(
            prod_cors_app.config["CORS_ALLOWED_ORIGINS"],
            ["https://hotelhgrand.in", "https://admin.hotelhgrand.in"],
        )
        prod_client = prod_cors_app.test_client()
        allowed = prod_client.get(
            "/api/health",
            headers={"Origin": "https://hotelhgrand.in"},
        )
        self.assertEqual(
            allowed.headers.get("Access-Control-Allow-Origin"),
            "https://hotelhgrand.in",
        )
        blocked = prod_client.get(
            "/api/health",
            headers={"Origin": "https://untrusted.example"},
        )
        self.assertIsNone(blocked.headers.get("Access-Control-Allow-Origin"))

    def test_security_headers_and_conditional_production_https_hsts(self):
        dev_resp = self.client.get("/api/health")
        self.assertEqual(dev_resp.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(dev_resp.headers.get("X-Frame-Options"), "DENY")
        self.assertEqual(
            dev_resp.headers.get("Referrer-Policy"),
            "strict-origin-when-cross-origin",
        )
        self.assertIn("frame-ancestors 'none'", dev_resp.headers.get("Content-Security-Policy", ""))
        self.assertIsNotNone(dev_resp.headers.get("Permissions-Policy"))
        self.assertIsNone(dev_resp.headers.get("Strict-Transport-Security"))

        # Even HTTPS in non-production must not emit HSTS
        dev_https = self.client.get("/api/health", base_url="https://localhost:5000")
        self.assertIsNone(dev_https.headers.get("Strict-Transport-Security"))

        prod_app = self._build_app({"APP_ENV": "production"})
        prod_client = prod_app.test_client()

        # Plain HTTP or spoofed X-Forwarded-Proto in production must NOT emit HSTS
        prod_http = prod_client.get(
            "/api/health",
            headers={"X-Forwarded-Proto": "https"},
        )
        self.assertIsNone(prod_http.headers.get("Strict-Transport-Security"))

        # Genuine HTTPS in production emits HSTS
        prod_https = prod_client.get("/api/health", base_url="https://api.hotelhgrand.in")
        self.assertEqual(
            prod_https.headers.get("Strict-Transport-Security"),
            "max-age=31536000; includeSubDomains",
        )

    def test_pdf_receipt_prevents_inline_delivery_and_preserves_auth_and_download(self):
        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")
        mgr_headers = self._auth_headers("mgr@hotelhgrand.in", "ManagerPassword!123")
        pdf_bytes = b"%PDF-1.4\n%SafeReceipt\n%%EOF"

        created = self.client.post(
            "/api/expenses",
            headers=owner_headers,
            content_type="multipart/form-data",
            data={
                "expense_name": "Generator Fuel",
                "category": "Electricity & Utilities",
                "expense_type": "company_wide",
                "amount": "2400.00",
                "expense_date": "2026-12-10",
                "receipt": (io.BytesIO(pdf_bytes), "fuel-receipt.pdf"),
            },
        )
        self.assertEqual(created.status_code, 201)
        exp_id = created.get_json()["expense"]["id"]

        # Unauthenticated / non-owner remain blocked
        self.assertEqual(self.client.get(f"/api/expenses/{exp_id}/receipt").status_code, 401)
        self.assertEqual(
            self.client.get(f"/api/expenses/{exp_id}/receipt", headers=mgr_headers).status_code,
            403,
        )

        # Even without ?download=1 or with ?download=0, PDF must NEVER be served inline
        for query in ("", "?download=0"):
            with self.client.get(
                f"/api/expenses/{exp_id}/receipt{query}",
                headers=owner_headers,
            ) as resp:
                self.assertEqual(resp.status_code, 200)
                disposition = resp.headers.get("Content-Disposition", "")
                self.assertTrue(disposition.lower().startswith("attachment"))
                self.assertNotIn("inline", disposition.lower())
                self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
                self.assertIn("no-store", resp.headers.get("Cache-Control", ""))
                self.assertEqual(resp.data, pdf_bytes)

        # ?download=1 continues working cleanly
        with self.client.get(
            f"/api/expenses/{exp_id}/receipt?download=1",
            headers=owner_headers,
        ) as dl:
            self.assertEqual(dl.status_code, 200)
            self.assertTrue(dl.headers.get("Content-Disposition", "").lower().startswith("attachment"))
            self.assertEqual(dl.data, pdf_bytes)

    def test_db_health_and_health_hide_database_name_and_internal_info(self):
        db_health = self.client.get("/api/db-health")
        self.assertEqual(db_health.status_code, 200)
        payload = db_health.get_json()
        self.assertEqual(payload, {"status": "connected"})
        self.assertNotIn("database", payload)

        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        self.assertNotIn("database", health.get_json())

    def test_malformed_input_and_value_error_return_safe_json_without_raw_exception_details(self):
        owner_headers = self._auth_headers("owner@hotelhgrand.in", "OwnerPassword!123")

        malformed = self.client.post(
            "/api/auth/login",
            data="{invalid-json-payload",
            content_type="application/json",
        )
        self.assertEqual(malformed.status_code, 400)
        self.assertEqual(malformed.mimetype, "application/json")
        self.assertEqual(malformed.get_json()["error"], "invalid_request")

        # Raw internal ValueError details from model validation must never leak to HTTP clients
        secret_detail = r"internal_token=xyz C:\Users\DELL\private\model.py"
        with mock.patch.object(User, "validate", side_effect=ValueError(secret_detail)):
            resp = self.client.patch(
                "/api/auth/owner/settings/profile",
                headers=owner_headers,
                json={"full_name": "Srikanth Updated"},
            )
            self.assertEqual(resp.status_code, 400)
            self.assertEqual(resp.mimetype, "application/json")
            data = resp.get_json()
            self.assertEqual(data["error"], "validation_error")
            self.assertNotIn("internal_token", str(data))
            self.assertNotIn("C:\\Users\\DELL", str(data))

    def test_production_secret_key_validation_rejects_weak_and_accepts_strong(self):
        weak_secrets = (
            "",
            "short",
            "replace-with-strong-random-secret-key",
            "changeme-please-this-is-at-least-32-chars",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        )
        for weak in weak_secrets:
            with self.assertRaises(RuntimeError) as ctx:
                with mock.patch.dict(os.environ, {"APP_ENV": "production"}):
                    create_app(
                        {
                            "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                            "SECRET_KEY": weak,
                        }
                    )
            if weak:
                self.assertNotIn(weak, str(ctx.exception))

        valid_secret = secrets.token_urlsafe(48)
        prod_app = create_app(
            {
                "APP_ENV": "production",
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": valid_secret,
            }
        )
        self.assertEqual(prod_app.config["SECRET_KEY"], valid_secret)
        self.assertFalse(prod_app.config["DEBUG"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
