import io
import logging
import os
import sys
import types
import unittest
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from alembic.config import Config as AlembicConfig
from sqlalchemy import event
from sqlalchemy.dialects import mysql, postgresql
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import NullPool
from sqlalchemy.schema import CreateTable

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import (
    _apply_postgresql_ssl,
    _build_database_engine_options,
    _normalize_database_url,
    _resolve_database_settings,
    create_app,
)
from app.extensions import db
from app.models import (
    Booking,
    Branch,
    BranchPricingRule,
    Room,
    RoomCategory,
    User,
)
from app.models.base import ensure_utc, format_utc_iso
from app.services.booking_service import _is_user_uniqueness_integrity_error
from app.services.production_pricing_seed import seed_approved_production_pricing_core


@event.listens_for(Engine, "connect")
def _enable_sqlite_foreign_keys(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class PostgreSQLCompatibilityTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                "AUTH_RATE_LIMIT_ENABLED": False,
            }
        )
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def test_boolean_server_defaults_compile_for_mysql_and_postgresql(self):
        expected_defaults = {
            "branches": ("is_active DEFAULT true",),
            "room_categories": ("is_active DEFAULT true",),
            "rooms": ("is_active DEFAULT true", "is_ac DEFAULT true"),
            "users": ("is_active DEFAULT true",),
            "branch_pricing_rules": ("is_active DEFAULT true",),
            "dashboard_notifications": ("is_read DEFAULT false",),
            "payments": ("post_cancellation DEFAULT false", "requires_investigation DEFAULT false"),
        }

        pg_dialect = postgresql.dialect()
        my_dialect = mysql.dialect()

        for table_name, expected_clauses in expected_defaults.items():
            table = db.metadata.tables[table_name]
            pg_ddl = " ".join(str(CreateTable(table).compile(dialect=pg_dialect)).split())
            my_ddl = " ".join(str(CreateTable(table).compile(dialect=my_dialect)).split())

            for clause in expected_clauses:
                col_name, expected_default = clause.split(" ", 1)
                self.assertIn(expected_default, pg_ddl, f"PG DDL missing {clause} on {table_name}")
                self.assertIn(expected_default, my_ddl, f"MySQL DDL missing {clause} on {table_name}")
                self.assertNotIn(f"{col_name} BOOLEAN DEFAULT 1", pg_ddl)
                self.assertNotIn(f"{col_name} BOOLEAN DEFAULT 0", pg_ddl)
                self.assertNotIn(f"{col_name} BOOLEAN DEFAULT '1'", pg_ddl)
                self.assertNotIn(f"{col_name} BOOLEAN DEFAULT '0'", pg_ddl)

    def test_user_uniqueness_integrity_error_supports_postgresql_and_pymysql(self):
        pg3_phone_orig = SimpleNamespace(
            sqlstate="23505",
            diag=SimpleNamespace(constraint_name="uq_users_phone_e164"),
        )
        self.assertTrue(
            _is_user_uniqueness_integrity_error(
                IntegrityError("INSERT INTO users ...", {}, pg3_phone_orig)
            )
        )

        pg2_email_orig = SimpleNamespace(
            pgcode="23505",
            diag=SimpleNamespace(constraint_name="ix_users_email"),
        )
        self.assertTrue(
            _is_user_uniqueness_integrity_error(
                IntegrityError("INSERT INTO users ...", {}, pg2_email_orig)
            )
        )

        pg_other_orig = SimpleNamespace(
            sqlstate="23505",
            diag=SimpleNamespace(constraint_name="ix_bookings_booking_reference"),
        )
        self.assertFalse(
            _is_user_uniqueness_integrity_error(
                IntegrityError("INSERT INTO bookings ...", {}, pg_other_orig)
            )
        )

        mysql_orig = Exception(
            "(1062, \"Duplicate entry '+919876543210' for key 'users.uq_users_phone_e164'\")"
        )
        self.assertTrue(
            _is_user_uniqueness_integrity_error(
                IntegrityError("INSERT INTO users ...", {}, mysql_orig)
            )
        )

    def test_utc_serialization_and_mixed_booking_timezone_validation(self):
        naive = datetime(2026, 12, 15, 10, 0, 0)
        aware_utc = ensure_utc(naive)
        self.assertEqual(aware_utc.tzinfo, timezone.utc)
        self.assertEqual(format_utc_iso(naive), "2026-12-15T10:00:00+00:00")
        self.assertIsNone(format_utc_iso(None))

        branch = Branch(
            name="Hastinapuram",
            code="HGR-HYD-01",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001001",
            is_active=True,
        )
        db.session.add(branch)
        db.session.flush()

        cat = RoomCategory(branch=branch, name="Standard", max_occupancy=4)
        room = Room(branch=branch, category=cat, room_number="101", is_ac=True)
        user = User(
            full_name="Test Guest",
            email="guest-compat@example.com",
            phone="+919876543210",
            phone_e164="+919876543210",
            role="customer",
        )
        db.session.add_all([cat, room, user])
        db.session.commit()

        user_dict = user.to_dict()
        self.assertTrue(user_dict["created_at"].endswith("+00:00"))

        booking = Booking(
            booking_reference="HGR-COMPAT-001",
            branch=branch,
            room=room,
            customer=user,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc),
            check_out_at=datetime(2026, 12, 16, 12, 0),
            duration_units=2,
            guest_count=2,
            unit_rate=Decimal("699.00"),
            total_amount=Decimal("699.00"),
        )
        booking.validate(session=db.session)

        rule = BranchPricingRule(
            branch=branch,
            category=cat,
            is_ac=True,
            duration_hours=2,
            package_price=Decimal("699.00"),
            included_occupancy=2,
            extra_person_fee=Decimal("300.00"),
            valid_from=datetime(2026, 12, 1, 0, 0),
            valid_until=datetime(2026, 12, 31, 0, 0, tzinfo=timezone.utc),
        )
        rule.validate(session=db.session)
        snapshot = rule.to_snapshot_dict()
        self.assertTrue(snapshot["valid_from"].endswith("+00:00"))
        self.assertTrue(snapshot["valid_until"].endswith("+00:00"))

    def test_production_pricing_seed_core_runs_idempotently(self):
        branch = Branch(
            name="Hastinapuram",
            code="HGR-HYD-01",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001001",
            is_active=True,
        )
        db.session.add(branch)
        db.session.flush()
        cat = RoomCategory(branch=branch, name="Standard", max_occupancy=4)
        db.session.add(cat)
        db.session.commit()

        conn = db.session.connection()
        first = seed_approved_production_pricing_core(conn)
        db.session.commit()
        self.assertEqual(first["branches_matched"], 1)
        self.assertEqual(first["rules_created"], 13)
        self.assertEqual(first["rules_skipped"], 0)

        second = seed_approved_production_pricing_core(db.session.connection())
        self.assertEqual(second["rules_created"], 0)
        self.assertEqual(second["rules_skipped"], 13)


def _build_fake_psycopg_modules() -> dict[str, types.ModuleType]:
    """Build a minimal in-memory psycopg package stub so create_engine can initialize without connecting."""
    root = types.ModuleType("psycopg")
    root.__path__ = []
    root.__version__ = "3.2.6"
    root.paramstyle = "pyformat"
    root.Error = Exception
    root.InterfaceError = Exception
    root.DatabaseError = Exception
    root.OperationalError = Exception
    root.IntegrityError = Exception
    root.InternalError = Exception
    root.ProgrammingError = Exception
    root.DataError = Exception
    root.NotSupportedError = Exception
    root.Warning = Warning
    root.adapters = SimpleNamespace(
        register_loader=lambda *a, **kw: None,
        register_dumper=lambda *a, **kw: None,
    )

    adapt_mod = types.ModuleType("psycopg.adapt")

    class _AdaptersMap:
        def __init__(self, base=None):
            self.base = base

        def register_loader(self, *args, **kwargs):
            pass

        def register_dumper(self, *args, **kwargs):
            pass

    adapt_mod.AdaptersMap = _AdaptersMap

    types_mod = types.ModuleType("psycopg.types")
    types_mod.__path__ = []
    json_mod = types.ModuleType("psycopg.types.json")
    json_mod.Json = object
    json_mod.Jsonb = object
    json_mod.set_json_loads = lambda *a, **kw: None
    json_mod.set_json_dumps = lambda *a, **kw: None

    types_mod.json = json_mod
    root.adapt = adapt_mod
    root.types = types_mod

    return {
        "psycopg": root,
        "psycopg.adapt": adapt_mod,
        "psycopg.types": types_mod,
        "psycopg.types.json": json_mod,
    }


class DualDatabaseConfigurationTestCase(unittest.TestCase):
    def test_mysql_fallback_remains_default_when_database_url_unset(self):
        env_patch = {
            "DATABASE_URL": "",
            "DB_HOST": "127.0.0.1",
            "DB_PORT": "3306",
            "DB_NAME": "hotelhgrand",
            "DB_USER": "hotel_tester",
            "DB_PASSWORD": "p@ss#word",
            "SECRET_KEY": "x" * 40,
            "DB_POOLER_MODE": "auto",
            "DB_POOL_USE_NULLPOOL": "false",
        }
        with mock.patch.dict(os.environ, env_patch, clear=False):
            uri, opts = _resolve_database_settings(None)

        self.assertTrue(uri.startswith("mysql+pymysql://"))
        self.assertIn("hotelhgrand", uri)
        self.assertTrue(opts["pool_pre_ping"])
        self.assertEqual(opts["pool_size"], 5)
        self.assertEqual(opts["max_overflow"], 5)
        self.assertEqual(opts["pool_recycle"], 300)
        self.assertEqual(opts["connect_args"], {"connect_timeout": 10})

    def test_postgres_scheme_normalization_and_ssl_enforcement(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("DB_SSLMODE", None)
            os.environ.pop("DB_SSLROOTCERT", None)

            legacy_url = _normalize_database_url(
                "postgres://user:secret@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres"
            )
            self.assertEqual(legacy_url.drivername, "postgresql+psycopg")
            secured = _apply_postgresql_ssl(legacy_url)
            self.assertEqual(secured.query.get("sslmode"), "require")

            bare_pg = _normalize_database_url(
                "postgresql://user:secret@db.example.supabase.co:5432/postgres?sslmode=verify-full"
            )
            self.assertEqual(bare_pg.drivername, "postgresql+psycopg")
            preserved = _apply_postgresql_ssl(bare_pg)
            self.assertEqual(preserved.query.get("sslmode"), "verify-full")

            local_pg = _normalize_database_url("postgresql+psycopg://user:secret@127.0.0.1:5432/testdb")
            local_resolved = _apply_postgresql_ssl(local_pg)
            self.assertIsNone(local_resolved.query.get("sslmode"))

            for weak_mode in ("disable", "allow", "prefer"):
                weak_url = _normalize_database_url(
                    f"postgresql+psycopg://user:secret@remote.db.example:5432/postgres?sslmode={weak_mode}"
                )
                with self.assertRaises(RuntimeError):
                    _apply_postgresql_ssl(weak_url)

    def test_unsupported_dialects_and_malformed_urls_do_not_leak_secrets(self):
        secret_pw = "SUPER_SECRET_DB_PASS_998877"
        for bad_url in (
            f"oracle+oracledb://admin:{secret_pw}@db.example:1521/prod",
            f"postgresql+psycopg2://admin:{secret_pw}@db.example:5432/prod",
            f"sqlite:///C:/temp/not_allowed_in_env.db",
            f"postgresql+psycopg://admin:{secret_pw}@[invalid-host/db",
            f"postgresql+psycopg://admin:{secret_pw}@db.example:badport/prod",
            "not-a-valid-url",
        ):
            with self.assertRaises(RuntimeError) as ctx:
                _normalize_database_url(bad_url, allow_sqlite=False)
            self.assertNotIn(secret_pw, str(ctx.exception))
            self.assertIsNone(ctx.exception.__cause__)

    def test_supavisor_session_vs_transaction_pooler_and_nullpool_options(self):
        tx_url = _normalize_database_url(
            "postgresql+psycopg://u:p@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
        )
        session_url = _normalize_database_url(
            "postgresql+psycopg://u:p@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres"
        )

        with mock.patch.dict(os.environ, {"DB_POOLER_MODE": "auto", "DB_POOL_USE_NULLPOOL": "false"}, clear=False):
            tx_opts = _build_database_engine_options(tx_url)
            self.assertIn("prepare_threshold", tx_opts["connect_args"])
            self.assertIsNone(tx_opts["connect_args"]["prepare_threshold"])

            session_opts = _build_database_engine_options(session_url)
            self.assertNotIn("prepare_threshold", session_opts["connect_args"])

        with mock.patch.dict(
            os.environ,
            {
                "DB_POOLER_MODE": "transaction",
                "DB_POOL_USE_NULLPOOL": "true",
                "DB_POOL_SIZE": "3",
            },
            clear=False,
        ):
            forced_opts = _build_database_engine_options(session_url)
            self.assertIs(forced_opts["poolclass"], NullPool)
            self.assertNotIn("pool_size", forced_opts)
            self.assertIsNone(forced_opts["connect_args"]["prepare_threshold"])

    def test_create_app_with_postgres_url_stub_and_alembic_url_roundtrip_hide_secrets(self):
        fake_mods = _build_fake_psycopg_modules()
        secret_pw = "My$ecret%PgPass@2026"
        pg_env_url = (
            "postgres://postgres.proj:My%24ecret%25PgPass%402026"
            "@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
        )
        log_stream = io.StringIO()
        handler = logging.StreamHandler(log_stream)
        root_logger = logging.getLogger()
        root_logger.addHandler(handler)
        try:
            with mock.patch.dict(sys.modules, fake_mods), mock.patch.dict(
                os.environ,
                {
                    "DATABASE_URL": pg_env_url,
                    "SECRET_KEY": "z" * 48,
                    "DB_POOLER_MODE": "auto",
                },
                clear=False,
            ):
                os.environ.pop("DB_SSLMODE", None)
                app = create_app()
                with app.app_context():
                    engine = app.extensions["sqlalchemy"].engine
                    self.assertEqual(engine.dialect.name, "postgresql")
                    self.assertEqual(engine.dialect.driver, "psycopg")
                    self.assertEqual(engine.url.query.get("sslmode"), "require")
                    self.assertIsNone(
                        app.config["SQLALCHEMY_ENGINE_OPTIONS"]["connect_args"].get(
                            "prepare_threshold"
                        )
                    )

                    rendered = engine.url.render_as_string(hide_password=False)
                    alembic_cfg = AlembicConfig()
                    alembic_cfg.set_main_option("sqlalchemy.url", rendered.replace("%", "%%"))
                    roundtrip = alembic_cfg.get_main_option("sqlalchemy.url")
                    self.assertEqual(roundtrip, rendered)
                    self.assertIn("sslmode=require", roundtrip)

                    # Verify /api/db-health error output never leaks URI or password on failure
                    client = app.test_client()
                    resp = client.get("/api/db-health")
                    self.assertEqual(resp.status_code, 503)
                    self.assertNotIn(secret_pw, resp.get_data(as_text=True))
                    self.assertNotIn("supabase.com", resp.get_data(as_text=True))
        finally:
            root_logger.removeHandler(handler)

        logs_text = log_stream.getvalue()
        self.assertNotIn(secret_pw, logs_text)
        self.assertNotIn("My%24ecret", logs_text)


if __name__ == "__main__":
    unittest.main()
